import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ContractFactory, FeeData, JsonRpcProvider, Transaction, Wallet, getAddress, getCreateAddress, id, Interface, keccak256 } from "ethers";
import { quickTradeDeployment, quickTradeManifest } from "../script/deploy-quick-trade.mjs";
import { deployConfiguredQuickTrade, readQuickDeploymentConfig } from "../script/deploy-quick-trade-configured.mjs";

const addr = n => `0x${String(n).padStart(40, "0")}`;
const report = { schemaVersion: 3, status: "complete", chainId: 97, contracts: {
    cookCore: { address: addr(1) }, cookFactory: { address: addr(2) }, cookSwapExecutor: { address: addr(3) },
    assetRegistry: { address: addr(4) }, stoveGateway: { address: addr(5), router: addr(6), initialAssetToken: addr(7) }
} };
const owner = addr(8);
const from = addr(9);
const address = getCreateAddress({ from, nonce: 1 });
const hash = id("creation tx");
const blockHash = id("canonical block");
const path = "src/CookQuickTradeRouter.sol";
const dependency = "src/Dependency.sol";
const artifact = "out/CookQuickTradeRouter.sol/CookQuickTradeRouter.json";
const interfaces = new Interface([
    "function core() view returns(address)", "function factory() view returns(address)",
    "function swapExecutor() view returns(address)", "function assetRegistry() view returns(address)",
    "function gateway() view returns(address)", "function stoveRouter() view returns(address)",
    "function registry() view returns(address)", "function usdt() view returns(address)",
    "function isSupportedAsset(address) view returns(bool)", "function owner() view returns(address)",
    "function paused() view returns(bool)", "function allowedExchanges() view returns(uint16[])"
]);

function provider({ plan, mismatch, calldata, canonical = blockHash, reorg = false, sender = from, transactionHash = hash } = {}) {
    const c = report.contracts;
    const created = getCreateAddress({ from: sender, nonce: 1 });
    const answers = {
        [c.cookCore.address]: { factory: c.cookFactory.address, swapExecutor: c.cookSwapExecutor.address },
        [c.cookFactory.address]: { core: c.cookCore.address, assetRegistry: c.assetRegistry.address },
        [c.cookSwapExecutor.address]: { core: c.cookCore.address },
        [c.stoveGateway.address]: { stoveRouter: c.stoveGateway.router, isSupportedAsset: true },
        [created]: { ...plan?.bindings, owner, paused: false, allowedExchanges: [0, 3], ...mismatch }
    };
    let reads = 0;
    return {
        getNetwork: async () => ({ chainId: 97n }),
        getCode: async () => "0x6000",
        getBlock: async () => ({ hash: reorg && reads++ > 0 ? id("reorg") : canonical }),
        getTransaction: async () => ({ hash: transactionHash, chainId: 97n, blockNumber: 42, blockHash, data: calldata ?? plan.transaction.data,
            value: 0n, to: null, from: sender, nonce: 1 }),
        getTransactionReceipt: async () => ({ hash: transactionHash, status: 1, blockNumber: 42, blockHash, contractAddress: created }),
        call: async tx => {
            const method = interfaces.getFunction(tx.data.slice(0, 10));
            assert.ok(answers[tx.to]?.[method.name] !== undefined, `Unexpected ${method.name} on ${tx.to}`);
            return interfaces.encodeFunctionResult(method, [answers[tx.to][method.name]]);
        }
    };
}

test("QuickTrade plans build current inputs and imports pin the reviewed creation and build", async t => {
    const project = await mkdtemp(join(tmpdir(), "cook-quick-deploy-test-"));
    try {
        await mkdir(join(project, "src"));
        await writeFile(join(project, "foundry.toml"), '[profile.default]\nsolc = "0.8.26"\nbytecode_hash = "none"\n');
        const source = `pragma solidity 0.8.26;
import { Dependency } from "./Dependency.sol";
contract CookQuickTradeRouter {
    uint256 public immutable marker;
    constructor(address, address, address, address, uint16[] memory) { marker = 32 + Dependency.marker(); }
}`;
        const dep = `pragma solidity 0.8.26;
library Dependency { function marker() internal pure returns (uint256) { return 10; } }`;
        await writeFile(join(project, path), source);
        await writeFile(join(project, dependency), dep);
        execFileSync("forge", ["build", path, "--quiet"], { cwd: project, stdio: "pipe" });
        const stale = await readFile(join(project, artifact));
        const staleArtifact = JSON.parse(stale);
        const plan = await quickTradeDeployment(provider(), report, owner, [0, 3], project);
        assert.equal(plan.build.creationHash, keccak256(staleArtifact.bytecode.object));
        assert.equal(plan.build.sources[path], id(source));
        assert.equal(plan.build.sources[dependency], id(dep));
        assert.equal(plan.calldataHash, keccak256(plan.transaction.data));
        assert.equal(plan.transaction.value, "0");

        await t.test("changed top-level source replaces stale artifact provenance", async () => {
            const changedSource = source.replace("32 +", "31 +");
            await writeFile(join(project, path), changedSource);
            const changed = await quickTradeDeployment(provider(), report, owner, [0, 3], project);
            assert.equal(changed.build.sources[path], id(changedSource));
            assert.notEqual(changed.build.inputSHA256, plan.build.inputSHA256);
            assert.notEqual(changed.transaction.data, plan.transaction.data);
            assert.deepEqual(await readFile(join(project, artifact)), stale);
            await writeFile(join(project, path), source);
        });
        await t.test("changed transitive input replaces stale artifact provenance", async () => {
            const changedDep = dep.replace("return 10", "return 11");
            await writeFile(join(project, dependency), changedDep);
            const changed = await quickTradeDeployment(provider(), report, owner, [0, 3], project);
            assert.equal(changed.build.sources[path], id(source));
            assert.equal(changed.build.sources[dependency], id(changedDep));
            assert.notEqual(changed.build.inputSHA256, plan.build.inputSHA256);
            assert.notEqual(changed.transaction.data, plan.transaction.data);
            assert.deepEqual(await readFile(join(project, artifact)), stale);
        });
        await t.test("failed build cannot fall back to stale bytecode", async () => {
            await writeFile(join(project, path), "broken Solidity");
            await assert.rejects(() => quickTradeDeployment(provider(), report, owner, [0, 3], project), /Forge build failed/);
        });
        const reviewed = JSON.parse(JSON.stringify(plan));
        await t.test("valid receipt uses the reviewed evidence even after source changes", async () => {
            const manifest = await quickTradeManifest(provider({ plan }), reviewed, hash);
            assert.equal(manifest.status, "ready");
            assert.equal(manifest.address, address);
            assert.equal(manifest.transactionHash, hash);
            assert.equal(manifest.source, plan.source);
            assert.deepEqual(Object.keys(manifest).sort(), [
                "address", "chainId", "core", "deployedAtBlock", "gateway", "registry", "runtimeHash",
                "schemaVersion", "source", "status", "stoveRouter", "swapExecutor", "transactionHash", "usdt"
            ]);
        });
        await t.test("wrong calldata and altered plan evidence are rejected", async () => {
            await assert.rejects(() => quickTradeManifest(provider({ plan, calldata: "0x00" }), reviewed, hash), /does not match/);
            const altered = structuredClone(reviewed);
            altered.build.creationHash = id("unrelated compilation");
            await assert.rejects(() => quickTradeManifest(provider({ plan }), altered, hash), /compiler evidence/);
            const changedSources = structuredClone(reviewed);
            changedSources.build.sources[dependency] = id("unrelated source");
            await assert.rejects(() => quickTradeManifest(provider({ plan }), changedSources, hash), /compiler evidence/);
        });
        await t.test("wrong contract binding and noncanonical receipts are rejected", async () => {
            await assert.rejects(() => quickTradeManifest(provider({ plan, mismatch: { core: addr(10) } }), reviewed, hash), /core binding mismatch/);
            await assert.rejects(() => quickTradeManifest(provider({ plan, canonical: id("wrong block") }), reviewed, hash), /outside the canonical block/);
            await assert.rejects(() => quickTradeManifest(provider({ plan, reorg: true }), reviewed, hash), /block changed/);
        });
    } finally {
        await rm(project, { recursive: true, force: true });
    }
});

test("configured incremental deployment records before broadcast and safely recovers", async t => {
    const project = await mkdtemp(join(tmpdir(), "cook-quick-configured-test-"));
    t.after(() => rm(project, { recursive: true, force: true }));
    await mkdir(join(project, "deploy"));
    await mkdir(join(project, "deployments", "existing"), { recursive: true });
    await mkdir(join(project, "src"));
    await writeFile(join(project, "foundry.toml"), '[profile.default]\nsolc = "0.8.26"\nbytecode_hash = "none"\n');
    await writeFile(join(project, path), 'pragma solidity 0.8.26; contract CookQuickTradeRouter { constructor(address,address,address,address,uint16[] memory) {} }');
    const reportFile = join(project, "deployments", "existing", "deployment.json");
    const original = JSON.stringify(report);
    await writeFile(reportFile, original);
    await writeFile(join(project, "deploy", "core.yaml"), JSON.stringify({ schemaVersion: 2, chainId: 97,
        rpcUrlEnv: "LOCAL_REVIEW_RPC", deployerPrivateKeyEnv: "LOCAL_REVIEW_KEY", confirmations: 2, stoveGateway: { owner } }));
    const configPath = "deploy/quick.yaml";
    const settings = { schemaVersion: 1, coreConfig: "deploy/core.yaml", deploymentFile: "deployments/existing/deployment.json", exchanges: [0, 3] };
    await writeFile(join(project, configPath), JSON.stringify(settings));
    const config = await readQuickDeploymentConfig(configPath, project);
    assert.equal(config.owner, owner);
    assert.equal(config.manifestFile, join(project, "deployments/existing/quick-trade.json"));
    const directoryHandle = await open(project, "r");
    const fileHandlePrototype = Object.getPrototypeOf(directoryHandle);
    const originalSync = fileHandlePrototype.sync;
    await directoryHandle.close();
    let failDirectorySync = false;
    t.mock.method(fileHandlePrototype, "sync", async function (...args) {
        if ((await this.stat()).isDirectory() && failDirectorySync) throw new Error("directory sync failed");
        return originalSync.apply(this, args);
    });

    // Deterministic local-test key only; the fake provider never sends a network transaction.
    const key = id("Cook incremental deployment local test wallet");
    const signer = new Wallet(key);
    let plan, sent, mined = false, broadcasts = 0, loseResponse = true;
    const base = () => provider({ plan, sender: signer.address, transactionHash: sent?.hash });
    const rpc = {
        getNetwork: async () => ({ chainId: 97n }),
        getCode: async () => "0x6000",
        call: async tx => base().call(tx),
        getBlock: async () => ({ hash: blockHash }),
        getTransactionCount: async () => 1,
        estimateGas: async () => 1_000_000n,
        getFeeData: async () => new FeeData(1n),
        getTransaction: async () => sent ? base().getTransaction() : null,
        getTransactionReceipt: async () => mined ? base().getTransactionReceipt() : null,
        waitForTransaction: async () => mined ? base().getTransactionReceipt() : null,
        broadcastTransaction: async raw => {
            const journal = JSON.parse(await readFile(config.journalFile, "utf8"));
            assert.equal(journal.signedTransaction, raw, "exact signed bytes must be on disk before broadcast");
            sent = Transaction.from(raw);
            broadcasts++;
            mined = true;
            if (loseResponse) throw new Error("response lost after acceptance");
            return { hash: sent.hash };
        }
    };
    const run = broadcast => deployConfiguredQuickTrade({ configPath, broadcast, projectRoot: project,
        environment: { LOCAL_REVIEW_KEY: key }, provider: rpc });
    await assert.rejects(() => run(true), /quick-trade-plan first/);
    assert.equal(broadcasts, 0);
    const planned = await run(false);
    assert.equal(planned.status, "planned");
    plan = JSON.parse(await readFile(config.planFile, "utf8"));
    assert.equal((await stat(config.planFile)).mode & 0o777, 0o600);
    assert.equal((await run(false)).calldataHash, planned.calldataHash);
    failDirectorySync = true;
    await assert.rejects(() => run(true), /directory sync failed/);
    assert.equal(broadcasts, 0, "a visible but not durable journal cannot authorize broadcasting");
    await assert.rejects(() => run(true), /directory sync failed/);
    assert.equal(broadcasts, 0, "recovery must retry the failed durability barrier");
    failDirectorySync = false;
    await assert.rejects(() => run(true), /response lost/);
    assert.equal(broadcasts, 1);
    assert.equal((await stat(config.journalFile)).mode & 0o777, 0o600);
    loseResponse = false;
    assert.equal((await run(true)).action, "deployed");
    assert.equal(broadcasts, 1, "accepted transaction must not trigger a second deployment");
    assert.equal((await stat(config.manifestFile)).mode & 0o777, 0o644);
    const complete = await deployConfiguredQuickTrade({ configPath, broadcast: true, projectRoot: project, environment: {}, provider: rpc });
    assert.equal(complete.action, "already_deployed");
    assert.equal(broadcasts, 1);
    assert.equal(await readFile(reportFile, "utf8"), original, "original deployment report is never rewritten");
    await writeFile(join(project, configPath), JSON.stringify({ ...settings, owner: addr(10) }));
    await assert.rejects(() => run(true), /differs from current config/);
    await writeFile(join(project, configPath), JSON.stringify(settings));

    await t.test("lock prevents concurrent work and pending evidence cannot choose another nonce", async () => {
        await writeFile(config.lockFile, "existing owner\n");
        await assert.rejects(() => run(true), /locked/);
        await rm(config.lockFile);
        await rm(config.manifestFile);
        const raw = JSON.parse(await readFile(config.journalFile, "utf8")).signedTransaction;
        mined = false;
        sent = null;
        rpc.getTransactionCount = async () => 2;
        await assert.rejects(() => run(true), /nonce was consumed/);
        assert.equal(broadcasts, 1);
        rpc.getTransactionCount = async () => 1;
        assert.equal((await run(true)).action, "deployed");
        assert.equal(JSON.parse(await readFile(config.journalFile, "utf8")).signedTransaction, raw);
        assert.equal(broadcasts, 2, "only the same persisted signed transaction is rebroadcast");
    });
    await t.test("wrong chain and unordered policy fail before broadcasting", async () => {
        const before = broadcasts;
        await writeFile(join(project, configPath), JSON.stringify({ ...settings, exchanges: [3, 0] }));
        await assert.rejects(() => run(true), /sorted distinct/);
        await writeFile(join(project, configPath), JSON.stringify(settings));
        rpc.getNetwork = async () => ({ chainId: 56n });
        await assert.rejects(() => run(true), /does not match the RPC chain/);
        assert.equal(broadcasts, before);
    });
});

test("QuickTrade CLI sets output modes under both umasks and refuses existing files", async t => {
    const directory = await mkdtemp(join(tmpdir(), "cook-quick-output-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const reportFile = join(directory, "deployment.json");
    await writeFile(reportFile, JSON.stringify(report));

    let plan;
    const block = { hash: blockHash, number: "0x2a", parentHash: id("parent"), timestamp: "0x1",
        difficulty: "0x0", gasLimit: "0x100000", gasUsed: "0x10000", extraData: "0x", transactions: [] };
    const methods = {
        eth_chainId: () => "0x61",
        eth_getCode: () => provider().getCode(),
        eth_call: ([tx]) => provider({ plan }).call({ to: getAddress(tx.to), data: tx.data }),
        eth_getBlockByNumber: () => block,
        eth_getTransactionByHash: () => ({ hash, blockHash, blockNumber: block.number,
            chainId: "0x61", from, to: null, nonce: "0x1", value: "0x0", input: plan.transaction.data,
            gas: block.gasLimit, gasPrice: "0x1", v: "0x1b", r: id("r"), s: id("s") }),
        eth_getTransactionReceipt: () => ({ transactionHash: hash, blockHash, blockNumber: block.number,
            from, to: null, contractAddress: address, status: "0x1", transactionIndex: "0x0",
            gasUsed: block.gasUsed, cumulativeGasUsed: block.gasUsed, effectiveGasPrice: "0x1", logs: [] })
    };
    const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const payload = JSON.parse(body);
        const answer = async ({ id, method, params }) => {
            try {
                assert.ok(Object.hasOwn(methods, method), `Unexpected RPC method ${method}`);
                return { jsonrpc: "2.0", id, result: await methods[method](params) };
            } catch (error) {
                return { jsonrpc: "2.0", id, error: { code: -32603, message: error.message } };
            }
        };
        const result = Array.isArray(payload) ? await Promise.all(payload.map(answer)) : await answer(payload);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(result));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

    const cli = fileURLToPath(new URL("../script/deploy-quick-trade.mjs", import.meta.url));
    const exec = promisify(execFile);
    const env = { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
        QUICK_TRADE_TEST_RPC: `http://127.0.0.1:${server.address().port}` };
    for (const umask of ["022", "077"]) {
        const planFile = join(directory, `plan-${umask}.json`);
        const manifestFile = join(directory, `manifest-${umask}.json`);
        const run = (...args) => exec("/bin/sh", ["-c", 'umask "$1" && shift && exec "$@"', "quick-trade-test", umask,
            process.execPath, cli, "--rpc-env", "QUICK_TRADE_TEST_RPC", ...args], { env, timeout: 120_000 });
        const generatePlan = () => run("--deployment", reportFile, "--owner", owner, "--exchanges", "0,3", "--output", planFile);
        const exportManifest = () => run("--plan", planFile, "--receipt", hash, "--output", manifestFile);
        await generatePlan();
        plan = JSON.parse(await readFile(planFile, "utf8"));
        await exportManifest();
        assert.deepEqual(JSON.parse(await readFile(manifestFile, "utf8")), await quickTradeManifest(provider({ plan }), plan, hash));

        for (const [file, mode, retry] of [[manifestFile, 0o644, exportManifest], [planFile, 0o600, generatePlan]]) {
            assert.equal((await stat(file)).mode & 0o777, mode, `incorrect mode on ${file}`);
            const content = "existing output\n";
            await writeFile(file, content);
            await assert.rejects(retry, /EEXIST/);
            assert.equal(await readFile(file, "utf8"), content);
            assert.equal((await stat(file)).mode & 0o777, mode);
        }
    }
});

test("configured deployment signs one real transaction on an owned local Anvil", { timeout: 60_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "cook-quick-local-anvil-"));
    const root = fileURLToPath(new URL("../", import.meta.url));
    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const anvil = spawn("anvil", ["--silent", "--host", "127.0.0.1", "--port", String(port), "--chain-id", "97", "--block-time", "1"], { stdio: "ignore" });
    const exited = once(anvil, "exit");
    const url = `http://127.0.0.1:${port}`;
    let rpc;
    t.after(async () => {
        if (rpc) rpc.destroy();
        if (anvil.exitCode === null && anvil.signalCode === null) anvil.kill("SIGTERM");
        await exited;
        await rm(directory, { recursive: true, force: true });
    });
    let ready = false;
    for (let i = 0; i < 50; i++) {
        try {
            const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "web3_clientVersion", params: [] }), signal: AbortSignal.timeout(200) });
            if (/anvil/i.test((await response.json()).result)) { ready = true; break; }
        } catch { /* Wait only for the child process owned by this test. */ }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    rpc = new JsonRpcProvider(url, undefined, { cacheTimeout: -1 });
    assert.equal((await rpc.getNetwork()).chainId, 97n);
    await symlink(join(root, "src"), join(directory, "src"));
    await symlink(join(root, "lib"), join(directory, "lib"));
    await copyFile(join(root, "foundry.toml"), join(directory, "foundry.toml"));
    await copyFile(join(root, "remappings.txt"), join(directory, "remappings.txt"));
    await mkdir(join(directory, "fixtures"));
    await writeFile(join(directory, "fixtures", "Protocol.sol"), `pragma solidity 0.8.26;
contract Protocol {
 function core() external view returns(address) { return address(this); }
 function factory() external view returns(address) { return address(this); }
 function swapExecutor() external view returns(address) { return address(this); }
 function poolManager() external view returns(address) { return address(this); }
 function assetRegistry() external view returns(address) { return address(this); }
 function stoveRouter() external view returns(address) { return address(this); }
 function isSupportedAsset(address) external pure returns(bool) { return true; }
}`);
    execFileSync("forge", ["build", "fixtures/Protocol.sol", "--quiet"], { cwd: directory, stdio: "pipe" });
    const artifact = JSON.parse(await readFile(join(directory, "out/Protocol.sol/Protocol.json"), "utf8"));
    const protocol = await new ContractFactory(artifact.abi, artifact.bytecode.object, await rpc.getSigner(0)).deploy();
    await protocol.waitForDeployment();
    const dependency = await protocol.getAddress();
    const localReport = { schemaVersion: 3, status: "complete", chainId: 97, contracts: {
        cookCore: { address: dependency }, cookFactory: { address: dependency }, assetRegistry: { address: dependency },
        cookSwapExecutor: { address: dependency }, stoveGateway: { address: dependency, router: dependency, initialAssetToken: dependency }
    } };
    const payer = Wallet.createRandom();
    await rpc.send("anvil_setBalance", [payer.address, "0x8ac7230489e80000"]);
    await mkdir(join(directory, "deploy"));
    await mkdir(join(directory, "deployments/local"), { recursive: true });
    const original = JSON.stringify(localReport);
    const oldReportFile = join(directory, "deployments/local/deployment.json");
    await writeFile(oldReportFile, original);
    await writeFile(join(directory, "deploy/core.yaml"), JSON.stringify({ schemaVersion: 2, chainId: 97,
        rpcUrlEnv: "LOCAL_RPC", deployerPrivateKeyEnv: "LOCAL_KEY", confirmations: 2, stoveGateway: { owner: payer.address } }));
    await writeFile(join(directory, "deploy/quick.yaml"), JSON.stringify({ schemaVersion: 1,
        coreConfig: "deploy/core.yaml", deploymentFile: "deployments/local/deployment.json", exchanges: [0, 3], receiptTimeoutMs: 15000 }));
    const options = { configPath: "deploy/quick.yaml", projectRoot: directory, provider: rpc, environment: { LOCAL_KEY: payer.privateKey } };
    assert.equal((await deployConfiguredQuickTrade(options)).status, "planned");
    const result = await deployConfiguredQuickTrade({ ...options, broadcast: true });
    assert.equal(result.action, "deployed");
    assert.notEqual(await rpc.getCode(result.address), "0x");
    assert.equal(await rpc.getTransactionCount(payer.address), 1);
    assert.equal((await deployConfiguredQuickTrade({ ...options, broadcast: true })).action, "already_deployed");
    assert.equal(await rpc.getTransactionCount(payer.address), 1);
    assert.equal(await readFile(oldReportFile, "utf8"), original);
    assert.equal((await stat(result.manifestFile)).mode & 0o777, 0o644);
});
