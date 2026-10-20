#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, id, keccak256, parseEther, toQuantity } from "ethers";
import { parse as parseYaml } from "yaml";
import { createRpcProvider } from "../tools/rpc-provider.mjs";
import { StoveQuoteError } from "../tools/stove-quotes.mjs";
import {
    MAX_UINT256, TESTNET_DEFAULT_ASSET, TESTNET_ROUTER, StoveForkError, address, assertFork, check,
    isLocalUrl, normalizeForkConfig, quoteIdentity, raw, renderSetupData, startNode, stopNode, validateFixture
} from "../tools/stove-fork.mjs";

const ERC20_ABI = [
    "function balanceOf(address) view returns(uint256)", "function totalSupply() view returns(uint256)",
    "function decimals() view returns(uint8)", "function allowance(address,address) view returns(uint256)",
    "function approve(address,uint256) returns(bool)", "function transfer(address,uint256) returns(bool)",
    "function faucet(uint256)"
];
const REPLAY_ERROR = id("QuoteAlreadyUsed()").slice(0, 10);
const OUTPUT_ERROR = id("InsufficientOutput(uint256,uint256)").slice(0, 10);
const ASSET_ERROR = id("UnsupportedAsset()").slice(0, 10);

export function parseArgs(args) {
    const result = { configFile: "deploy/stove-fork.yaml" };
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--all") { result.all = true; continue; }
        check(["--config", "--fixture", "--ticker"].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith("--"),
            "Use --config FILE, --fixture FILE, --ticker TICKER or --all");
        result[{ "--config": "configFile", "--fixture": "fixtureFile", "--ticker": "ticker" }[args[i]]] = args[++i];
    }
    check(!(result.all && (result.fixtureFile || result.ticker)) && !(result.fixtureFile && result.ticker),
        "--all, --ticker and --fixture cannot be combined");
    if (result.ticker !== undefined) check(/^[a-zA-Z0-9._-]{1,32}$/.test(result.ticker), "Invalid ticker");
    return result;
}
async function readConfig(configFile, env) {
    let config;
    try { config = parseYaml(await readFile(configFile, "utf8")); } catch { throw new StoveForkError("Cannot read Stove fork YAML"); }
    return normalizeForkConfig(config, env);
}
async function readJson(file, message) {
    try { return JSON.parse(await readFile(file, "utf8")); } catch { throw new StoveForkError(message); }
}
export async function receiptFor(provider, transaction, expected = 1, expectedSelector) {
    const tx = await transaction;
    for (let i = 0; i < 300; i++) {
        const receipt = await provider.getTransactionReceipt(tx.hash);
        if (receipt) {
            check(receipt.status === expected, `Local transaction status must be ${expected}`);
            let revertSelector;
            if (receipt.status === 0 && expectedSelector !== undefined) {
                let trace;
                try { trace = await provider.send("debug_traceTransaction", [tx.hash, { tracer: "callTracer" }]); }
                catch { throw new StoveForkError("Cannot verify mined transaction revert selector"); }
                revertSelector = typeof trace?.output === "string" ? trace.output.slice(0, 10).toLowerCase() : "";
                check(/^0x[0-9a-f]{8}$/.test(revertSelector) && revertSelector === expectedSelector,
                    `Mined transaction did not reach expected contract error ${expectedSelector}`);
            }
            return { transactionHash: tx.hash, blockNumber: receipt.blockNumber, status: receipt.status, logs: receipt.logs,
                ...(revertSelector ? { revertSelector } : {}) };
        }
        await delay(100);
    }
    throw new StoveForkError("Local transaction receipt timeout");
}
function shortReceipt({ transactionHash, blockNumber, status, revertSelector }) {
    return { transactionHash, blockNumber, status, ...(revertSelector ? { revertSelector } : {}) };
}
async function impersonate(provider, account, nativeBalance) {
    await provider.send("anvil_impersonateAccount", [account]);
    await provider.send("anvil_setBalance", [account, toQuantity(parseEther(nativeBalance))]);
    return provider.getSigner(account);
}
async function snapshot(input, output, caller, gatewayAddress, router, quoteId) {
    const routerAddress = await router.getAddress();
    return Promise.all([
        input.balanceOf(caller), output.balanceOf(caller), input.balanceOf(gatewayAddress), output.balanceOf(gatewayAddress),
        input.balanceOf(routerAddress), output.balanceOf(routerAddress), input.totalSupply(), output.totalSupply(),
        input.allowance(caller, gatewayAddress), input.allowance(gatewayAddress, routerAddress), router.isQuoteUsed(quoteId)
    ]).then(values => values.map(value => typeof value === "bigint" ? value.toString() : value));
}
async function expectRevert(call, selector, label) {
    const error = await call.then(() => null, value => value);
    check(typeof error?.data === "string" && error.data.startsWith(selector), `${label} did not reach its expected contract error`);
}
function traceSummary(frame) {
    return { type: frame.type, from: frame.from, to: frame.to,
        selector: typeof frame.input === "string" ? frame.input.slice(0, 10) : undefined,
        returnSelector: typeof frame.output === "string" ? frame.output.slice(0, 10) : undefined,
        returnWord: frame.type === "STATICCALL" && /^0x[0-9a-fA-F]{64}$/.test(frame.output ?? "") ? frame.output : undefined,
        reverted: Boolean(frame.error), calls: (frame.calls ?? []).map(traceSummary) };
}
async function executeTrade({ provider, config, gateway, router, routerAbi, trade, sourceBlock, instanceId, report, save }) {
    const step = async name => { report.substage = name; await save(); };
    await step("fork-identity");
    await assertFork(provider, sourceBlock, instanceId);
    const q = trade.quote;
    report.currentQuote = { quoteId: q.quoteId, stockToken: q.stockToken, ticker: q.ticker, assetToken: q.assetToken };
    await step("stock-code");
    check(raw(q.expiresAt, "expiresAt") > BigInt(sourceBlock.timestamp), "Quote expired at the pinned fork block; request a fresh fixture");
    check(await provider.getCode(q.stockToken) !== "0x", "Quote stock token has no deployed code");
    await step("independent-quote-digest");
    const identity = quoteIdentity(routerAbi, config, q, trade.signature, trade.expectedQuoteSigner);
    await step("router-domain");
    check(await router.DOMAIN_SEPARATOR() === identity.domainSeparator, "Router domain separator mismatch");
    await step("router-quote-digest");
    check(await router.getQuoteDigest(q) === identity.digest, "Router quote digest mismatch");
    await step("router-quote-used");
    check(!await router.isQuoteUsed(q.quoteId), "Quote already used at pinned fork block");
    const caller = address(trade.caller, "caller");
    const signer = await impersonate(provider, caller, config.funding.nativeBalance);
    const gatewayAddress = await gateway.getAddress();
    const input = new Contract(q.isBuy ? q.assetToken : q.stockToken, ERC20_ABI, signer);
    const output = new Contract(q.isBuy ? q.stockToken : q.assetToken, ERC20_ABI, provider);
    const budget = raw(trade.maxAmountIn, "maxAmountIn", true);
    const minimum = raw(trade.minAmountOut, "minAmountOut", true);
    const funding = [];
    await step("input-funding");
    const required = q.isBuy ? budget * 2n + 1n : budget;
    if (await input.balanceOf(caller) < required && q.isBuy) {
        const amount = required - await input.balanceOf(caller);
        const holder = config.funding.assetHolder;
        if (holder) {
            const holderSigner = await impersonate(provider, holder, config.funding.nativeBalance);
            funding.push(shortReceipt(await receiptFor(provider, input.connect(holderSigner).transfer(caller, amount, { gasLimit: 3_000_000 }))));
            await provider.send("anvil_stopImpersonatingAccount", [holder]);
        } else {
            funding.push(shortReceipt(await receiptFor(provider, input.faucet(amount, { gasLimit: 3_000_000 }))));
        }
    }
    // Seed a real historical balance when inventory permits. Stocks acquired by the buy remain available to the sell.
    if (await input.balanceOf(caller) > budget) {
        await step("historical-input-donation");
        await receiptFor(provider, input.transfer(gatewayAddress, 1n, { gasLimit: 3_000_000 }));
    }
    check(await input.balanceOf(caller) >= budget, "Caller lacks full input budget; adjust buy amount or fixture setup");
    await step("gateway-input-approval");
    await receiptFor(provider, input.approve(gatewayAddress, budget, { gasLimit: 3_000_000 }));
    const connected = gateway.connect(signer);
    await step("gateway-trade-simulation");
    let simulation;
    try { simulation = await connected.trade.staticCall(q, trade.signature, budget, minimum); }
    catch (error) {
        try {
            const trace = await provider.send("debug_traceCall", [{ from: caller, to: gatewayAddress,
                data: gateway.interface.encodeFunctionData("trade", [q, trade.signature, budget, minimum]) }, "latest", { tracer: "callTracer" }]);
            report.failedCallTrace = traceSummary(trace);
        } catch { report.failedCallTraceUnavailable = true; }
        throw error;
    }
    const [spent, received] = simulation;
    check(spent > 0n && spent <= budget && received >= minimum && received < MAX_UINT256, "Invalid simulated trade limits");
    const before = await snapshot(input, output, caller, gatewayAddress, router, q.quoteId);
    await step("minimum-output-rollback");
    await expectRevert(connected.trade.staticCall(q, trade.signature, budget, received + 1n), OUTPUT_ERROR, "Minimum-output rollback");
    const rollback = await receiptFor(provider, signer.sendTransaction({ to: gatewayAddress,
        data: gateway.interface.encodeFunctionData("trade", [q, trade.signature, budget, received + 1n]), gasLimit: 3_000_000 }), 0, OUTPUT_ERROR);
    assert.deepEqual(await snapshot(input, output, caller, gatewayAddress, router, q.quoteId), before,
        "Minimum-output failure changed balances, supply, allowances or quote state");
    await step("gateway-trade-receipt");
    const receipt = await receiptFor(provider, connected.trade(q, trade.signature, budget, minimum, { gasLimit: 3_000_000 }));
    const after = await snapshot(input, output, caller, gatewayAddress, router, q.quoteId);
    assert.equal(BigInt(before[0]) - BigInt(after[0]), spent);
    assert.equal(BigInt(after[1]) - BigInt(before[1]), received);
    assert.equal(after[2], before[2], "Historical input changed");
    assert.equal(after[3], before[3], "Historical output changed");
    assert.equal(after[9], "0", "Router allowance remains"); assert.equal(after[10], true);
    const event = receipt.logs.filter(log => log.address.toLowerCase() === gatewayAddress.toLowerCase())
        .map(log => { try { return gateway.interface.parseLog(log); } catch { return null; } })
        .find(log => log?.name === "TradeExecuted");
    check(event && event.args.quoteId === q.quoteId && event.args.caller === caller
        && event.args.stockToken === address(q.stockToken, "stockToken") && event.args.isBuy === q.isBuy
        && event.args.inputToken === await input.getAddress() && event.args.outputToken === await output.getAddress()
        && event.args.amountInSpent === spent && event.args.amountOutReceived === received
        && event.args.amountRefunded === budget - spent, "Gateway event accounting mismatch");
    let replaySigner = signer;
    let replayTo = gatewayAddress;
    let replayData = gateway.interface.encodeFunctionData("trade", [q, trade.signature, budget, minimum]);
    let replayEntryPoint = "gateway";
    await step("replay-rollback");
    if (await input.balanceOf(caller) >= budget) {
        await receiptFor(provider, input.approve(gatewayAddress, budget, { gasLimit: 3_000_000 }));
        await expectRevert(connected.trade.staticCall(q, trade.signature, budget, minimum), REPLAY_ERROR, "Gateway replay");
    } else {
        // A one-share sell leaves no input for Gateway funding. Reach the real Router replay check directly.
        replaySigner = await impersonate(provider, gatewayAddress, config.funding.nativeBalance);
        replayTo = config.router;
        replayData = router.interface.encodeFunctionData("execute", [q, trade.signature, caller]);
        replayEntryPoint = "router";
        await expectRevert(router.connect(replaySigner).execute.staticCall(q, trade.signature, caller), REPLAY_ERROR, "Router replay");
    }
    const beforeReplay = await snapshot(input, output, caller, gatewayAddress, router, q.quoteId);
    const replay = await receiptFor(provider, replaySigner.sendTransaction({ to: replayTo, data: replayData, gasLimit: 3_000_000 }), 0, REPLAY_ERROR);
    assert.deepEqual(await snapshot(input, output, caller, gatewayAddress, router, q.quoteId), beforeReplay, "Replay failure changed token or quote state");
    await provider.send("anvil_stopImpersonatingAccount", [caller]);
    if (replayEntryPoint === "router") await provider.send("anvil_stopImpersonatingAccount", [gatewayAddress]);
    return { direction: q.isBuy ? "mint" : "redeem", caller, quoteId: q.quoteId, ...identity,
        ticker: q.ticker, exchange: q.exchange, stockToken: q.stockToken, assetToken: q.assetToken,
        maxAmountIn: budget.toString(), minAmountOut: minimum.toString(),
        expectedSignerProvided: trade.expectedQuoteSigner !== undefined,
        inputDecimals: Number(await input.decimals()), outputDecimals: Number(await output.decimals()),
        amountInSpent: spent.toString(), amountOutReceived: received.toString(), refund: (budget - spent).toString(),
        historicalInputBefore: before[2], historicalInputAfter: after[2], historicalOutputBefore: before[3], historicalOutputAfter: after[3],
        stockTotalSupplyBefore: q.isBuy ? before[7] : before[6], stockTotalSupplyAfter: q.isBuy ? after[7] : after[6],
        routerAllowanceAfter: after[9], fundingTransactions: funding, ...shortReceipt(receipt),
        minimumOutputRollback: shortReceipt(rollback), replayRollback: { ...shortReceipt(replay), entryPoint: replayEntryPoint, selector: replay.revertSelector } };
}

export async function runStoveFork({ configFile = "deploy/stove-fork.yaml", fixtureFile, ticker, env = process.env, fixtureFactory, build = true } = {}) {
    let config = await readConfig(configFile, env);
    if (ticker !== undefined) {
        check(!fixtureFile && typeof ticker === "string" && /^[a-zA-Z0-9._-]{1,32}$/.test(ticker), "Use a valid --ticker without --fixture");
        config = { ...config, quoteApi: { ...config.quoteApi, ticker } };
    }
    const runDirectory = path.resolve(config.outputDirectory, `${Date.now()}-${randomUUID()}`);
    await mkdir(runDirectory, { recursive: true, mode: 0o700 });
    const evidenceFile = path.join(runDirectory, "evidence.json");
    const report = { schemaVersion: 1, status: "running", realStoveVerified: false, productionReleaseVerified: false,
        stage: "build", startedAt: new Date().toISOString(), chainId: 97, checks: [], trades: [] };
    const save = () => writeFile(evidenceFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    let local;
    const onSignal = () => { report.interrupted = true; local?.child.kill("SIGTERM"); };
    const ensureActive = () => check(!report.interrupted, "Stove fork interrupted");
    process.once("SIGINT", onSignal); process.once("SIGTERM", onSignal);
    try {
        await save();
        if (build) {
            let result;
            try { result = execFileSync("forge", ["build", "--skip", "test"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20_000_000 }); }
            catch { throw new StoveForkError("Gateway production build failed"); }
            await writeFile(path.join(runDirectory, "build.log"), result, { mode: 0o600 });
        }
        const artifact = await readJson("out/CookStoveGateway.sol/CookStoveGateway.json", "Gateway artifact missing; run make build");
        const routerAbi = await readJson("abi/IStoveRouter.json", "Router ABI missing; run make abi");
        report.creationBytecodeHash = keccak256(artifact.bytecode.object);
        report.compiler = { version: artifact.metadata.compiler.version, settings: artifact.metadata.settings };
        ensureActive();
        report.stage = "upstream"; await save();
        const upstream = isLocalUrl(config.upstreamUrl)
            ? new JsonRpcProvider(config.upstreamUrl, undefined, { cacheTimeout: -1, batchMaxCount: 1 })
            : createRpcProvider({ rpcUrl: config.upstreamUrl, rpcUrlEnv: config.rpcUrlEnv, rpcTimeoutMs: config.rpcTimeoutMs }, { cacheTimeout: -1 });
        let sourceBlock;
        try {
            check((await upstream.getNetwork()).chainId === 97n, "Upstream RPC must be BSC Testnet chain 97; chain overrides are forbidden");
            sourceBlock = await upstream.getBlock(config.fork.blockNumber ?? "latest");
            check(sourceBlock, "Fork source block unavailable");
        } finally { await upstream.destroy(); }
        ensureActive();
        report.sourceBlock = { number: sourceBlock.number, hash: sourceBlock.hash, timestamp: sourceBlock.timestamp };
        report.stage = "fork-start"; await save();
        local = await startNode({ forkUrl: config.upstreamUrl, blockNumber: sourceBlock.number,
            port: config.fork.port, rpcTimeoutMs: config.rpcTimeoutMs });
        ensureActive();
        const { provider } = local;
        const instanceId = await assertFork(provider, sourceBlock);
        await provider.send("anvil_setBlockTimestampInterval", [0]); await provider.send("evm_mine", []);
        check((await provider.getBlock("latest")).timestamp === sourceBlock.timestamp, "Fork timestamp freeze failed");
        report.forkInstance = instanceId; report.stage = "preflight"; await save();
        const [routerCode, assetCode] = await Promise.all([config.router, config.initialAssetToken].map(token => provider.getCode(token)));
        check(routerCode !== "0x" && assetCode !== "0x", "Router or stable asset has no deployed code on source block");
        const router = new Contract(config.router, routerAbi, provider);
        report.router = config.router; report.routerCodeHash = keccak256(routerCode);
        report.initialAssetToken = { address: config.initialAssetToken, codeHash: keccak256(assetCode),
            decimals: Number(await new Contract(config.initialAssetToken, ERC20_ABI, provider).decimals()) };
        report.routerDomainSeparator = await router.DOMAIN_SEPARATOR();
        const deployer = Wallet.createRandom().connect(provider);
        await provider.send("anvil_setBalance", [deployer.address, toQuantity(parseEther(config.funding.nativeBalance))]);
        const gateway = await new ContractFactory(artifact.abi, artifact.bytecode.object, deployer)
            .deploy(config.router, config.initialAssetToken, deployer.address, { gasLimit: 5_000_000 });
        const deployment = await receiptFor(provider, gateway.deploymentTransaction());
        report.gateway = await gateway.getAddress(); report.deployment = shortReceipt(deployment);
        check(await gateway.stoveRouter() === config.router && await gateway.isSupportedAsset(config.initialAssetToken)
            && await gateway.owner() === deployer.address && await gateway.paused() === false, "Deployed Gateway bindings mismatch");
        report.gatewayCodeHash = keccak256(await provider.getCode(report.gateway));
        ensureActive();
        report.checks.push("pinned-source-chain-block-hash", "frozen-timestamp", "router-asset-code", "router-domain-read", "gateway-deployment-bindings");
        report.stage = "quotes"; await save();
        let fixture;
        if (fixtureFile) fixture = await readJson(fixtureFile, "Cannot read Stove fixture JSON");
        else {
            try {
                const createFixture = fixtureFactory ?? (await import("../tools/stove-quotes.mjs")).createStoveForkFixture;
                fixture = await createFixture({ config, caller: Wallet.createRandom().address, env });
            } catch (error) {
                report.status = "preflight-only";
                report.remaining = ["Fresh real Stove buy/sell signed quotes for the default settlement asset and two mined lifecycle trades"];
                throw new StoveForkError(error instanceof StoveForkError || error instanceof StoveQuoteError
                    ? error.message : "Preflight completed; quote API unavailable. Check the configured API or provide --fixture FILE");
            }
        }
        ensureActive();
        validateFixture(fixture, config);
        report.quoteSource = fixtureFile ? "fixture-file" : "configured-stove-api";
        report.authenticatedQuotes = !fixtureFile && fixture.authenticatedQuotes === true;
        report.localSetupApplied = (fixture.setupTransactions?.length ?? 0) > 0;
        report.stage = "setup"; report.setupTransactions = []; await save();
        for (const tx of fixture.setupTransactions ?? []) {
            ensureActive();
            await assertFork(provider, sourceBlock, instanceId);
            const account = address(tx.from, "setup.from");
            const signer = await impersonate(provider, account, config.funding.nativeBalance);
            const setupData = renderSetupData(tx.data, report.gateway);
            report.setupTransactions.push({ from: account, to: address(tx.to, "setup.to"), calldataHash: keccak256(setupData),
                ...shortReceipt(await receiptFor(provider, signer.sendTransaction({
                to: address(tx.to, "setup.to"), data: setupData,
                value: tx.value === undefined ? 0n : raw(tx.value, "setup.value"), gasLimit: 3_000_000
            }))) });
            await provider.send("anvil_stopImpersonatingAccount", [account]);
        }
        const pair = [...fixture.trades].sort((a, b) => Number(b.quote.isBuy) - Number(a.quote.isBuy));
        let bought;
        for (const trade of pair) {
            ensureActive();
            if (!trade.quote.isBuy) check(BigInt(bought.amountOutReceived) >= BigInt(trade.maxAmountIn),
                "Current buy did not produce enough stock for its sell; historical inventory cannot fund this test");
            report.stage = trade.quote.isBuy ? "mint" : "redeem"; await save();
            const executed = await executeTrade({ provider, config, gateway, router, routerAbi, trade, sourceBlock, instanceId, report, save });
            report.trades.push(executed);
            if (trade.quote.isBuy) bought = executed;
            await save();
        }
        report.stage = "asset-removal"; await save();
        const removed = await receiptFor(provider, gateway.setAssetSupported(config.initialAssetToken, false, { gasLimit: 500_000 }));
        check(!await gateway.isSupportedAsset(config.initialAssetToken), "Removed asset remains supported");
        report.assetSupport = { removed: shortReceipt(removed), blockedTrades: [] };
        for (const trade of pair) {
            ensureActive();
            const signer = await impersonate(provider, address(trade.caller, "caller"), config.funding.nativeBalance);
            const connected = gateway.connect(signer);
            const args = [trade.quote, trade.signature, trade.maxAmountIn, trade.minAmountOut];
            await expectRevert(connected.trade.staticCall(...args), ASSET_ERROR, "Removed-asset trade");
            const input = new Contract(trade.quote.isBuy ? trade.quote.assetToken : trade.quote.stockToken, ERC20_ABI, provider);
            const output = new Contract(trade.quote.isBuy ? trade.quote.stockToken : trade.quote.assetToken, ERC20_ABI, provider);
            const before = await snapshot(input, output, trade.caller, report.gateway, router, trade.quote.quoteId);
            const blocked = await receiptFor(provider, connected.trade(...args, { gasLimit: 3_000_000 }), 0, ASSET_ERROR);
            assert.deepEqual(await snapshot(input, output, trade.caller, report.gateway, router, trade.quote.quoteId), before,
                "Removed-asset failure changed token or quote state");
            report.assetSupport.blockedTrades.push({ direction: trade.quote.isBuy ? "mint" : "redeem", selector: blocked.revertSelector, ...shortReceipt(blocked) });
            await provider.send("anvil_stopImpersonatingAccount", [trade.caller]);
        }
        report.assetSupport.restored = shortReceipt(await receiptFor(provider,
            gateway.setAssetSupported(config.initialAssetToken, true, { gasLimit: 500_000 })));
        check(await gateway.isSupportedAsset(config.initialAssetToken), "Asset support was not restored");
        check((await provider.getBlock("latest")).timestamp === sourceBlock.timestamp, "Fork timestamp advanced during quote tests");
        await assertFork(provider, sourceBlock, instanceId);
        ensureActive();
        report.checks.push("independent-quote-digest", "mint-redeem-receipts", "actual-balance-deltas", "refund-event-accounting",
            "historical-balances", "zero-router-allowance", "min-output-mined-rollback", "replay-mined-rollback", "removed-asset-buy-sell-mined-rollback", "asset-support-restored");
        report.configuredRouterForkVerified = true;
        // Arbitrary fixture setup can change upstream permissions or proxy implementations.
        report.realStoveVerified = config.router === TESTNET_ROUTER && config.initialAssetToken === TESTNET_DEFAULT_ASSET
            && !config.upstreamUrl.startsWith("http:") && report.setupTransactions.length === 0;
        report.status = report.realStoveVerified ? "stove-testnet-fork-passed" : "configured-router-fork-passed";
        report.stage = "complete";
        delete report.substage; delete report.currentQuote;
        return { report, evidenceFile };
    } catch (error) {
        if (report.status !== "preflight-only") report.status = "not-verified";
        report.error = error instanceof StoveForkError ? error.message : "Fork verification failed at the recorded stage; raw errors suppressed to protect credentials";
        if (/^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code ?? "")) report.errorCode = error.code;
        if (/^0x[0-9a-fA-F]{8}/.test(error?.data ?? "")) report.revertSelector = error.data.slice(0, 10);
        const failure = new StoveForkError(report.error); failure.evidenceFile = evidenceFile; throw failure;
    } finally {
        await local?.provider.destroy(); await stopNode(local?.child);
        report.cleanedUpOwnedNode = true; report.finishedAt = new Date().toISOString(); await save();
        process.removeListener("SIGINT", onSignal); process.removeListener("SIGTERM", onSignal);
        console.log(JSON.stringify({ status: report.status, stage: report.stage, ticker: report.trades[0]?.ticker ?? config.quoteApi?.ticker,
            realStoveVerified: report.realStoveVerified, evidenceFile }));
    }
}
export async function runStoveForkCommand(options = {}, run = runStoveFork) {
    if (!options.all) return run(options);
    check(!options.fixtureFile && options.ticker === undefined, "--all cannot be combined with --fixture or --ticker");
    const config = await readConfig(options.configFile ?? "deploy/stove-fork.yaml", options.env ?? process.env);
    const tickers = config.quoteApi?.testTickers;
    check(Array.isArray(tickers) && tickers.length > 0 && tickers.every(ticker => typeof ticker === "string" && /^[a-zA-Z0-9._-]{1,32}$/.test(ticker))
        && new Set(tickers).size === tickers.length, "quoteApi.testTickers must contain distinct valid tickers for --all");
    const directory = path.resolve(config.outputDirectory, `${Date.now()}-${randomUUID()}`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const summaryFile = path.join(directory, "suite.json");
    const summary = { schemaVersion: 1, status: "running", allPassed: false, realStoveVerified: false,
        productionReleaseVerified: false, startedAt: new Date().toISOString(), tickers, cases: [] };
    const save = () => writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
    let interrupted = false;
    const onSignal = () => { interrupted = true; };
    process.once("SIGINT", onSignal); process.once("SIGTERM", onSignal);
    try {
        await save();
        for (const [index, ticker] of tickers.entries()) {
            if (interrupted) break;
            let evidenceFile;
            try {
                const result = await run({ ...options, ticker, build: index === 0 && options.build !== false });
                const { report } = result; evidenceFile = result.evidenceFile;
                check(report.configuredRouterForkVerified === true, "Ticker case did not complete its fork lifecycle");
                check(/^0x[0-9a-fA-F]{64}$/.test(report.creationBytecodeHash ?? ""), "Ticker case did not record its Gateway artifact hash");
                if (summary.creationBytecodeHash !== undefined) check(report.creationBytecodeHash === summary.creationBytecodeHash, "Gateway artifact changed between ticker cases");
                summary.creationBytecodeHash = report.creationBytecodeHash;
                summary.cases.push({ ticker, status: report.status, passed: true, realStoveVerified: report.realStoveVerified, evidenceFile });
            } catch (error) {
                summary.cases.push({ ticker, status: "not-verified", passed: false, evidenceFile: error.evidenceFile ?? evidenceFile,
                    error: error instanceof StoveForkError ? error.message : "Ticker fork verification failed; inspect its evidence" });
            }
            await save();
        }
        summary.allPassed = !interrupted && summary.cases.length === tickers.length && summary.cases.every(result => result.passed);
        summary.realStoveVerified = summary.allPassed && summary.cases.every(result => result.realStoveVerified);
        summary.status = summary.allPassed ? (summary.realStoveVerified ? "stove-testnet-fork-suite-passed" : "configured-router-fork-suite-passed")
            : "stove-fork-suite-failed";
        if (interrupted) summary.interrupted = true;
    } finally {
        summary.finishedAt = new Date().toISOString(); await save();
        process.removeListener("SIGINT", onSignal); process.removeListener("SIGTERM", onSignal);
        console.log(JSON.stringify({ ...summary, summaryFile }));
    }
    if (!summary.allPassed) {
        const error = new StoveForkError("Stove fork suite failed; inspect the per-ticker evidence and suite.json");
        error.evidenceFile = summaryFile; throw error;
    }
    return { summary, summaryFile };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    Promise.resolve().then(() => runStoveForkCommand(parseArgs(process.argv.slice(2)))).catch(error => {
        console.error(error instanceof StoveForkError ? error.message : "Stove fork failed; raw errors suppressed to protect credentials");
        process.exitCode = 1;
    });
}
