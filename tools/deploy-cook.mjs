#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFile, rename, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    Contract,
    ContractFactory,
    MaxUint256,
    NonceManager,
    Wallet,
    getAddress,
    getCreate2Address,
    getCreateAddress,
    isAddress,
    keccak256,
    toUtf8Bytes,
    toBeHex,
    zeroPadValue
} from "ethers";

import { createRpcProvider, normalizeRpcTimeout } from "./rpc-provider.mjs";
import { deploymentErrorSummary } from "./deployment-error.mjs";
import {
    ensureStoveGateway, normalizeStoveGateway, preflightStoveGateway,
    stoveGatewayIdentity, validateStoveEvidence
} from "./stove-gateway.mjs";

const EXPECTED_HOOK_FLAGS = 0x2fccn;
const HOOK_MASK = 0x3fffn;
const MANIFEST_SCHEMA_VERSION = 3;
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");

function requiredString(value, field) {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${field} must be a non-empty string`);
    }
    return value.trim();
}

function positiveInteger(value, field, { allowZero = false } = {}) {
    let parsed;
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value)) throw new Error(`${field} must be a safe integer`);
        parsed = BigInt(value);
    } else if (typeof value === "bigint") {
        parsed = value;
    } else if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) {
        parsed = BigInt(value);
    } else {
        throw new Error(`${field} must be an integer`);
    }
    if (parsed < 0n || (!allowZero && parsed === 0n)) {
        throw new Error(`${field} must be ${allowZero ? "non-negative" : "positive"}`);
    }
    return parsed;
}

function decimalString(value, field) {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
        throw new Error(`${field} must be a decimal string`);
    }
    return value;
}

function address(value, field) {
    if (typeof value !== "string" || !isAddress(value)) {
        throw new Error(`${field} must be a valid address`);
    }
    const normalized = getAddress(value);
    if (normalized === "0x0000000000000000000000000000000000000000") {
        throw new Error(`${field} cannot be the zero address`);
    }
    return normalized;
}

function deploymentOutput(value) {
    const output = requiredString(value, "output");
    const normalized = path.normalize(output);
    if (
        path.isAbsolute(normalized) ||
        normalized === "deployments" ||
        !normalized.startsWith(`deployments${path.sep}`)
    ) {
        throw new Error("output must be inside deployments/");
    }
    return normalized;
}

export function normalizeConfig(raw, environment = process.env) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("deployment config must be a JSON object");
    }

    if (raw.schemaVersion !== 2) throw new Error("deployment config schemaVersion must be 2");
    if (Object.hasOwn(raw, "platformBeneficiary")) {
        throw new Error("configure issuanceFeeRecipient and tradeFeeRecipient independently");
    }

    const rpcUrlEnv = requiredString(raw.rpcUrlEnv, "rpcUrlEnv");
    const privateKeyEnv = requiredString(raw.privateKeyEnv, "privateKeyEnv");
    const rpcUrl = requiredString(environment[rpcUrlEnv], rpcUrlEnv);
    const privateKey = requiredString(environment[privateKeyEnv], privateKeyEnv);
    if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
        throw new Error(`${privateKeyEnv} must be a 32-byte hex private key`);
    }

    const runtimeHash = requiredString(raw.poolManagerRuntimeHash, "poolManagerRuntimeHash");
    if (!/^0x[0-9a-fA-F]{64}$/.test(runtimeHash)) {
        throw new Error("poolManagerRuntimeHash must be a 32-byte hex value");
    }

    const deployTestAssets = raw.deployTestAssets === true;
    const deployAssetRegistry = raw.deployAssetRegistry === true;
    if (deployTestAssets && deployAssetRegistry) {
        throw new Error("deployTestAssets and deployAssetRegistry cannot both be true");
    }
    let assetRegistry = null;
    if (!deployTestAssets && !deployAssetRegistry) {
        assetRegistry = address(raw.assetRegistry, "assetRegistry");
    }

    const confirmations = Number(raw.confirmations ?? 1);
    if (!Number.isSafeInteger(confirmations) || confirmations < 1) {
        throw new Error("confirmations must be a positive safe integer");
    }
    const nativeIssuanceFee = positiveInteger(
        decimalString(raw.nativeIssuanceFee, "nativeIssuanceFee"),
        "nativeIssuanceFee",
        { allowZero: true }
    );
    if (nativeIssuanceFee > MaxUint256) {
        throw new Error("nativeIssuanceFee must fit uint256");
    }

    return {
        network: requiredString(raw.network, "network"),
        chainId: positiveInteger(raw.chainId, "chainId"),
        rpcUrlEnv,
        rpcTimeoutMs: normalizeRpcTimeout(raw.rpcTimeoutMs),
        privateKeyEnv,
        rpcUrl,
        privateKey,
        poolManager: address(raw.poolManager, "poolManager"),
        poolManagerRuntimeHash: runtimeHash.toLowerCase(),
        deployTestAssets,
        deployAssetRegistry,
        assetRegistry,
        stoveGateway: normalizeStoveGateway(raw.stoveGateway, raw.chainId),
        nativeIssuanceFee,
        issuanceFeeRecipient: address(raw.issuanceFeeRecipient, "issuanceFeeRecipient"),
        tradeFeeRecipient: address(raw.tradeFeeRecipient, "tradeFeeRecipient"),
        confirmations,
        output: deploymentOutput(raw.output)
    };
}

export function plannedSystemAddresses(sequenceDeployer) {
    const from = address(sequenceDeployer, "sequenceDeployer");
    return {
        executor: getCreateAddress({ from, nonce: 1 }),
        core: getCreateAddress({ from, nonce: 2 }),
        factory: getCreateAddress({ from, nonce: 3 })
    };
}

export function findSequenceSalt({
    create2Factory,
    sequenceInitCodeHash,
    start = 0n,
    maxAttempts = 1_000_000n
}) {
    const factory = address(create2Factory, "create2Factory");
    if (!/^0x[0-9a-fA-F]{64}$/.test(sequenceInitCodeHash)) {
        throw new Error("sequenceInitCodeHash must be a 32-byte hex value");
    }
    const first = positiveInteger(start, "start", { allowZero: true });
    const attempts = positiveInteger(maxAttempts, "maxAttempts");
    for (let offset = 0n; offset < attempts; offset += 1n) {
        const salt = zeroPadValue(toBeHex(first + offset), 32);
        const sequenceDeployer = getCreate2Address(factory, salt, sequenceInitCodeHash);
        const system = plannedSystemAddresses(sequenceDeployer);
        if ((BigInt(system.core) & HOOK_MASK) === EXPECTED_HOOK_FLAGS) {
            return { salt, sequenceDeployer, ...system };
        }
    }
    throw new Error(`no valid hook address found in ${attempts} salts`);
}

export function linkArtifactBytecode(artifact, libraries) {
    const bytecode = artifact?.bytecode?.object;
    if (typeof bytecode !== "string" || !bytecode.startsWith("0x")) {
        throw new Error("artifact has no creation bytecode");
    }
    let linked = bytecode.slice(2);
    const references = artifact.bytecode.linkReferences ?? {};
    for (const [source, sourceLibraries] of Object.entries(references)) {
        for (const [name, positions] of Object.entries(sourceLibraries)) {
            const key = `${source}:${name}`;
            const linkedAddress = libraries[key];
            if (linkedAddress === undefined) throw new Error(`missing linked library ${key}`);
            const replacement = address(linkedAddress, key).slice(2).toLowerCase();
            for (const position of positions) {
                if (position.length !== 20) {
                    throw new Error(`unsupported link length for ${key}`);
                }
                const startIndex = position.start * 2;
                linked =
                    linked.slice(0, startIndex) +
                    replacement +
                    linked.slice(startIndex + position.length * 2);
            }
        }
    }
    if (linked.includes("__$")) throw new Error("creation bytecode still has unlinked libraries");
    return `0x${linked}`;
}

export async function preflightNetwork(config, provider) {
    const network = await provider.getNetwork();
    if (network.chainId !== config.chainId) {
        throw new Error(
            `expected chain ${config.chainId}, RPC returned ${network.chainId}`
        );
    }
    const runtime = await provider.getCode(config.poolManager);
    if (runtime === "0x") {
        throw new Error(`PoolManager has no code at ${config.poolManager}`);
    }
    const runtimeHash = keccak256(runtime);
    if (runtimeHash.toLowerCase() !== config.poolManagerRuntimeHash.toLowerCase()) {
        throw new Error(
            `PoolManager runtime hash mismatch: expected ${config.poolManagerRuntimeHash}, got ${runtimeHash}`
        );
    }
    return { chainId: network.chainId, poolManagerRuntimeHash: runtimeHash };
}

function jsonValue(value) {
    return JSON.stringify(value, (_key, item) =>
        typeof item === "bigint" ? item.toString() : item, 2
    );
}

async function readJson(file) {
    return JSON.parse(await readFile(file, "utf8"));
}

async function readArtifact(source, contractName) {
    const artifactPath = path.join(
        REPOSITORY_ROOT,
        "out",
        path.basename(source),
        `${contractName}.json`
    );
    try {
        return await readJson(artifactPath);
    } catch (error) {
        throw new Error(`cannot read artifact ${artifactPath}: ${error.message}`);
    }
}

function publicConfig(config, deployer) {
    return {
        network: config.network,
        chainId: config.chainId.toString(),
        rpcUrlEnv: config.rpcUrlEnv,
        privateKeyEnv: config.privateKeyEnv,
        deployer,
        poolManager: config.poolManager,
        poolManagerRuntimeHash: config.poolManagerRuntimeHash,
        deployTestAssets: config.deployTestAssets,
        deployAssetRegistry: config.deployAssetRegistry,
        assetRegistry: config.assetRegistry,
        nativeIssuanceFee: config.nativeIssuanceFee.toString(),
        issuanceFeeRecipient: config.issuanceFeeRecipient,
        tradeFeeRecipient: config.tradeFeeRecipient,
        confirmations: config.confirmations,
        ...stoveGatewayIdentity(config.stoveGateway)
    };
}

function configFingerprint(config, deployer) {
    return keccak256(toUtf8Bytes(JSON.stringify(publicConfig(config, deployer))));
}

function commandOutput(command, args) {
    try {
        return execFileSync(command, args, {
            cwd: REPOSITORY_ROOT,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"]
        }).trim();
    } catch {
        return "unavailable";
    }
}

function sourceInformation() {
    return {
        gitCommit: commandOutput("git", ["rev-parse", "HEAD"]),
        gitDirty:
            commandOutput("git", ["status", "--short", "--untracked-files=all"]) !== "",
        forgeVersion: commandOutput("forge", ["--version"]).split("\n")[0],
        nodeVersion: process.version
    };
}

export async function loadOrCreateState(config, deployer) {
    const outputPath = path.resolve(REPOSITORY_ROOT, config.output);
    const fingerprint = configFingerprint(config, deployer);
    let state;
    try {
        state = await readJson(outputPath);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    if (state !== undefined && state.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
        throw new Error(
            `existing deployment manifest ${outputPath} uses schema ${state.schemaVersion}; ` +
                `expected ${MANIFEST_SCHEMA_VERSION}. Use a new output path`
        );
    }
    if (state !== undefined && state.configFingerprint !== fingerprint) {
        // Allow adding the independent Gateway to a matching legacy COOK checkpoint.
        // All original deployment inputs still have to match exactly.
        if (config.stoveGateway && !state.config?.stoveGateway && !state.contracts.stoveGateway
            && state.configFingerprint === configFingerprint({ ...config, stoveGateway: null }, deployer)) {
            state.config = publicConfig(config, deployer);
            state.configFingerprint = fingerprint;
        } else {
            throw new Error(
                `existing deployment manifest ${outputPath} belongs to different configuration`
            );
        }
    }
    state ??= {
        schemaVersion: MANIFEST_SCHEMA_VERSION,
        status: "in-progress",
        startedAt: new Date().toISOString(),
        configFingerprint: fingerprint,
        config: publicConfig(config, deployer),
        source: sourceInformation(),
        libraries: {},
        contracts: {},
        transactions: []
    };
    return { outputPath, state };
}

async function checkpoint(outputPath, state) {
    await mkdir(path.dirname(outputPath), { recursive: true });
    const temporary = `${outputPath}.tmp`;
    await writeFile(temporary, `${jsonValue(state)}\n`, { mode: 0o600 });
    await rename(temporary, outputPath);
}

async function runtimeRecord(provider, address_, blockTag = "latest") {
    const runtime = await provider.getCode(address_, blockTag);
    if (runtime === "0x") throw new Error(`no runtime code at ${address_}`);
    return { address: getAddress(address_), runtimeCodeHash: keccak256(runtime) };
}

async function reusableAddress(provider, record, label) {
    if (record === undefined) return null;
    const runtime = await provider.getCode(record.address);
    if (runtime === "0x") return null;
    const actualHash = keccak256(runtime);
    if (actualHash.toLowerCase() !== record.runtimeCodeHash.toLowerCase()) {
        throw new Error(
            `${label} runtime hash changed at ${record.address}: expected ${record.runtimeCodeHash}, got ${actualHash}`
        );
    }
    return record.address;
}

export function validateDeploymentRecord(
    record,
    { label, creationCodeHash, expectedAddress }
) {
    if (record === undefined) return;
    if (typeof record.creationCodeHash !== "string") {
        throw new Error(`${label} deployment record has no creation code hash`);
    }
    if (record.creationCodeHash.toLowerCase() !== creationCodeHash.toLowerCase()) {
        throw new Error(
            `${label} creation code changed: expected ${record.creationCodeHash}, got ${creationCodeHash}`
        );
    }
    if (expectedAddress !== undefined && getAddress(record.address) !== getAddress(expectedAddress)) {
        throw new Error(
            `${label} address changed: expected ${expectedAddress}, got ${record.address}`
        );
    }
}

export function validateRecoverableSequenceDeployer(
    { owner, deploymentCount },
    expectedOwner
) {
    if (getAddress(owner) !== getAddress(expectedOwner)) {
        throw new Error(
            `untracked CookSequenceDeployer owner mismatch: expected ${expectedOwner}, got ${owner}`
        );
    }
    if (BigInt(deploymentCount) !== 0n) {
        throw new Error(
            `untracked CookSequenceDeployer is already at step ${deploymentCount}; cannot recover safely`
        );
    }
}

function recordReceipt(state, label, receipt) {
    state.transactions.push({
        label,
        hash: receipt.hash,
        blockNumber: receipt.blockNumber,
        status: receipt.status
    });
}

async function deployWithWallet({
    label,
    artifact,
    bytecode,
    constructorArgs,
    wallet,
    provider,
    confirmations,
    state,
    stateBucket,
    stateKey,
    outputPath
}) {
    const existing = state[stateBucket][stateKey];
    const factory = new ContractFactory(artifact.abi, bytecode, wallet);
    const deployment = await factory.getDeployTransaction(...constructorArgs);
    if (typeof deployment.data !== "string") throw new Error(`${label} has no init code`);
    const creationCodeHash = keccak256(deployment.data);
    validateDeploymentRecord(existing, { label, creationCodeHash });
    const reusable = await reusableAddress(provider, existing, label);
    if (reusable !== null) return reusable;
    const contract = await factory.deploy(...constructorArgs);
    const receipt = await contract.deploymentTransaction().wait(confirmations);
    if (receipt.status !== 1) throw new Error(`${label} deployment reverted`);
    const deployed = await contract.getAddress();
    state[stateBucket][stateKey] = await runtimeRecord(
        provider,
        deployed,
        receipt.blockNumber
    );
    state[stateBucket][stateKey].creationCodeHash = creationCodeHash;
    state[stateBucket][stateKey].transactionHash = receipt.hash;
    recordReceipt(state, label, receipt);
    await checkpoint(outputPath, state);
    console.log(`${label}: ${deployed}`);
    return deployed;
}

async function deployLibrary(context, source, name) {
    const key = `${source}:${name}`;
    if (context.libraryCache.has(key)) return context.libraryCache.get(key);
    const artifact = await readArtifact(source, name);
    const links = {};
    for (const [dependencySource, names] of Object.entries(
        artifact.bytecode.linkReferences ?? {}
    )) {
        for (const dependencyName of Object.keys(names)) {
            const dependencyKey = `${dependencySource}:${dependencyName}`;
            links[dependencyKey] = await deployLibrary(
                context,
                dependencySource,
                dependencyName
            );
        }
    }
    const bytecode = linkArtifactBytecode(artifact, links);
    const deployed = await deployWithWallet({
        label: `library ${key}`,
        artifact,
        bytecode,
        constructorArgs: [],
        ...context,
        stateBucket: "libraries",
        stateKey: key
    });
    context.libraryCache.set(key, deployed);
    return deployed;
}

async function linkedArtifact(context, source, name) {
    const artifact = await readArtifact(source, name);
    const links = {};
    for (const [librarySource, names] of Object.entries(
        artifact.bytecode.linkReferences ?? {}
    )) {
        for (const libraryName of Object.keys(names)) {
            const key = `${librarySource}:${libraryName}`;
            links[key] = await deployLibrary(context, librarySource, libraryName);
        }
    }
    return { artifact, bytecode: linkArtifactBytecode(artifact, links), links };
}

async function deployNamedContract(context, stateKey, source, name, constructorArgs = []) {
    const { artifact, bytecode } = await linkedArtifact(context, source, name);
    const address_ = await deployWithWallet({
        label: name,
        artifact,
        bytecode,
        constructorArgs,
        ...context,
        stateBucket: "contracts",
        stateKey
    });
    return { address: address_, artifact, bytecode };
}

async function ensureTestAssets(context) {
    const registry = await deployNamedContract(
        context,
        "assetRegistry",
        "src/mocks/MockAssetRegistry.sol",
        "MockAssetRegistry"
    );
    const registryContract = new Contract(registry.address, registry.artifact.abi, context.wallet);
    const definitions = [
        ["mockSPCX18", "Mock SPCX", "mSPCX", 18],
        ["mockSPCX8", "Mock SPCX 8", "mSPCX8", 8],
        ["mockSPCX6", "Mock SPCX 6", "mSPCX6", 6]
    ];
    for (const [key, name, symbol, decimals] of definitions) {
        const mock = await deployNamedContract(
            context,
            key,
            "src/mocks/MockSPCX.sol",
            "MockSPCX",
            [name, symbol, decimals]
        );
        if (!(await registryContract.isRegistered(mock.address))) {
            const transaction = await registryContract.setRegistered(mock.address, true);
            const receipt = await transaction.wait(context.confirmations);
            if (receipt.status !== 1) throw new Error(`registering ${key} reverted`);
            recordReceipt(context.state, `register ${key}`, receipt);
            await checkpoint(context.outputPath, context.state);
        }
    }
    return registry.address;
}

export function validateAssetRegistryAdmin(admin, deployer, status) {
    const currentAdmin = address(admin, "assetRegistry.admin");
    if (status !== "complete") {
        assertSameAddress(currentAdmin, deployer, "assetRegistry.admin");
    }
    return currentAdmin;
}

async function ensureAssetRegistry(context) {
    const registry = await deployNamedContract(
        context,
        "assetRegistry",
        "src/CookAssetRegistry.sol",
        "CookAssetRegistry"
    );
    const contract = new Contract(registry.address, registry.artifact.abi, context.provider);
    validateAssetRegistryAdmin(await contract.admin(), context.deployer, context.state.status);
    return registry.address;
}

async function transactionInitCode(artifact, bytecode, constructorArgs) {
    const factory = new ContractFactory(artifact.abi, bytecode);
    const transaction = await factory.getDeployTransaction(...constructorArgs);
    if (typeof transaction.data !== "string") throw new Error("missing deployment init code");
    return transaction.data;
}

async function ensureSequenceDeployer(context, create2Factory) {
    const contract = new Contract(
        create2Factory.address,
        create2Factory.artifact.abi,
        context.wallet
    );
    const initCodeHash = await contract.sequenceInitCodeHash(context.deployer);
    const existing = context.state.contracts.sequenceDeployer;
    if (existing !== undefined) {
        const expectedAddress = getCreate2Address(
            create2Factory.address,
            existing.salt,
            initCodeHash
        );
        validateDeploymentRecord(existing, {
            label: "CookSequenceDeployer",
            creationCodeHash: initCodeHash,
            expectedAddress
        });
        const reusable = await reusableAddress(
            context.provider,
            existing,
            "CookSequenceDeployer"
        );
        if (reusable !== null) {
            return {
                salt: existing.salt,
                sequenceDeployer: reusable,
                ...plannedSystemAddresses(reusable)
            };
        }
    }
    const plan = findSequenceSalt({
        create2Factory: create2Factory.address,
        sequenceInitCodeHash: initCodeHash
    });
    let receipt;
    if ((await context.provider.getCode(plan.sequenceDeployer)) === "0x") {
        const transaction = await contract.deploy(plan.salt, context.deployer);
        receipt = await transaction.wait(context.confirmations);
        if (receipt.status !== 1) throw new Error("sequence deployer creation reverted");
    } else {
        const sequence = new Contract(
            plan.sequenceDeployer,
            [
                "function owner() view returns (address)",
                "function deploymentCount() view returns (uint256)"
            ],
            context.provider
        );
        validateRecoverableSequenceDeployer(
            {
                owner: await sequence.owner(),
                deploymentCount: await sequence.deploymentCount()
            },
            context.deployer
        );
    }
    const record = await runtimeRecord(
        context.provider,
        plan.sequenceDeployer,
        receipt?.blockNumber ?? "latest"
    );
    context.state.contracts.sequenceDeployer = {
        ...record,
        creationCodeHash: initCodeHash,
        salt: plan.salt,
        ...(receipt === undefined
            ? { recoveredWithoutReceipt: true }
            : { transactionHash: receipt.hash })
    };
    if (receipt !== undefined) {
        recordReceipt(context.state, "CookSequenceDeployer", receipt);
    }
    await checkpoint(context.outputPath, context.state);
    console.log(
        `CookSequenceDeployer: ${plan.sequenceDeployer}` +
            (receipt === undefined ? " (recovered)" : "")
    );
    return plan;
}

async function ensureSequencedContract(
    context,
    sequenceContract,
    stateKey,
    label,
    expectedAddress,
    expectedSequence,
    initCode
) {
    const creationCodeHash = keccak256(initCode);
    const existing = context.state.contracts[stateKey];
    validateDeploymentRecord(existing, { label, creationCodeHash, expectedAddress });
    const reusable = await reusableAddress(context.provider, existing, label);
    if (reusable !== null) return reusable;
    const currentCode = await context.provider.getCode(expectedAddress);
    if (currentCode !== "0x") {
        throw new Error(
            `${label} has untracked runtime code at expected address ${expectedAddress}`
        );
    }
    const count = await sequenceContract.deploymentCount();
    if (count !== BigInt(expectedSequence - 1)) {
        throw new Error(
            `sequence deployer is at step ${count}; expected ${expectedSequence - 1} before ${label}`
        );
    }
    const transaction = await sequenceContract.deploy(initCode, expectedAddress);
    const receipt = await transaction.wait(context.confirmations);
    if (receipt.status !== 1) throw new Error(`${label} deployment reverted`);
    const record = await runtimeRecord(
        context.provider,
        expectedAddress,
        receipt.blockNumber
    );
    context.state.contracts[stateKey] = {
        ...record,
        creationCodeHash,
        transactionHash: receipt.hash
    };
    recordReceipt(context.state, label, receipt);
    await checkpoint(context.outputPath, context.state);
    console.log(`${label}: ${expectedAddress}`);
    return expectedAddress;
}

function assertSameAddress(actual, expected, label) {
    if (getAddress(actual) !== getAddress(expected)) {
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
    }
}

export async function verifySystem(context, addresses, artifacts, assetRegistry) {
    if ((BigInt(addresses.core) & HOOK_MASK) !== EXPECTED_HOOK_FLAGS) {
        throw new Error(`CookCore ${addresses.core} does not encode hook flags 0x2fcc`);
    }
    const executor = new Contract(addresses.executor, artifacts.executor.abi, context.provider);
    const core = new Contract(addresses.core, artifacts.core.abi, context.provider);
    const factory = new Contract(addresses.factory, artifacts.factory.abi, context.provider);
    assertSameAddress(await executor.core(), addresses.core, "executor.core");
    assertSameAddress(
        await executor.poolManager(),
        context.config.poolManager,
        "executor.poolManager"
    );
    assertSameAddress(await core.factory(), addresses.factory, "core.factory");
    assertSameAddress(await core.swapExecutor(), addresses.executor, "core.swapExecutor");
    assertSameAddress(await core.poolManager(), context.config.poolManager, "core.poolManager");
    assertSameAddress(await factory.core(), addresses.core, "factory.core");
    assertSameAddress(await factory.assetRegistry(), assetRegistry, "factory.assetRegistry");
    const currentFeeRecipients = {
        issuanceFeeRecipient: address(await factory.issuanceFeeRecipient(), "factory.issuanceFeeRecipient"),
        tradeFeeRecipient: address(await factory.tradeFeeRecipient(), "factory.tradeFeeRecipient")
    };
    if (context.state.status !== "complete") {
        assertSameAddress(
            currentFeeRecipients.issuanceFeeRecipient,
            context.config.issuanceFeeRecipient,
            "factory.issuanceFeeRecipient"
        );
        assertSameAddress(
            currentFeeRecipients.tradeFeeRecipient,
            context.config.tradeFeeRecipient,
            "factory.tradeFeeRecipient"
        );
    }
    if ((await factory.nativeIssuanceFee()) !== context.config.nativeIssuanceFee) {
        throw new Error("factory.nativeIssuanceFee mismatch");
    }
    return currentFeeRecipients;
}

export async function deployCook(config, { build = true, provider: providedProvider } = {}) {
    if (build) {
        execFileSync("forge", ["build"], { cwd: REPOSITORY_ROOT, stdio: "inherit" });
    }
    const provider = providedProvider ?? createRpcProvider(config, { cacheTimeout: -1 });
    try {
        await preflightNetwork(config, provider);
        const stoveHashes = await preflightStoveGateway(config.stoveGateway, provider);
        if (config.stoveGateway) {
            await validateStoveEvidence(config.stoveGateway, config.chainId, stoveHashes);
        }
        const baseWallet = new Wallet(config.privateKey, provider);
        const wallet = new NonceManager(baseWallet);
        const { outputPath, state } = await loadOrCreateState(config, baseWallet.address);
        const context = {
            config,
            provider,
            wallet,
            deployer: baseWallet.address,
            confirmations: config.confirmations,
            outputPath,
            state,
            libraryCache: new Map()
        };
        await checkpoint(outputPath, state);

        let assetRegistry;
        if (config.deployTestAssets) assetRegistry = await ensureTestAssets(context);
        else if (config.deployAssetRegistry) assetRegistry = await ensureAssetRegistry(context);
        else assetRegistry = config.assetRegistry;
        if ((await provider.getCode(assetRegistry)) === "0x") {
            throw new Error(`assetRegistry has no code at ${assetRegistry}`);
        }

        const create2Factory = await deployNamedContract(
            context,
            "create2Factory",
            "src/deployment/CookCreate2Factory.sol",
            "CookCreate2Factory"
        );
        const plan = await ensureSequenceDeployer(context, create2Factory);
        const executorArtifact = await linkedArtifact(
            context,
            "src/CookSwapExecutor.sol",
            "CookSwapExecutor"
        );
        const coreArtifact = await linkedArtifact(context, "src/CookCore.sol", "CookCore");
        const factoryArtifact = await linkedArtifact(context, "src/CookFactory.sol", "CookFactory");
        const sequenceArtifact = await readArtifact(
            "src/deployment/CookSequenceDeployer.sol",
            "CookSequenceDeployer"
        );
        const sequenceContract = new Contract(
            plan.sequenceDeployer,
            sequenceArtifact.abi,
            wallet
        );

        const executorInitCode = await transactionInitCode(
            executorArtifact.artifact,
            executorArtifact.bytecode,
            [plan.core, config.poolManager]
        );
        await ensureSequencedContract(
            context,
            sequenceContract,
            "executor",
            "CookSwapExecutor",
            plan.executor,
            1,
            executorInitCode
        );
        const coreInitCode = await transactionInitCode(coreArtifact.artifact, coreArtifact.bytecode, [
            plan.factory,
            config.poolManager,
            plan.executor
        ]);
        await ensureSequencedContract(
            context,
            sequenceContract,
            "core",
            "CookCore",
            plan.core,
            2,
            coreInitCode
        );
        const factoryInitCode = await transactionInitCode(
            factoryArtifact.artifact,
            factoryArtifact.bytecode,
            [
                plan.core,
                assetRegistry,
                config.nativeIssuanceFee,
                config.issuanceFeeRecipient,
                config.tradeFeeRecipient
            ]
        );
        await ensureSequencedContract(
            context,
            sequenceContract,
            "factory",
            "CookFactory",
            plan.factory,
            3,
            factoryInitCode
        );

        state.currentFeeRecipients = await verifySystem(
            context,
            plan,
            {
                executor: executorArtifact.artifact,
                core: coreArtifact.artifact,
                factory: factoryArtifact.artifact
            },
            assetRegistry
        );
        if (config.stoveGateway) {
            const artifact = await readArtifact("src/CookStoveGateway.sol", "CookStoveGateway");
            await ensureStoveGateway(context, artifact, () => checkpoint(outputPath, state));
        }
        state.status = "complete";
        state.completedAt = new Date().toISOString();
        state.hookFlags = "0x2fcc";
        state.assetRegistry = assetRegistry;
        state.system = {
            sequenceDeployer: plan.sequenceDeployer,
            executor: plan.executor,
            core: plan.core,
            factory: plan.factory
        };
        state.creationCodeHashes = {
            executor: keccak256(executorInitCode),
            core: keccak256(coreInitCode),
            factory: keccak256(factoryInitCode)
        };
        await checkpoint(outputPath, state);
        console.log(`Deployment verified. Manifest: ${outputPath}`);
        return state;
    } finally {
        if (providedProvider == null) await provider.destroy();
    }
}

function parseArguments(argv) {
    let configPath;
    let build = true;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "--config") configPath = argv[++index];
        else if (argument === "--no-build") build = false;
        else throw new Error(`unknown argument ${argument}`);
    }
    if (configPath === undefined) {
        throw new Error("usage: node tools/deploy-cook.mjs --config <file> [--no-build]");
    }
    return { configPath, build };
}

async function main() {
    const { configPath, build } = parseArguments(process.argv.slice(2));
    const raw = await readJson(path.resolve(process.cwd(), configPath));
    const config = normalizeConfig(raw);
    await deployCook(config, { build });
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    main().catch((error) => {
        console.error(`COOK deployment failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    });
}
