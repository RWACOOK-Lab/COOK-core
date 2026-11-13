import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ContractFactory, Wallet, id, parseEther, toQuantity } from "ethers";
import { stringify as stringifyYaml } from "yaml";
import { parseArgs, receiptFor, runStoveFork, runStoveForkCommand } from "../script/stove-fork-lifecycle.mjs";
import {
    TESTNET_ROUTER, TESTNET_DEFAULT_ASSET, StoveForkError, assertFork, isLocalUrl, normalizeForkConfig, quoteIdentity,
    renderSetupData, startNode, stopNode, validateFixture
} from "./stove-fork.mjs";

const CALLER = "0x0000000000000000000000000000000000000001";
const STOCK = "0x0000000000000000000000000000000000000002";
const CONFIG = { schemaVersion: 1, chainId: 97, rpcUrlEnv: "RPC", router: TESTNET_ROUTER, initialAssetToken: TESTNET_DEFAULT_ASSET,
    fork: { blockNumber: null, port: 8567 }, funding: { nativeBalance: "10" } };
const ENV = { RPC: "https://example.invalid/private-rpc" };
const normalized = normalizeForkConfig(CONFIG, ENV);
function fixture() {
    return { trades: [true, false].map(isBuy => ({ caller: CALLER,
        maxAmountIn: isBuy ? "110" : "2", minAmountOut: "1", signature: "0x1234",
        quote: { quoteId: id(`default-${isBuy}`), ticker: "TSLA", exchange: 0, isBuy, chainId: "97", amountType: "stablecoin_in",
            amountIn: isBuy ? "100" : "1", amountInUsed: isBuy ? "100" : "1", amountOut: isBuy ? "5" : "90",
            feeAmount: "1", stockToken: STOCK, assetToken: TESTNET_DEFAULT_ASSET, price: "100", expiresAt: "1900000000" } })) };
}
async function freePort() {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

test("Stove fork preserves signed Testnet identity and rejects unsafe endpoints/config", () => {
    assert.equal(normalized.chainId, 97);
    assert.equal(normalized.upstreamUrl, ENV.RPC);
    assert.equal(normalized.funding.assetHolder, null);
    assert.equal(normalizeForkConfig({ ...CONFIG, funding: { assetHolder: CALLER } }, ENV).funding.assetHolder, CALLER);
    for (const url of ["https://127.0.0.1", "http://example.com", "http://127.0.0.1.evil/", "http://user:pass@localhost/", "http://localhost/?key=secret"]) assert.equal(isLocalUrl(url), false);
    for (const url of ["http://127.0.0.1:9999", "http://localhost:8545/", "http://[::1]:8545/"]) assert.equal(isLocalUrl(url), true);
    for (const changes of [{ chainId: 56 }, { schemaVersion: 2 }, { router: CALLER.replace(/1$/, "0") }, { fork: { port: 80 } },
        { fork: { blockNumber: -1 } }, { rpcTimeoutMs: 0 }, { funding: { nativeBalance: "0" } },
        { assetToken: TESTNET_DEFAULT_ASSET }, { assetTokens: [TESTNET_DEFAULT_ASSET] },
        { initialAssetToken: undefined }, { initialAssetToken: CONFIG.router }, { initialAssetToken: "0x00" },
        { funding: { assetHolder: "0x0000000000000000000000000000000000000000" } }, { funding: { assetHolder: "invalid" } }]) {
        assert.throws(() => normalizeForkConfig({ ...CONFIG, ...changes }, ENV));
    }
    assert.throws(() => normalizeForkConfig(CONFIG, { RPC: "http://example.com" }), /HTTPS or localhost/);
    assert.throws(() => normalizeForkConfig(CONFIG, {}), /RPC is required/);
    assert.deepEqual(parseArgs(["--config", "custom.yaml", "--fixture", "fixture.json"]), { configFile: "custom.yaml", fixtureFile: "fixture.json" });
    assert.deepEqual(parseArgs(["--ticker", "TSLAs"]), { configFile: "deploy/stove-fork.yaml", ticker: "TSLAs" });
    assert.deepEqual(parseArgs(["--all"]), { configFile: "deploy/stove-fork.yaml", all: true });
    for (const args of [["--config"], ["--fixture", "--config"], ["--rpc-url", "https://public.invalid"],
        ["--ticker", "bad ticker"], ["--all", "--fixture", "f.json"], ["--all", "--ticker", "TSLA"],
        ["--ticker", "TSLAs", "--fixture", "f.json"]]) assert.throws(() => parseArgs(args));
});

test("ticker suite follows configuration, builds once and never aggregates a failed case as passed", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-stove-suite-"));
    try {
        const configFile = path.join(directory, "config.yaml");
        const config = { ...CONFIG, quoteApi: { ticker: "TSLA", testTickers: ["TSLA", "TSLAs"] }, outputDirectory: directory };
        await writeFile(configFile, stringifyYaml(config));
        const options = { configFile, env: ENV, all: true };
        const calls = [];
        const success = async (options, realStoveVerified = false) => {
            calls.push([options.ticker, options.build]);
            return { report: { status: realStoveVerified ? "stove-testnet-fork-passed" : "configured-router-fork-passed",
                configuredRouterForkVerified: true, realStoveVerified, creationBytecodeHash: id("suite-artifact") },
            evidenceFile: path.join(directory, `${options.ticker}.json`) };
        };
        const passed = await runStoveForkCommand(options, success);
        assert.deepEqual(calls, [["TSLA", true], ["TSLAs", false]]);
        assert.equal(passed.summary.allPassed, true);
        assert.equal(passed.summary.status, "configured-router-fork-suite-passed");
        assert.equal(passed.summary.realStoveVerified, false);
        assert.equal(passed.summary.productionReleaseVerified, false);
        assert.deepEqual(passed.summary.cases.map(result => result.ticker), config.quoteApi.testTickers);
        assert.equal(JSON.parse(await readFile(passed.summaryFile, "utf8")).allPassed, true);
        const real = await runStoveForkCommand(options, options => success(options, true));
        assert.equal(real.summary.realStoveVerified, true);
        assert.equal(real.summary.status, "stove-testnet-fork-suite-passed");
        for (const failedTicker of config.quoteApi.testTickers) {
            calls.length = 0;
            let failed;
            try {
                await runStoveForkCommand(options, async options => {
                    if (options.ticker === failedTicker) {
                        calls.push([options.ticker, options.build]);
                        const error = new StoveForkError("Intentional mock case failure"); error.evidenceFile = `${failedTicker}-failure.json`; throw error;
                    }
                    return success(options, true);
                });
            } catch (error) { failed = error; }
            const summary = JSON.parse(await readFile(failed.evidenceFile, "utf8"));
            assert.equal(summary.allPassed, false); assert.equal(summary.realStoveVerified, false);
            assert.equal(summary.status, "stove-fork-suite-failed");
            assert.deepEqual(calls, [["TSLA", true], ["TSLAs", false]]);
            assert.equal(summary.cases.find(result => result.ticker === failedTicker).evidenceFile, `${failedTicker}-failure.json`);
        }
        await assert.rejects(runStoveForkCommand(options, async options => {
            const result = await success(options, true);
            result.report.creationBytecodeHash = id(options.ticker); return result;
        }), /suite failed/);
        for (const testTickers of [[], ["TSLA", "TSLA"], ["bad ticker"], undefined]) {
            await writeFile(configFile, stringifyYaml({ ...config, quoteApi: { testTickers } }));
            await assert.rejects(runStoveForkCommand(options, success), /testTickers/);
        }
        await assert.rejects(runStoveForkCommand({ ...options, fixtureFile: "f.json" }, success), /cannot be combined/);
        const single = { configFile, ticker: "TSLAs" };
        assert.deepEqual(await runStoveForkCommand(single, async options => options), single);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("fixture rejects wrong chain, duplicate quotes, invalid budget and malformed setup", () => {
    assert.equal(validateFixture(fixture(), normalized).trades.length, 2);
    for (const alter of [
        f => { f.trades[0].quote.chainId = "56"; },
        f => { f.trades[0].quote.chainId = 97; },
        f => { f.trades[1].quote.quoteId = f.trades[0].quote.quoteId; },
        f => { f.trades[0].quote.assetToken = STOCK; },
        f => { f.trades[0].quote.stockToken = TESTNET_DEFAULT_ASSET; },
        f => { f.trades[0].quote.amountInUsed = "111"; },
        f => { f.trades[0].maxAmountIn = "1e20"; },
        f => { f.trades[0].minAmountOut = "0"; },
        f => { f.trades[0].quote.amountOut = String(1n << 256n); },
        f => { f.trades[1].quote.isBuy = true; },
        f => { f.trades[1].quote.stockToken = CALLER; },
        f => { f.trades[1].quote.ticker = "AAPL"; },
        f => { f.trades[1].caller = STOCK; },
        f => { f.trades[1].maxAmountIn = "6"; },
        f => { f.trades.pop(); },
        f => { f.trades[0].signature = "secret"; },
        f => { f.setupTransactions = [{ from: CALLER, to: STOCK, data: "0x$ENV" }]; }
    ]) { const f = fixture(); alter(f); assert.throws(() => validateFixture(f, normalized)); }
    const rendered = renderSetupData("0x12345678$GATEWAY", CALLER);
    assert.equal(rendered, `0x12345678${CALLER.slice(2).padStart(64, "0")}`);
});

test("fork attestation rejects changed instance, wrong origin chain/block/hash", async () => {
    const source = { number: 123, hash: `0x${"11".repeat(32)}` };
    const metadata = { instanceId: "owned", forkedNetwork: { chainId: 97, forkBlockNumber: 123, forkBlockHash: source.hash } };
    const provider = { getNetwork: async () => ({ chainId: 97n }), send: async () => metadata };
    assert.equal(await assertFork(provider, source), "owned");
    await assert.rejects(() => assertFork(provider, source, "different"), /instance changed/);
    for (const changes of [{ chainId: 56 }, { forkBlockNumber: 124 }, { forkBlockHash: id("wrong") }]) {
        await assert.rejects(() => assertFork({ ...provider, send: async () => ({ ...metadata, forkedNetwork: { ...metadata.forkedNetwork, ...changes } }) }, source), /mismatch/);
    }
});

test("occupied port is left intact instead of reusing another service", async () => {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try { await assert.rejects(() => startNode({ port: server.address().port }), /occupied/); assert.equal(server.listening, true); }
    finally { await new Promise(resolve => server.close(resolve)); }
});

test("failed receipts require the actual mined revert selector, including trace availability", async () => {
    const hash = id("failed-receipt"), selector = id("UnsupportedAsset()").slice(0, 10);
    const provider = {
        getTransactionReceipt: async () => ({ status: 0, blockNumber: 1, logs: [] }),
        send: async (method, params) => {
            assert.equal(method, "debug_traceTransaction");
            assert.deepEqual(params, [hash, { tracer: "callTracer" }]);
            return { output: selector, input: "SECRET_SIGNATURE" };
        }
    };
    const receipt = await receiptFor(provider, { hash }, 0, selector);
    assert.equal(receipt.revertSelector, selector);
    assert.ok(!JSON.stringify(receipt).includes("SECRET_SIGNATURE"));
    for (const trace of [{ error: "out of gas", output: "0x" }, { output: id("RouterFailure()").slice(0, 10) }, {}]) {
        await assert.rejects(() => receiptFor({ ...provider, send: async () => trace }, { hash }, 0, selector), /expected contract error/);
    }
    await assert.rejects(() => receiptFor({ ...provider, send: async () => { throw new Error("SECRET_RPC"); } }, { hash }, 0, selector),
        { message: "Cannot verify mined transaction revert selector" });
});

test("Gateway mines default-asset buy/sell, rejects both after removal and cleans up its owned node", { timeout: 120_000 }, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-stove-fork-"));
    let source;
    try {
        // Target only the migrated mocks; production runs never compile the full Solidity test suite.
        execFileSync("forge", ["build", "test/gateway/mocks/MockERC20.sol", "test/gateway/mocks/MockStoveRouter.sol", "-q"], { stdio: "pipe" });
        source = await startNode({ port: await freePort() });
        const provider = source.provider;
        await provider.send("anvil_setBlockTimestampInterval", [0]);
        const admin = Wallet.createRandom().connect(provider);
        await provider.send("anvil_setBalance", [admin.address, toQuantity(parseEther("100"))]);
        const create = async (name, args) => {
            const artifact = JSON.parse(await readFile(`out/${name}.sol/${name}.json`, "utf8"));
            const contract = await new ContractFactory(artifact.abi, artifact.bytecode.object, admin).deploy(...args);
            await contract.waitForDeployment(); return contract;
        };
        const quoteSigner = Wallet.createRandom();
        const asset = await create("MockERC20", ["FORK.USDT", 18]);
        const stock = await create("MockERC20", ["FORK.STOCK", 0]);
        const router = await create("MockStoveRouter", [quoteSigner.address]);
        const caller = Wallet.createRandom().address;
        await (await asset.mint(caller, 100n)).wait();
        await (await asset.mint(admin.address, 1000n)).wait();
        const block = await provider.getBlock("latest");
        let fork;
        try {
            const forkUrl = `${source.rpcUrl}/?token=SECRET_LOCAL_RPC`;
            fork = await startNode({ port: await freePort(), forkUrl, blockNumber: block.number });
            assert.ok(!fork.child.spawnargs.some(value => value.includes("SECRET_LOCAL_RPC") || value.includes(source.rpcUrl)));
            assert.ok(!fork.child.spawnargs.includes("--fork-url"));
            await assertFork(fork.provider, block);
        } finally { await fork?.provider.destroy(); await stopNode(fork?.child); }
        const failedPort = await freePort();
        await assert.rejects(startNode({ port: failedPort, forkUrl: "http://127.0.0.1:1/SECRET_RPC", blockNumber: block.number }),
            { message: "Cannot initialize local Anvil fork; check upstream RPC access" });
        const failureProbe = net.createServer();
        await new Promise((resolve, reject) => { failureProbe.once("error", reject); failureProbe.listen(failedPort, "127.0.0.1", resolve); });
        await new Promise(resolve => failureProbe.close(resolve));
        const port = await freePort();
        const config = { ...CONFIG, router: await router.getAddress(), initialAssetToken: await asset.getAddress(),
            rpcUrlEnv: "MOCK_UPSTREAM", funding: { nativeBalance: "10", assetHolder: admin.address },
            fork: { port, blockNumber: block.number }, outputDirectory: path.join(directory, "evidence") };
        const configFile = path.join(directory, "config.yaml");
        await writeFile(configFile, stringifyYaml(config));
        const routerAbi = JSON.parse(await readFile("abi/IStoveRouter.json", "utf8"));
        const types = { Quote: routerAbi.find(e => e.name === "getQuoteDigest").inputs[0].components.map(({ name, type }) => ({ name, type })) };
        const domain = { name: "StoveRouter", version: "1", chainId: 97, verifyingContract: config.router };
        const f = fixture();
        for (const trade of f.trades) {
            trade.caller = caller; trade.expectedQuoteSigner = quoteSigner.address;
            Object.assign(trade.quote, { stockToken: await stock.getAddress(), assetToken: config.initialAssetToken, expiresAt: String(block.timestamp + 10),
                amountIn: trade.quote.isBuy ? "100" : "1", amountInUsed: trade.quote.isBuy ? "100" : "1",
                amountOut: trade.quote.isBuy ? "5" : "90", feeAmount: trade.quote.isBuy ? "1" : "0" });
            trade.maxAmountIn = trade.quote.isBuy ? "110" : "2"; trade.minAmountOut = trade.quote.amountOut;
            trade.signature = await quoteSigner.signTypedData(domain, types, trade.quote);
            const identity = quoteIdentity(routerAbi, config, trade.quote, trade.signature, quoteSigner.address);
            assert.equal(identity.recoveredSigner, quoteSigner.address);
            assert.throws(() => quoteIdentity(routerAbi, config, trade.quote, trade.signature, caller), /signer mismatch/);
        }
        const fixtureFile = path.join(directory, "fixture.json"); await writeFile(fixtureFile, JSON.stringify(f));
        const { report } = await runStoveFork({ configFile, fixtureFile, env: { MOCK_UPSTREAM: source.rpcUrl }, build: false });
        assert.equal(report.status, "configured-router-fork-passed"); assert.equal(report.realStoveVerified, false);
        assert.equal(report.trades.length, 2); assert.equal(report.cleanedUpOwnedNode, true);
        assert.equal(report.trades[0].fundingTransactions.length, 1);
        assert.equal(report.trades[0].fundingTransactions[0].status, 1);
        assert.equal(report.initialAssetToken.address, config.initialAssetToken);
        assert.equal(report.initialAssetToken.decimals, 18);
        assert.deepEqual(report.trades.map(trade => trade.assetToken), [config.initialAssetToken, config.initialAssetToken]);
        assert.deepEqual(report.trades.map(trade => trade.amountInSpent), ["100", "1"]);
        assert.deepEqual(report.trades.map(trade => trade.refund), ["10", "1"]);
        assert.equal(report.assetSupport.removed.status, 1);
        assert.equal(report.assetSupport.restored.status, 1);
        assert.deepEqual(report.assetSupport.blockedTrades.map(trade => trade.direction), ["mint", "redeem"]);
        for (const trade of report.assetSupport.blockedTrades) {
            assert.equal(trade.status, 0);
            assert.equal(trade.selector, id("UnsupportedAsset()").slice(0, 10));
            assert.equal(trade.revertSelector, trade.selector);
        }
        for (const trade of report.trades) {
            assert.equal(trade.routerAllowanceAfter, "0"); assert.equal(trade.minimumOutputRollback.status, 0);
            assert.equal(trade.minimumOutputRollback.revertSelector, id("InsufficientOutput(uint256,uint256)").slice(0, 10));
            assert.equal(trade.replayRollback.status, 0); assert.equal(trade.replayRollback.entryPoint, "gateway");
            assert.equal(trade.replayRollback.revertSelector, id("QuoteAlreadyUsed()").slice(0, 10));
            assert.equal(trade.replayRollback.selector, trade.replayRollback.revertSelector);
            assert.equal(trade.historicalInputBefore, trade.historicalInputAfter);
        }
        const small = structuredClone(f);
        for (const trade of small.trades) {
            trade.quote.quoteId = id(`one-share-${trade.quote.assetToken}-${trade.quote.isBuy}`);
            if (trade.quote.isBuy) trade.quote.amountOut = "1";
            trade.minAmountOut = trade.quote.amountOut;
            if (!trade.quote.isBuy) trade.maxAmountIn = "1";
            trade.signature = await quoteSigner.signTypedData(domain, types, trade.quote);
        }
        small.setupTransactions = [{ from: admin.address, to: config.router,
            data: router.interface.encodeFunctionData("setWhitelist", [CALLER, false, false]) }];
        const smallFile = path.join(directory, "one-share.json"); await writeFile(smallFile, JSON.stringify(small));
        const fallback = await runStoveFork({ configFile, fixtureFile: smallFile, env: { MOCK_UPSTREAM: source.rpcUrl }, build: false });
        for (const trade of fallback.report.trades.filter(trade => trade.direction === "redeem")) {
            assert.equal(trade.replayRollback.entryPoint, "router"); assert.equal(trade.replayRollback.status, 0);
            assert.equal(trade.replayRollback.revertSelector, id("QuoteAlreadyUsed()").slice(0, 10));
        }
        assert.equal(fallback.report.localSetupApplied, true);
        assert.equal(fallback.report.realStoveVerified, false);
        assert.equal(fallback.report.setupTransactions[0].from, admin.address);
        assert.equal(fallback.report.setupTransactions[0].calldataHash.length, 66);
        const rejected = structuredClone(f);
        rejected.setupTransactions = [{ from: admin.address, to: config.router,
            data: router.interface.encodeFunctionData("setExecuteFailure", [true]) }];
        const rejectedFile = path.join(directory, "rejected-router.json"); await writeFile(rejectedFile, JSON.stringify(rejected));
        let rejectedRun;
        try { await runStoveFork({ configFile, fixtureFile: rejectedFile, env: { MOCK_UPSTREAM: source.rpcUrl }, build: false }); }
        catch (error) { rejectedRun = error; }
        const diagnostic = JSON.parse(await readFile(rejectedRun.evidenceFile, "utf8"));
        assert.equal(diagnostic.substage, "gateway-trade-simulation");
        assert.equal(diagnostic.revertSelector, id("RouterFailure()").slice(0, 10));
        assert.equal(diagnostic.failedCallTrace.returnSelector, diagnostic.revertSelector);
        assert.equal(diagnostic.realStoveVerified, false);
        assert.equal(Object.hasOwn(diagnostic, "directRouterSimulation"), false,
            "an unfunded Router call must not be presented as an equivalent diagnostic");
        assert.equal(diagnostic.failedCallTrace.from.toLowerCase(), caller.toLowerCase());
        assert.equal(diagnostic.failedCallTrace.to.toLowerCase(), diagnostic.gateway.toLowerCase());
        for (const trade of rejected.trades) assert.ok(!JSON.stringify(diagnostic).includes(trade.signature), "diagnostics must not persist quote signatures");
        let failure;
        try { await runStoveFork({ configFile, env: { MOCK_UPSTREAM: source.rpcUrl }, build: false,
            fixtureFactory: async () => { throw new Error("https://private.example/SECRET APIKEY"); } }); }
        catch (error) { failure = error; }
        assert.ok(failure?.evidenceFile); assert.doesNotMatch(failure.message, /SECRET|APIKEY/);
        const evidence = JSON.parse(await readFile(failure.evidenceFile, "utf8"));
        assert.equal(evidence.status, "preflight-only"); assert.equal(evidence.realStoveVerified, false);
        assert.equal(evidence.cleanedUpOwnedNode, true);
        // A signal received before a fixture is ready must never turn into a passed run.
        execFileSync(process.execPath, ["--input-type=module", "-e", `
            import assert from "node:assert/strict";
            import { readFile } from "node:fs/promises";
            import { runStoveFork } from "./script/stove-fork-lifecycle.mjs";
            try {
                await runStoveFork({ configFile: process.argv[1], env: { MOCK_UPSTREAM: process.argv[2] }, build: false,
                    fixtureFactory: async () => { process.emit("SIGINT"); return {}; } });
                assert.fail("interrupted run passed");
            } catch (error) {
                assert.match(error.message, /interrupted/);
                const report = JSON.parse(await readFile(error.evidenceFile, "utf8"));
                assert.equal(report.status, "not-verified");
                assert.equal(report.cleanedUpOwnedNode, true);
            }
        `, configFile, source.rpcUrl], { stdio: "pipe" });
        const probe = net.createServer(); await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(port, "127.0.0.1", resolve); });
        await new Promise(resolve => probe.close(resolve));
    } finally { await source?.provider.destroy(); await stopNode(source?.child); await rm(directory, { recursive: true, force: true }); }
});
