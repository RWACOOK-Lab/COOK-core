import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, keccak256 } from "ethers";
import { stringify } from "yaml";

import { buildUniArtifacts, deployUni, readUniConfig } from "../script/deploy-uni.mjs";
import { RpcProvider } from "./rpc-provider.mjs";

// Anvil's public development key; never load .env in deployment tests.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ENVIRONMENT = {
    BSC_TESTNET_RPC_URL: "https://rpc.invalid.example/test-api-key",
    COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
};
const CONFIG = {
    schemaVersion: 1,
    chainId: 97,
    rpcUrlEnv: "BSC_TESTNET_RPC_URL",
    deployerPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
    wrappedNative: "0xae13d989dac2f0debff460ac112a837c89baa7cd",
    nativeCurrencyLabel: "BNB",
    unsubscribeGasLimit: 300_000,
    confirmations: 2,
    rpcTimeoutMs: 30_000,
    transactionTimeoutMs: 180_000,
    output: "deployments/uniswap-v4/bsc-testnet.json"
};
const CONTRACTS = ["poolManager", "permit2", "positionDescriptor", "positionManager", "stateView"];

async function temporaryConfig(t, overrides = {}) {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-uni-config-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const configPath = path.join(directory, "uniswap-v4.yaml");
    await writeFile(configPath, stringify({ ...CONFIG, ...overrides }));
    return configPath;
}

test("reads BSC Testnet periphery settings and the existing deployer environment variable", async () => {
    const config = await readUniConfig("deploy/uniswap-v4.yaml", ENVIRONMENT);
    assert.equal(config.chainId, 97);
    assert.equal(config.rpcUrl, ENVIRONMENT.BSC_TESTNET_RPC_URL);
    assert.equal(config.rpcUrlEnv, "BSC_TESTNET_RPC_URL");
    assert.equal(config.privateKey, TEST_KEY);
    assert.equal(config.wrappedNative.toLowerCase(), CONFIG.wrappedNative);
    assert.equal(config.nativeCurrencyLabel, "BNB");
    assert.equal(config.unsubscribeGasLimit, 300_000);
    assert.equal(config.confirmations, 2);
    assert.equal(config.rpcTimeoutMs, 30_000);
    assert.equal(config.transactionTimeoutMs, 180_000);
    assert.equal(config.output, "deployments/uniswap-v4/bsc-testnet.json");
});

test("rejects a different chain and unsupported schema before broadcasting", async (t) => {
    for (const chainId of [56, 31337, "97", null]) {
        const configPath = await temporaryConfig(t, { chainId });
        await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), /chainId/);
    }
    const configPath = await temporaryConfig(t, { schemaVersion: 2 });
    await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), /schemaVersion|schema/);
});

test("rejects missing RPC/deployer secrets and invalid private-key scalars", async (t) => {
    const configPath = await temporaryConfig(t);
    for (const name of ["BSC_TESTNET_RPC_URL", "COOK_DEPLOYER_PRIVATE_KEY"]) {
        const environment = { ...ENVIRONMENT };
        delete environment[name];
        await assert.rejects(() => readUniConfig(configPath, environment), new RegExp(name));
    }
    for (const privateKey of ["not-a-key", "0x1234", `0x${"00".repeat(32)}`, `0x${"ff".repeat(32)}`]) {
        await assert.rejects(
            () => readUniConfig(configPath, { ...ENVIRONMENT, COOK_DEPLOYER_PRIVATE_KEY: privateKey }),
            /private key|privateKey|COOK_DEPLOYER_PRIVATE_KEY/i
        );
    }
});

test("requires valid periphery constructors and bounded positive settings", async (t) => {
    for (const field of ["rpcTimeoutMs", "transactionTimeoutMs", "confirmations", "unsubscribeGasLimit"]) {
        const overflow = ["confirmations", "unsubscribeGasLimit"].includes(field) ? Number.MAX_SAFE_INTEGER + 1 : 2_147_483_648;
        for (const value of [0, -1, 1.5, "1000", null, overflow]) {
            const configPath = await temporaryConfig(t, { [field]: value });
            await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), new RegExp(field));
        }
    }
    for (const wrappedNative of [undefined, "not-an-address", `0x${"00".repeat(20)}`]) {
        const configPath = await temporaryConfig(t, { wrappedNative });
        await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), /wrappedNative/);
    }
    for (const nativeCurrencyLabel of [undefined, "", "   "]) {
        const configPath = await temporaryConfig(t, { nativeCurrencyLabel });
        await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), /nativeCurrencyLabel/);
    }
});

test("keeps deployment output inside deployments and requires a JSON manifest", async (t) => {
    for (const output of ["../output.json", "output.json", "deployments/../output.json", "deployments/uniswap-v4/output.yaml"]) {
        const configPath = await temporaryConfig(t, { output });
        await assert.rejects(() => readUniConfig(configPath, ENVIRONMENT), /output/);
    }
});

async function startAnvil(t, chainId) {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    const anvil = spawn("anvil", [
        "--host", "127.0.0.1", "--port", String(port),
        "--chain-id", String(chainId), "--hardfork", "cancun", "--silent"
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const exited = once(anvil, "exit");
    let stderr = "";
    anvil.stderr.on("data", (chunk) => { stderr += chunk; });
    t.after(async () => {
        if (anvil.exitCode === null && !anvil.killed) anvil.kill();
        await exited;
    });
    await once(anvil, "spawn");
    const rpcUrl = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 100; attempt++) {
        if (anvil.exitCode !== null) throw new Error(`Anvil exited: ${stderr}`);
        try {
            const response = await fetch(rpcUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })
            });
            if (Number((await response.json()).result) === chainId) return rpcUrl;
        } catch {
            // The child may still be opening its RPC listener.
        }
        await setTimeout(25);
    }
    throw new Error(`Anvil did not start: ${stderr}`);
}

const integrationSkip = ["anvil", "forge"].some(
    (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0
) ? "Foundry (Anvil and Forge) is not installed" : false;

test("deploys the complete V4 stack on chain 97, resumes and upgrades PoolManager-only manifests", {
    skip: integrationSkip,
    timeout: 180_000
}, async (t) => {
    const proxyNames = ["no_proxy", "NO_PROXY"];
    const oldNoProxy = proxyNames.map((name) => process.env[name]);
    proxyNames.forEach((name) => { process.env[name] = "127.0.0.1,localhost"; });
    t.after(() => {
        proxyNames.forEach((name, index) => {
            if (oldNoProxy[index] === undefined) delete process.env[name];
            else process.env[name] = oldNoProxy[index];
        });
    });
    const rpcUrl = await startAnvil(t, 97);
    const provider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 });
    t.after(() => provider.destroy());
    const environment = { ...ENVIRONMENT, BSC_TESTNET_RPC_URL: rpcUrl };
    await buildUniArtifacts();
    const wethArtifact = JSON.parse(await readFile("out/uniswap-v4-state-view/WETH.sol/WETH.json", "utf8"));
    const wallet = new Wallet(TEST_KEY, provider);
    const weth = await new ContractFactory(wethArtifact.abi, wethArtifact.bytecode.object, wallet).deploy();
    await weth.waitForDeployment();
    const wrappedNative = await weth.getAddress();
    const nonce = async () => BigInt(await provider.send("eth_getTransactionCount", [wallet.address, "latest"]));
    const output = `deployments/uniswap-v4/.test-${process.pid}.json`;
    t.after(() => rm(output, { force: true }));
    const configPath = await temporaryConfig(t, { confirmations: 1, output, wrappedNative });
    const initialNonce = await nonce();
    const snapshot = await provider.send("evm_snapshot", []);

    const manifest = await deployUni({ configPath, build: false, environment });
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.status, "complete");
    assert.equal(manifest.chainId, 97);
    assert.equal(manifest.deployer, wallet.address);
    assert.equal(manifest.owner, wallet.address);
    assert.deepEqual(Object.keys(manifest.contracts), CONTRACTS);
    assert.deepEqual(manifest.configuration, { wrappedNative, wrappedNativeRuntimeHash: keccak256(await provider.getCode(wrappedNative)), nativeCurrencyLabel: "BNB", unsubscribeGasLimit: 300_000 });
    assert.equal(manifest.poolManager, manifest.contracts.poolManager.address);
    for (const name of CONTRACTS) {
        const record = manifest.contracts[name];
        const code = await provider.getCode(record.address);
        assert.notEqual(code, "0x", name);
        assert.ok((code.length - 2) / 2 <= 24_576, `${name} must obey EIP-170`);
        assert.equal(record.status, "complete");
        assert.equal(record.runtimeCodeHash, keccak256(code));
        const receipt = await provider.getTransactionReceipt(record.transactionHash);
        assert.equal(receipt.status, 1);
        assert.equal(receipt.contractAddress, record.address);
        assert.equal(receipt.blockNumber, record.deployedAtBlock);
    }
    assert.equal(manifest.poolManagerRuntimeHash, manifest.contracts.poolManager.runtimeCodeHash);
    const poolManagerArtifact = JSON.parse(await readFile("out/uniswap-v4/PoolManager.sol/PoolManager.json", "utf8"));
    assert.equal(await new Contract(manifest.poolManager, poolManagerArtifact.abi, provider).owner(), wallet.address);
    const serialized = await readFile(output, "utf8");
    assert.deepEqual(JSON.parse(serialized), manifest);
    for (const secret of [TEST_KEY, rpcUrl, ENVIRONMENT.BSC_TESTNET_RPC_URL]) assert.ok(!serialized.includes(secret));
    const deployedNonce = await nonce();
    assert.equal(deployedNonce, initialNonce + 5n);
    assert.deepEqual(await deployUni({ configPath, build: false, environment }), manifest);
    assert.equal(await nonce(), deployedNonce);

    const pending = structuredClone(manifest);
    pending.status = "pending";
    delete pending.completedAt;
    pending.contracts.stateView.status = "pending";
    delete pending.contracts.stateView.runtimeCodeHash;
    delete pending.contracts.stateView.deployedAtBlock;
    await writeFile(output, JSON.stringify(pending));
    const recovered = await deployUni({ configPath, build: false, environment });
    assert.equal(recovered.status, "complete");
    assert.deepEqual(recovered.contracts, manifest.contracts);
    assert.equal(await nonce(), deployedNonce);

    const tampered = structuredClone(manifest);
    tampered.contracts.positionManager.runtimeCodeHash = `0x${"11".repeat(32)}`;
    await writeFile(output, JSON.stringify(tampered));
    await assert.rejects(() => deployUni({ configPath, build: false, environment }), /hash|runtime|mismatch/i);
    assert.equal(await nonce(), deployedNonce);
    await writeFile(output, serialized);
    const changedConfig = await temporaryConfig(t, { confirmations: 1, output, wrappedNative, nativeCurrencyLabel: "ETH" });
    await assert.rejects(() => deployUni({ configPath: changedConfig, build: false, environment }), /configuration/i);
    await assert.rejects(
        () => deployUni({ configPath, build: false, environment: { ...environment, COOK_DEPLOYER_PRIVATE_KEY: `0x${"11".repeat(32)}` } }),
        /configuration|deployer|owner/i
    );
    const wrongRpcUrl = await startAnvil(t, 31337);
    await assert.rejects(
        () => deployUni({ configPath, build: false, environment: { ...environment, BSC_TESTNET_RPC_URL: wrongRpcUrl } }),
        /chain.*97.*31337/i
    );
    assert.equal(await nonce(), deployedNonce);

    // Restore the checkpoint before its first broadcast: replay exactly the signed PM transaction.
    assert.equal(await provider.send("evm_revert", [snapshot]), true);
    const managerRecord = manifest.contracts.poolManager;
    const dropped = { ...manifest, status: "pending", contracts: { poolManager: { ...managerRecord, status: "pending" } } };
    delete dropped.completedAt;
    delete dropped.poolManagerRuntimeHash;
    delete dropped.contracts.poolManager.runtimeCodeHash;
    delete dropped.contracts.poolManager.deployedAtBlock;
    await writeFile(output, JSON.stringify(dropped));
    const replayed = await deployUni({ configPath, build: false, environment });
    assert.equal(replayed.contracts.poolManager.transactionHash, managerRecord.transactionHash);
    assert.equal(replayed.poolManager, manifest.poolManager);
    assert.equal(await nonce(), deployedNonce);

    // Simulate the previously shipped schema 1 output. Only periphery may be newly deployed.
    const legacy = {
        schemaVersion: 1, status: "complete", chainId: 97, deployer: wallet.address, owner: wallet.address,
        startedAt: manifest.startedAt, completedAt: manifest.completedAt, poolManager: manifest.poolManager,
        creationCodeHash: managerRecord.creationCodeHash, transactionHash: managerRecord.transactionHash,
        transactionRequest: managerRecord.transactionRequest, deployedAtBlock: managerRecord.deployedAtBlock,
        poolManagerRuntimeHash: managerRecord.runtimeCodeHash
    };
    await writeFile(output, JSON.stringify(legacy));
    const beforeMigration = await nonce();
    const migrated = await deployUni({ configPath, build: false, environment });
    assert.equal(migrated.schemaVersion, 2);
    assert.equal(migrated.poolManager, manifest.poolManager);
    assert.equal(migrated.contracts.poolManager.transactionHash, managerRecord.transactionHash);
    assert.equal(await nonce(), beforeMigration + 4n);
    assert.deepEqual(await deployUni({ configPath, build: false, environment }), migrated);

    async function recoveryConfig(label, overrides = {}) {
        const recoveryOutput = `deployments/uniswap-v4/.test-${label}-${process.pid}.json`;
        t.after(() => rm(recoveryOutput, { force: true }));
        const recoveryPath = await temporaryConfig(t, {
            output: recoveryOutput, wrappedNative, confirmations: 1, transactionTimeoutMs: 100, ...overrides
        });
        return { recoveryPath, recoveryOutput };
    }
    const { recoveryPath: timeoutPath, recoveryOutput: timeoutOutput } = await recoveryConfig("timeout");
    const beforeTimeout = await nonce();
    await provider.send("evm_setAutomine", [false]);
    await assert.rejects(() => deployUni({ configPath: timeoutPath, build: false, environment }), (error) => error.code === "TIMEOUT");
    const timedOut = JSON.parse(await readFile(timeoutOutput, "utf8"));
    assert.equal(timedOut.status, "pending");
    assert.equal(timedOut.contracts.poolManager.status, "pending");
    assert.equal(timedOut.contracts.poolManager.runtimeCodeHash, undefined);
    assert.equal(BigInt(timedOut.contracts.poolManager.transactionRequest.nonce), beforeTimeout);
    assert.equal(await nonce(), beforeTimeout);
    await provider.send("evm_setAutomine", [true]);
    await provider.send("evm_mine", []);
    const confirmed = await deployUni({ configPath: timeoutPath, build: false, environment });
    assert.equal(confirmed.status, "complete");
    assert.equal(confirmed.contracts.poolManager.transactionHash, timedOut.contracts.poolManager.transactionHash);
    assert.equal(await nonce(), beforeTimeout + 5n);

    const { recoveryPath: failurePath, recoveryOutput: failureOutput } = await recoveryConfig("rpc-failure");
    const getTransactionReceipt = RpcProvider.prototype.getTransactionReceipt;
    try {
        RpcProvider.prototype.getTransactionReceipt = async () => {
            throw Object.assign(new Error("simulated receipt RPC outage"), { code: "NETWORK_ERROR" });
        };
        await assert.rejects(
            () => deployUni({ configPath: failurePath, build: false, environment }),
            (error) => error.code === "NETWORK_ERROR" && error.message === "simulated receipt RPC outage"
        );
    } finally {
        RpcProvider.prototype.getTransactionReceipt = getTransactionReceipt;
    }
    const interrupted = JSON.parse(await readFile(failureOutput, "utf8"));
    assert.equal(interrupted.status, "pending");
    assert.equal(interrupted.contracts.poolManager.status, "pending");
    assert.ok(await provider.getTransaction(interrupted.contracts.poolManager.transactionHash));
    const interruptedNonce = await nonce();
    const recoveredRpc = await deployUni({ configPath: failurePath, build: false, environment });
    assert.equal(recoveredRpc.status, "complete");
    assert.equal(recoveredRpc.contracts.poolManager.transactionHash, interrupted.contracts.poolManager.transactionHash);
    assert.equal(await nonce(), interruptedNonce + 4n);

    const { recoveryPath: confirmationPath, recoveryOutput: confirmationOutput } = await recoveryConfig("confirmations", { confirmations: 2 });
    await assert.rejects(() => deployUni({ configPath: confirmationPath, build: false, environment }), (error) => error.code === "TIMEOUT");
    const awaitingConfirmation = JSON.parse(await readFile(confirmationOutput, "utf8"));
    assert.equal(awaitingConfirmation.contracts.poolManager.status, "pending");
    const firstReceipt = await provider.getTransactionReceipt(awaitingConfirmation.contracts.poolManager.transactionHash);
    assert.equal(await firstReceipt.confirmations(), 1);
    // New periphery deployments also need their own second block.
    let stopped = false;
    const miner = (async () => {
        while (!stopped) { await provider.send("evm_mine", []); await setTimeout(20); }
    })();
    try {
        const resumeConfirmationPath = await temporaryConfig(t, {
            output: confirmationOutput, wrappedNative, confirmations: 2, transactionTimeoutMs: 10_000
        });
        const secondConfirmation = await deployUni({ configPath: resumeConfirmationPath, build: false, environment });
        assert.equal(secondConfirmation.status, "complete");
        assert.equal(secondConfirmation.contracts.poolManager.transactionHash, awaitingConfirmation.contracts.poolManager.transactionHash);
        for (const record of Object.values(secondConfirmation.contracts)) {
            assert.ok(await (await provider.getTransactionReceipt(record.transactionHash)).confirmations() >= 2);
        }
    } finally { stopped = true; await miner; }
});
