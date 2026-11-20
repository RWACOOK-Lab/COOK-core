import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
    Contract,
    Wallet,
    getAddress,
    getCreateAddress,
    id,
    keccak256,
    toQuantity,
    TypedDataEncoder,
    ZeroAddress
} from "ethers";
import { createRpcProvider } from "../tools/rpc-provider.mjs";
import { resolveStoveGateway } from "../tools/stove-gateways.mjs";
import { readConfig } from "../tools/v1-fixture.mjs";
import {
    deployData,
    deploymentSettings,
    factoryArgs,
    policyArgs,
    readArtifact,
    verifyDeployment
} from "../tools/v1-deployment.mjs";

const stringify = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2) + "\n";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const dependencyNames = ["poolManager", "positionManager", "permit2"];
const presets = readConfig(new URL("../config.yaml", import.meta.url)).deploymentNetworks;

export function networkSettings(env, input = {}) {
    assert.match(env.COOK_CHAIN_ID ?? "", /^[1-9]\d*$/, "set COOK_CHAIN_ID");
    const chainId = Number(env.COOK_CHAIN_ID);
    assert.ok(Number.isSafeInteger(chainId), "invalid COOK_CHAIN_ID");
    if (input.chainId !== undefined) assert.equal(input.chainId, chainId, "settings chainId differs from COOK_CHAIN_ID");
    const preset = Object.values(presets).find((p) => p.chainId === chainId);
    const graphNetwork = env.COOK_GRAPH_NETWORK || preset?.graphNetwork;
    assert.match(graphNetwork ?? "", /^[a-z0-9][a-z0-9_-]*$/, "set a valid Goldsky COOK_GRAPH_NETWORK");
    if (preset) {
        assert.equal(input.dependencies, undefined, "network dependencies are pinned in config.yaml");
        assert.equal(graphNetwork, preset.graphNetwork, "Goldsky network does not match the selected preset");
    }
    const rpcEnv = env.COOK_RPC_URL ? "COOK_RPC_URL" : (preset?.rpcEnv ?? "COOK_RPC_URL");
    assert.ok(env[rpcEnv], `set ${rpcEnv}`);
    const contracts = {};
    for (const name of dependencyNames) {
        const value = (preset?.dependencies ?? input.dependencies)?.[name];
        assert.ok(value?.address && value.runtimeHash, `missing pinned dependencies.${name}`);
        const address = getAddress(value.address);
        assert.notEqual(address, ZeroAddress);
        assert.match(value.runtimeHash, /^0x[0-9a-fA-F]{64}$/, `invalid ${name} runtimeHash`);
        contracts[name] = { address, runtimeHash: value.runtimeHash.toLowerCase() };
    }
    assert.equal(new Set(Object.values(contracts).map((c) => c.address)).size, 3, "duplicate V4 dependency");
    return { chainId, graphNetwork, contracts, rpcEnv };
}

export async function checkNetwork(provider, network, blockTag = "latest") {
    assert.equal(BigInt(await provider.send("eth_chainId", [])), BigInt(network.chainId), "RPC chainId mismatch");
    const block = await provider.getBlock(blockTag);
    assert.ok(block?.hash, "missing latest block");
    const at = { blockTag: block.number };
    for (const [name, expected] of Object.entries(network.contracts)) {
        const code = await provider.getCode(expected.address, block.number);
        assert.ok(code !== "0x" && keccak256(code) === expected.runtimeHash, `${name} runtime code hash mismatch`);
    }
    const { poolManager, positionManager, permit2 } = network.contracts;
    const pos = new Contract(
        positionManager.address,
        [
            "function poolManager() view returns(address)",
            "function permit2() view returns(address)",
            "function nextTokenId() view returns(uint256)"
        ],
        provider
    );
    assert.equal(await pos.poolManager(at), poolManager.address, "PositionManager.poolManager mismatch");
    assert.equal(await pos.permit2(at), permit2.address, "PositionManager.permit2 mismatch");
    assert.ok((await pos.nextTokenId(at)) > 0n, "invalid PositionManager NFT counter");
    const allowance = new Contract(permit2.address, ["function DOMAIN_SEPARATOR() view returns(bytes32)"], provider);
    assert.equal(
        await allowance.DOMAIN_SEPARATOR(at),
        TypedDataEncoder.hashDomain({
            name: "Permit2",
            chainId: network.chainId,
            verifyingContract: permit2.address
        }),
        "Permit2 domain does not match this chain and address"
    );
    // Read-only initcode exercises TSTORE/TLOAD, which the Vault needs.
    const transient = await provider.send("eth_call", [
        { data: "0x600160005d60005c60005260206000f3" },
        toQuantity(block.number)
    ]);
    assert.equal(BigInt(transient), 1n, "EIP-1153 unavailable");
    assert.equal((await provider.getBlock(block.number)).hash, block.hash, "dependency check block reorganized");
    return { number: block.number, hash: block.hash };
}

// Atomically publish a complete file without replacing a concurrent process's record.
export function createOnce(file, value) {
    const tmp = file + "." + randomUUID() + ".tmp";
    // Contains public tx parameters and hashes only. Host users can read Docker-created records.
    writeFileSync(tmp, stringify(value), { flag: "wx", mode: 0o644 });
    try {
        linkSync(tmp, file);
    } catch (e) {
        if (e.code !== "EEXIST") throw e;
    } finally {
        unlinkSync(tmp);
    }
    return read(file);
}

async function confirmed(provider, hash, confirmations) {
    const until = Date.now() + 180_000;
    while (Date.now() < until) {
        const r = await provider.getTransactionReceipt(hash);
        if (
            r &&
            (await provider.getBlockNumber()) >= r.blockNumber + confirmations - 1 &&
            (await provider.getBlock(r.blockNumber))?.hash === r.blockHash
        )
            return r;
        await sleep(1500);
    }
    throw new Error(`Timed out waiting for ${hash}; rerun with the same settings and journal`);
}

// Also used for the opt-in Chapel smoke test. Each label identifies one exact transaction.
export async function sendRecorded({ label, data, to = null, value = 0n, expectedNonce, validUntil, context }) {
    const { dir, configHash, settings, provider, wallet, confirmations } = context;
    const file = join(dir, label + ".tx.json");
    const { chainId, deployer } = settings;
    let entry;
    if (existsSync(file)) entry = read(file);
    else {
        const nonce = await provider.getTransactionCount(deployer, "pending");
        if (expectedNonce !== undefined)
            assert.equal(nonce, expectedNonce, "dedicated deployment account nonce changed");
        const gas = await provider.estimateGas({ from: deployer, to, value, data });
        const req = await wallet.populateTransaction({
            to,
            value,
            data,
            chainId,
            nonce,
            gasLimit: (gas * 120n + 99n) / 100n
        });
        const { type, gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas } = req;
        const tx = { chainId, nonce, type, gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas, to, value };
        const hash = keccak256(await wallet.signTransaction({ ...tx, data }));
        entry = createOnce(file, { configHash, deployer, initcodeHash: keccak256(data), hash, tx });
    }
    assert.equal(entry.configHash, configHash, "journal differs from settings, network or build");
    assert.equal(entry.deployer, deployer, "journal deployer mismatch");
    assert.equal(entry.initcodeHash, keccak256(data), "journal initcode mismatch");
    assert.equal(entry.tx.to, to, "journal target mismatch");
    assert.equal(BigInt(entry.tx.value), value, "journal value mismatch");
    assert.equal(entry.tx.chainId, chainId);
    if (expectedNonce !== undefined) assert.equal(entry.tx.nonce, expectedNonce);
    const raw = await wallet.signTransaction({ ...entry.tx, data });
    assert.equal(keccak256(raw), entry.hash, "journal transaction hash mismatch");
    const address = to ?? getCreateAddress({ from: deployer, nonce: entry.tx.nonce });
    console.log(`${label} ${address}  tx ${entry.hash}`);
    if (!(await provider.getTransactionReceipt(entry.hash)) && !(await provider.getTransaction(entry.hash))) {
        assert.equal(
            await provider.getTransactionCount(deployer, "pending"),
            entry.tx.nonce,
            "nonce already in use; inspect the saved transaction hash"
        );
        assert.equal(BigInt(await provider.send("eth_chainId", [])), BigInt(chainId), "RPC chainId changed");
        if (validUntil !== undefined) {
            assert.ok(
                (await provider.getBlock("latest")).timestamp < validUntil,
                "recorded transaction expired; inspect its hash and nonce before recovery"
            );
        }
        await provider.broadcastTransaction(raw);
    }
    const r = await confirmed(provider, entry.hash, confirmations);
    assert.ok(
        r.status === 1 && r.from === deployer && r.to === to && (to !== null || r.contractAddress === address),
        `${label} failed or receipt mismatch: ${entry.hash}`
    );
    return { address, nonce: entry.tx.nonce, hash: entry.hash, blockNumber: r.blockNumber, blockHash: r.blockHash };
}

export async function runDeployment({ mode, input, env = process.env, output = "deployment" }) {
    const network = networkSettings(env, input);
    const { chainId, contracts, graphNetwork, rpcEnv } = network;
    const stoveGateway = resolveStoveGateway(network);
    const withExternalContracts = (record) => {
        const registered = resolveStoveGateway(record);
        return registered ? { ...record, externalContracts: { ...record.externalContracts, stoveGateway: registered } } : record;
    };
    const provider = createRpcProvider(
        { rpcUrl: env[rpcEnv], rpcUrlEnv: rpcEnv },
        { batchMaxCount: 1, cacheTimeout: -1 }
    );
    try {
        const checkedAt = await checkNetwork(provider, network);
        console.log(`Verified chain ${chainId} (${graphNetwork}) at ${checkedAt.number}: ${checkedAt.hash}`);
        if (mode === "check") return;
        assert.ok(input, "supply a deployment settings YAML (--config)");
        const settings = deploymentSettings(
            {
                ...input,
                poolManager: contracts.poolManager.address,
                positionManager: contracts.positionManager.address
            },
            network
        );
        for (const name of ["poolManager", "positionManager"]) {
            if (input[name] !== undefined) assert.equal(getAddress(input[name]), settings[name], `conflicting ${name}`);
        }
        const confirmations = input.confirmations ?? 3;
        assert.ok(
            Number.isSafeInteger(confirmations) && confirmations >= 1 && confirmations <= 128,
            "invalid confirmations"
        );
        const policyData = await deployData("CookV1Policy", policyArgs(settings));
        const factoryData = (policy) => deployData("CookV1Factory", factoryArgs(settings, policy));
        const configHash = id(
            JSON.stringify([
                chainId,
                graphNetwork,
                settings.deployer,
                contracts,
                keccak256(policyData),
                keccak256(await factoryData(ZeroAddress))
            ])
        );
        const dir = resolve(output, String(chainId));
        const final = join(dir, "deployment.json");
        if (existsSync(final)) {
            const previous = read(final);
            assert.equal(
                previous.configHash,
                configHash,
                "completed deployment differs; preserve the original release directory"
            );
            assert.ok(
                previous.status === "complete" && previous.chainId === chainId && previous.graphNetwork === graphNetwork
            );
            const resolved = withExternalContracts(previous);
            for (const key of ["policy", "factory"]) {
                const block = previous.transactions[key];
                const receipt = await confirmed(provider, block.hash, confirmations);
                assert.ok(
                    receipt.status === 1 &&
                        receipt.from === settings.deployer &&
                        receipt.to === null &&
                        receipt.blockNumber === block.blockNumber &&
                        receipt.blockHash === block.blockHash &&
                        receipt.contractAddress === previous[key],
                    `stored ${key} receipt mismatch`
                );
                const tx = await provider.getTransaction(block.hash);
                assert.ok(
                    tx &&
                        tx.nonce === block.nonce &&
                        tx.chainId === BigInt(chainId) &&
                        tx.data === (key === "policy" ? policyData : await factoryData(previous.policy)),
                    `stored ${key} creation transaction mismatch`
                );
            }
            assert.equal(previous.blockNumber, previous.transactions.factory.blockNumber);
            assert.equal(previous.blockHash, previous.transactions.factory.blockHash);
            assert.equal(previous.policyStartBlock, previous.transactions.policy.blockNumber);
            assert.equal(previous.vault, getCreateAddress({ from: previous.factory, nonce: 1 }));
            assert.equal(previous.poolManager, contracts.poolManager.address);
            assert.equal(previous.positionManager, contracts.positionManager.address);
            assert.equal(previous.permit2, contracts.permit2.address);
            for (const key of ["policy", "factory", "vault"]) {
                assert.equal(
                    keccak256(await provider.getCode(previous[key])),
                    previous.runtimeHashes[key],
                    `stored ${key} bytecode mismatch`
                );
            }
            console.log(`Already deployed: ${final}`);
            return resolved;
        }
        const journal = join(dir, "policy.tx.json");
        const nonce = existsSync(journal)
            ? read(journal).tx.nonce
            : await provider.getTransactionCount(settings.deployer, "pending");
        const policyAddress = getCreateAddress({ from: settings.deployer, nonce });
        const factoryAddress = getCreateAddress({ from: settings.deployer, nonce: nonce + 1 });
        console.log(
            stringify({
                mode,
                settings,
                graphNetwork,
                confirmations,
                policy: policyAddress,
                factory: factoryAddress,
                vault: getCreateAddress({ from: factoryAddress, nonce: 1 }),
                configHash,
                ...(stoveGateway && { externalContracts: { stoveGateway } })
            })
        );
        if (mode === "plan") return;
        assert.equal(mode, "broadcast");
        assert.match(env.COOK_DEPLOYER_PRIVATE_KEY ?? "", /^(0x)?[0-9a-fA-F]{64}$/, "set COOK_DEPLOYER_PRIVATE_KEY");
        const wallet = new Wallet(env.COOK_DEPLOYER_PRIVATE_KEY, provider);
        assert.equal(wallet.address, settings.deployer, "private key does not match configured deployer");
        mkdirSync(dir, { recursive: true });
        const context = { dir, configHash, settings, provider, wallet, confirmations };
        const policy = await sendRecorded({ label: "policy", data: policyData, expectedNonce: nonce, context });
        const factory = await sendRecorded({
            label: "factory",
            data: await factoryData(policy.address),
            expectedNonce: policy.nonce + 1,
            context
        });
        const bind = (name, address) => new Contract(address, readArtifact(name).abi, provider);
        const factoryContract = bind("CookV1Factory", factory.address);
        const blockTag = factory.blockNumber;
        const vault = await factoryContract.vault({ blockTag });
        assert.equal(vault, getCreateAddress({ from: factory.address, nonce: 1 }), "unexpected Vault address");
        const deployment = {
            status: "complete",
            chainId,
            graphNetwork,
            configHash,
            deployer: wallet.address,
            policy: policy.address,
            factory: factory.address,
            vault,
            poolManager: contracts.poolManager.address,
            positionManager: contracts.positionManager.address,
            permit2: contracts.permit2.address,
            blockNumber: blockTag,
            blockHash: factory.blockHash,
            policyStartBlock: policy.blockNumber,
            transactions: { policy, factory },
            dependencies: contracts,
            settings,
            runtimeHashes: {}
        };
        const vaultContract = bind("CookV1Vault", vault);
        assert.equal(await vaultContract.permit2({ blockTag }), deployment.permit2);
        await verifyDeployment(
            settings,
            deployment,
            factoryContract,
            vaultContract,
            bind("CookV1Policy", policy.address),
            blockTag
        );
        for (const key of ["policy", "factory", "vault"]) {
            const code = await provider.getCode(deployment[key], blockTag);
            assert.notEqual(code, "0x", `missing ${key} code`);
            deployment.runtimeHashes[key] = keccak256(code);
        }
        assert.equal(
            (await checkNetwork(provider, network, blockTag)).hash,
            factory.blockHash,
            "deployment block reorganized"
        );
        const canonicalPolicy = await confirmed(provider, policy.hash, confirmations);
        assert.ok(canonicalPolicy.status === 1 && canonicalPolicy.blockHash === policy.blockHash
            && canonicalPolicy.blockNumber === policy.blockNumber && canonicalPolicy.contractAddress === policy.address,
            "Policy block reorganized; rerun with the original journals");
        const record = withExternalContracts(deployment);
        const saved = withExternalContracts(createOnce(final, record));
        assert.deepEqual(saved, JSON.parse(stringify(record)), "existing release record mismatch");
        console.log(`Saved ${final}`);
        return saved;
    } finally {
        await provider.destroy();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const { values } = parseArgs({
            options: {
                check: { type: "boolean" },
                broadcast: { type: "boolean" },
                config: { type: "string", default: "deployment/settings.local.yaml" }
            }
        });
        assert.ok(!(values.check && values.broadcast), "choose check or broadcast");
        assert.ok(
            values.check || existsSync(values.config),
            `missing ${values.config}; copy and fill deployment/settings.example.yaml`
        );
        const input = values.check && !existsSync(values.config) ? undefined : readConfig(values.config);
        await runDeployment({ mode: values.check ? "check" : values.broadcast ? "broadcast" : "plan", input });
    } catch (error) {
        // Provider errors can embed authenticated URLs and signed transactions.
        console.error(
            error.code && error.code !== "ERR_ASSERTION" ? `Deployment failed (${error.code})` : error.message
        );
        process.exitCode = 1;
    }
}
