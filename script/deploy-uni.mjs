#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Contract, ContractFactory, TypedDataEncoder, Wallet, getAddress, getCreateAddress, keccak256 } from "ethers";
import { parse as parseYaml } from "yaml";

import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const BUILDS = [
    { key: "poolManager", name: "PoolManager", source: "lib/v4-core/src/PoolManager.sol", out: "out/uniswap-v4", flags: [] },
    { key: "permit2", name: "Permit2", source: "lib/v4-periphery/lib/permit2/src/Permit2.sol", out: "out/uniswap-v4-permit2", flags: ["--use", "0.8.17", "--evm-version", "london", "--optimizer-runs", "1000000"] },
    { key: "positionDescriptor", name: "PositionDescriptor", source: "lib/v4-periphery/src/PositionDescriptor.sol", out: "out/uniswap-v4-descriptor", flags: ["--optimizer-runs", "1"] },
    { key: "positionManager", name: "PositionManager", source: "lib/v4-periphery/src/PositionManager.sol", out: "out/uniswap-v4-position-manager", flags: ["--optimizer-runs", "30000"] },
    { key: "stateView", name: "StateView", source: "lib/v4-periphery/src/lens/StateView.sol", out: "out/uniswap-v4-state-view", flags: [], extraSources: ["lib/solmate/src/tokens/WETH.sol"] }
];

export function buildUniArtifacts() {
    for (const build of BUILDS) {
        execFileSync("forge", [
            "build", build.source, ...(build.extraSources ?? []),
            "--out", build.out, "--cache-path", build.out.replace(/^out\//, "cache/"),
            ...build.flags,
            ...(build.source.startsWith("lib/v4-periphery/src/")
                ? ["--remappings", "@uniswap/v4-core/=lib/v4-core/"] : [])
        ], { cwd: ROOT, stdio: "inherit" });
    }
}

async function readArtifacts() {
    const artifacts = {};
    for (const build of BUILDS) {
        const file = path.join(ROOT, build.out, `${build.name}.sol`, `${build.name}.json`);
        const artifact = JSON.parse(await readFile(file, "utf8"));
        if (artifact.metadata?.settings?.compilationTarget?.[build.source] !== build.name) {
            throw new Error(`${build.name} artifact source mismatch; run without --no-build`);
        }
        const runtimeSize = (artifact.deployedBytecode.object.length - 2) / 2;
        if (runtimeSize === 0 || runtimeSize > 24_576) {
            throw new Error(`${build.name} runtime size ${runtimeSize} violates EIP-170`);
        }
        artifacts[build.key] = artifact;
    }
    return artifacts;
}

function requiredString(value, field) {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${field} must be a non-empty string`);
    }
    return value.trim();
}

function checkedTimeout(value, field) {
    try {
        return normalizeRpcTimeout(value);
    } catch (error) {
        throw new Error(`${field}: ${error.message}`);
    }
}

export async function readUniConfig(configPath, environment = process.env) {
    const raw = parseYaml(await readFile(path.resolve(ROOT, configPath), "utf8"));
    if (raw?.schemaVersion !== 1) throw new Error("Uniswap deployment schemaVersion must be 1");
    if (raw.chainId !== 97) throw new Error("Uniswap deployment chainId must be 97 (BSC Testnet)");
    const rpcUrlEnv = requiredString(raw.rpcUrlEnv, "rpcUrlEnv");
    const privateKeyEnv = requiredString(raw.deployerPrivateKeyEnv, "deployerPrivateKeyEnv");
    const rpcUrl = requiredString(environment[rpcUrlEnv], rpcUrlEnv);
    const privateKey = requiredString(environment[privateKeyEnv], privateKeyEnv);
    try {
        if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new Error();
        new Wallet(privateKey);
    } catch {
        throw new Error(`${privateKeyEnv} must be a valid 32-byte hex private key`);
    }
    if (!Number.isSafeInteger(raw.confirmations) || raw.confirmations < 1) {
        throw new Error("confirmations must be a positive safe integer");
    }
    let wrappedNative;
    try {
        wrappedNative = getAddress(raw.wrappedNative);
        if (BigInt(wrappedNative) === 0n) throw new Error();
    } catch {
        throw new Error("wrappedNative must be a non-zero address");
    }
    const nativeCurrencyLabel = requiredString(raw.nativeCurrencyLabel, "nativeCurrencyLabel");
    if (!Number.isSafeInteger(raw.unsubscribeGasLimit) || raw.unsubscribeGasLimit < 1) {
        throw new Error("unsubscribeGasLimit must be a positive safe integer");
    }
    const output = path.normalize(requiredString(raw.output, "output"));
    if (path.isAbsolute(output) || !output.startsWith(`deployments${path.sep}`)
        || !output.endsWith(".json")) {
        throw new Error("output must be a JSON file inside deployments/");
    }
    return {
        chainId: raw.chainId,
        rpcUrlEnv,
        rpcUrl,
        privateKey,
        wrappedNative,
        nativeCurrencyLabel,
        unsubscribeGasLimit: raw.unsubscribeGasLimit,
        confirmations: raw.confirmations,
        rpcTimeoutMs: checkedTimeout(raw.rpcTimeoutMs, "rpcTimeoutMs"),
        transactionTimeoutMs: checkedTimeout(raw.transactionTimeoutMs, "transactionTimeoutMs"),
        output
    };
}

async function checkpoint(outputPath, manifest) {
    await mkdir(path.dirname(outputPath), { recursive: true });
    const temporary = `${outputPath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, outputPath);
}

async function waitForDeploymentReceipt(provider, hash, config) {
    const deadline = Date.now() + config.transactionTimeoutMs;
    // ethers 6.17's receipt waiter can swallow RPC failures or leave them unhandled.
    while (Date.now() < deadline) {
        const receipt = await provider.getTransactionReceipt(hash);
        if (receipt && (config.confirmations === 1 || await receipt.confirmations() >= config.confirmations)) {
            return receipt;
        }
        const remaining = deadline - Date.now();
        if (remaining > 0) await setTimeout(Math.min(provider.pollingInterval, remaining));
    }
    throw Object.assign(new Error(
        "Uniswap deployment confirmation timed out; rerun with the same configuration to resume"
    ), { code: "TIMEOUT" });
}

async function ensureContract({ key, artifact, args, wallet, provider, config, manifest, outputPath }) {
    const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, wallet);
    const creation = await factory.getDeployTransaction(...args);
    const creationCodeHash = keccak256(creation.data);
    let record = manifest.contracts[key];
    if (record !== undefined && record.creationCodeHash !== creationCodeHash) {
        throw new Error(`${key} creation bytecode or constructor configuration changed; use a new output path`);
    }
    if (record === undefined) {
        const transaction = await wallet.populateTransaction({ ...creation, type: 0 });
        const signed = await wallet.signTransaction(transaction);
        record = {
            status: "pending",
            address: getCreateAddress({ from: wallet.address, nonce: transaction.nonce }),
            creationCodeHash,
            transactionHash: keccak256(signed),
            transactionRequest: {
                nonce: transaction.nonce,
                gasLimit: transaction.gasLimit.toString(),
                gasPrice: transaction.gasPrice.toString()
            }
        };
        manifest.status = "pending";
        manifest.contracts[key] = record;
        await checkpoint(outputPath, manifest);
    }

    // Persist before broadcasting and rebuild exactly the same transaction on recovery.
    const request = record.transactionRequest;
    const signed = await wallet.signTransaction({
        ...creation, chainId: config.chainId, type: 0,
        nonce: request.nonce, gasLimit: request.gasLimit, gasPrice: request.gasPrice
    });
    if (keccak256(signed) !== record.transactionHash
        || getCreateAddress({ from: wallet.address, nonce: record.transactionRequest.nonce }) !== record.address) {
        throw new Error(`${key} recorded transaction does not match the deployment`);
    }
    if (await provider.getTransaction(record.transactionHash) === null) {
        console.log(`Broadcasting ${key}: ${record.transactionHash}`);
        await provider.broadcastTransaction(signed);
    }
    const receipt = await waitForDeploymentReceipt(provider, record.transactionHash, config);
    if (receipt.status !== 1) throw new Error(`${key} deployment reverted`);
    if (receipt.contractAddress === null || getAddress(receipt.contractAddress) !== record.address) {
        throw new Error(`${key} address does not match the deployment receipt`);
    }
    const runtime = await provider.getCode(record.address);
    if (runtime === "0x") throw new Error(`${key} has no runtime code`);
    const runtimeCodeHash = keccak256(runtime);
    if (record.runtimeCodeHash !== undefined && record.runtimeCodeHash !== runtimeCodeHash) {
        throw new Error(`${key} runtime hash mismatch`);
    }
    Object.assign(record, { status: "complete", runtimeCodeHash, deployedAtBlock: receipt.blockNumber });
    if (key === "poolManager") {
        manifest.poolManager = record.address;
        manifest.poolManagerRuntimeHash = runtimeCodeHash;
    }
    await checkpoint(outputPath, manifest);
    console.log(`${key}: ${record.address}`);
    return record.address;
}

function assertAddress(actual, expected, field) {
    if (getAddress(actual) !== getAddress(expected)) throw new Error(`${field} binding mismatch`);
}

async function verifyBindings(provider, config, manifest, artifacts) {
    const address = (key) => manifest.contracts[key].address;
    const contract = (key) => new Contract(address(key), artifacts[key].abi, provider);
    const poolManager = address("poolManager");
    assertAddress(await contract("poolManager").owner(), manifest.deployer, "PoolManager.owner");
    const descriptor = contract("positionDescriptor");
    assertAddress(await descriptor.poolManager(), poolManager, "PositionDescriptor.poolManager");
    assertAddress(await descriptor.wrappedNative(), config.wrappedNative, "PositionDescriptor.wrappedNative");
    if (await descriptor.nativeCurrencyLabel() !== config.nativeCurrencyLabel) throw new Error("native currency label mismatch");
    const positionManager = contract("positionManager");
    assertAddress(await positionManager.poolManager(), poolManager, "PositionManager.poolManager");
    assertAddress(await positionManager.permit2(), address("permit2"), "PositionManager.permit2");
    assertAddress(await positionManager.tokenDescriptor(), address("positionDescriptor"), "PositionManager.tokenDescriptor");
    assertAddress(await positionManager.WETH9(), config.wrappedNative, "PositionManager.WETH9");
    if (await positionManager.unsubscribeGasLimit() !== BigInt(config.unsubscribeGasLimit)) {
        throw new Error("PositionManager.unsubscribeGasLimit mismatch");
    }
    assertAddress(await contract("stateView").poolManager(), poolManager, "StateView.poolManager");
    const domain = TypedDataEncoder.hashDomain({ name: "Permit2", chainId: config.chainId, verifyingContract: address("permit2") });
    if (await contract("permit2").DOMAIN_SEPARATOR() !== domain) throw new Error("Permit2 domain separator mismatch");
}

export async function deployUni({
    configPath = "deploy/uniswap-v4.yaml",
    build = true,
    environment = process.env
} = {}) {
    const config = await readUniConfig(configPath, environment);
    const provider = createRpcProvider(config, { cacheTimeout: -1 });
    try {
        const network = await provider.getNetwork();
        if (network.chainId !== BigInt(config.chainId)) {
            throw new Error(`expected chain ${config.chainId}, RPC returned ${network.chainId}`);
        }
        if (build) buildUniArtifacts();
        const artifacts = await readArtifacts();
        const wrappedCode = await provider.getCode(config.wrappedNative);
        if (wrappedCode === "0x") throw new Error("wrappedNative has no code on the configured chain");
        const wrapped = new Contract(config.wrappedNative, ["function decimals() view returns (uint8)"], provider);
        if (await wrapped.decimals() !== 18n) throw new Error("wrappedNative must have 18 decimals");
        const wallet = new Wallet(config.privateKey, provider);
        const deployer = wallet.address;
        const outputPath = path.resolve(ROOT, config.output);
        let manifest;
        try {
            manifest = JSON.parse(await readFile(outputPath, "utf8"));
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
        if (manifest !== undefined) {
            if (![1, 2].includes(manifest?.schemaVersion) || manifest.chainId !== config.chainId
                || manifest.deployer !== deployer || manifest.owner !== deployer
                || !["pending", "complete"].includes(manifest.status)) {
                throw new Error("existing Uniswap deployment belongs to different configuration; use a new output path");
            }
        }
        const configuration = {
            wrappedNative: config.wrappedNative,
            wrappedNativeRuntimeHash: keccak256(wrappedCode),
            nativeCurrencyLabel: config.nativeCurrencyLabel,
            unsubscribeGasLimit: config.unsubscribeGasLimit
        };
        if (manifest?.schemaVersion === 1) {
            // Upgrade the existing PoolManager-only checkpoint, preserving its address and transaction.
            const old = manifest;
            manifest = {
                schemaVersion: 2, status: "pending", chainId: old.chainId,
                deployer, owner: deployer, startedAt: old.startedAt, configuration,
                poolManager: old.poolManager, poolManagerRuntimeHash: old.poolManagerRuntimeHash,
                contracts: { poolManager: {
                    status: old.status, address: old.poolManager, creationCodeHash: old.creationCodeHash,
                    transactionHash: old.transactionHash, transactionRequest: old.transactionRequest,
                    ...(old.poolManagerRuntimeHash === undefined ? {} : { runtimeCodeHash: old.poolManagerRuntimeHash }),
                    ...(old.deployedAtBlock === undefined ? {} : { deployedAtBlock: old.deployedAtBlock })
                } }
            };
        }
        if (manifest !== undefined && Object.entries(configuration).some(
            ([field, value]) => manifest.configuration?.[field] !== value
        )) {
            throw new Error("existing Uniswap deployment belongs to different configuration or wrapped-native code; use a new output path");
        }
        manifest ??= {
            schemaVersion: 2, status: "pending", chainId: config.chainId, deployer, owner: deployer,
            startedAt: new Date().toISOString(), configuration, contracts: {}
        };
        const context = { wallet, provider, config, manifest, outputPath };
        const deploy = (key, args) => ensureContract({ ...context, key, artifact: artifacts[key], args });
        const poolManager = await deploy("poolManager", [deployer]);
        const permit2 = await deploy("permit2", []);
        const descriptor = await deploy("positionDescriptor", [poolManager, config.wrappedNative, config.nativeCurrencyLabel]);
        await deploy("positionManager", [poolManager, permit2, config.unsubscribeGasLimit, descriptor, config.wrappedNative]);
        await deploy("stateView", [poolManager]);
        await verifyBindings(provider, config, manifest, artifacts);
        manifest.status = "complete";
        manifest.completedAt ??= new Date().toISOString();
        await checkpoint(outputPath, manifest);
        console.log(`PoolManager runtime hash: ${manifest.poolManagerRuntimeHash}`);
        console.log(`Deployment report: ${outputPath}`);
        return manifest;
    } finally {
        await provider.destroy();
    }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    let configPath = "deploy/uniswap-v4.yaml";
    let build = true;
    try {
        for (let index = 2; index < process.argv.length; index += 1) {
            const argument = process.argv[index];
            if (argument === "--config" && process.argv[index + 1]) configPath = process.argv[++index];
            else if (argument === "--no-build") build = false;
            else throw new Error(`unknown or incomplete argument ${argument}`);
        }
        await deployUni({ configPath, build });
    } catch (error) {
        console.error(`Uniswap V4 deployment failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    }
}
