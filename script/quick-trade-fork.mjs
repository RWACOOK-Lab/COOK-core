import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Contract, Interface, Wallet, formatUnits, getAddress, id, parseEther, toQuantity } from "ethers";
import { createRpcProvider } from "../tools/rpc-provider.mjs";
import { assertFork, startNode, stopNode, StoveForkError } from "../tools/stove-fork.mjs";
import { requestStoveForkQuote, StoveQuoteError } from "../tools/stove-quotes.mjs";
import { quickTradeDeployment, quickTradeManifest } from "./deploy-quick-trade.mjs";
import { receiptFor } from "./stove-fork-lifecycle.mjs";

const { values } = parseArgs({ options: {
    deployment: { type: "string" }, port: { type: "string", default: "8579" },
    ticker: { type: "string", default: "TSLAs" }, exchange: { type: "string", default: "0" },
    budget: { type: "string" }, "rpc-env": { type: "string", default: "BSC_TESTNET_RPC_URL" },
    "buy-only": { type: "boolean" }, "source-block": { type: "string" },
    "key-env": { type: "string", default: "STOVE_API_KEY" },
    "secret-env": { type: "string", default: "STOVE_API_SECRET" },
    "asset-holder": { type: "string" },
    "policy-bin": { type: "string" },
    "backend-root": { type: "string" },
    "api-test-bin": { type: "string" }
} });

const abi = async (name) => JSON.parse(await readFile(`abi/${name}.json`, "utf8"));
const minPrice = 4295128740n;
const maxPrice = 1461446703485210103287273052203988822378723970341n;
let stage = "initialization";
let local;
try {
    const report = JSON.parse(await readFile(values.deployment, "utf8"));
    assert.equal(report.chainId, 97);
    const rpcUrl = process.env[values["rpc-env"]];
    const upstream = createRpcProvider({ rpcUrl, rpcUrlEnv: values["rpc-env"], rpcTimeoutMs: 12_000 }, { cacheTimeout: -1 });
    let source;
    try {
        assert.equal((await upstream.getNetwork()).chainId, 97n);
        const block = values["source-block"] === undefined ? "latest" : Number(values["source-block"]);
        assert(block === "latest" || Number.isSafeInteger(block) && block > 0);
        source = await upstream.getBlock(block);
    } finally { await upstream.destroy(); }
    stage = "fork-start";
    local = await startNode({ port: Number(values.port), forkUrl: rpcUrl, blockNumber: source.number });
    const { provider } = local;
    const instance = await assertFork(provider, source);
    const guard = () => assertFork(provider, source, instance);
    const mine = async (send) => {
        await guard();
        return receiptFor(provider, send());
    };
    const wallet = Wallet.createRandom().connect(provider);
    await guard();
    await provider.send("anvil_setBalance", [wallet.address, toQuantity(parseEther("10"))]);
    stage = "quick-deployment";
    const plan = await quickTradeDeployment(provider, report, wallet.address, [0, 3]);
    const deployment = await mine(() => wallet.sendTransaction({ ...plan.transaction, gasLimit: 5_000_000 }));
    const manifest = await quickTradeManifest(provider, plan, deployment.transactionHash);
    const router = new Contract(manifest.address, await abi("CookQuickTradeRouter"), wallet);
    let policyVerified = false;
    if (values["policy-bin"]) {
        stage = "policy-tools";
        const backend = resolve(values["backend-root"]);
        const work = await mkdtemp(resolve(tmpdir(), "cook-quick-policy-"));
        try {
            await writeFile(resolve(work, "deployment.json"), JSON.stringify(report));
            await writeFile(resolve(work, "quick-trade.json"), JSON.stringify(manifest));
            const config = resolve(work, "config.yaml");
            await writeFile(config, [
                "chains:", "  - id: 97", "    rpcEnv: COOK_QUICK_POLICY_LOCAL_RPC",
                `    abiPath: ${JSON.stringify(resolve(backend, "integrations/cook/97/abi"))}`,
                `    deploymentFile: ${JSON.stringify(resolve(work, "deployment.json"))}`,
                `    stove: {settlementAsset: "${manifest.usdt}"}`,
                '    multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11"',
                `    quickTrade: {enabled: false, manifestFile: ${JSON.stringify(resolve(work, "quick-trade.json"))}, allowedMarkets: [us, kr]}`
            ].join("\n"));
            const settings = { cwd: work, encoding: "utf8",
                env: { ...process.env, COOK_CONFIG: config, COOK_QUICK_POLICY_LOCAL_RPC: local.rpcUrl } };
            const policy = (action, chain = "97") => {
                try {
                    return JSON.parse(execFileSync(values["policy-bin"], [action, chain], settings));
                } catch (error) {
                    // The subprocess uses only the owned local RPC and redacts its logs.
                    if (error.stdout && action === "quick-policy-check") {
                        try {
                            const report = JSON.parse(error.stdout.trim().split("\n").at(-1));
                            if (typeof report.error === "string" && report.error !== "quick trade policy differs from configuration") {
                                console.error(`Policy check: ${report.error}`);
                            }
                        } catch { /* Preserve the subprocess exit status. */ }
                    }
                    throw error;
                }
            };
            assert.equal(policy("quick-policy-check").matches, true, "initial policy");
            for (const wrong of [[0], [0, 1, 3], []]) {
                await mine(() => router.setAllowedExchanges(wrong, { gasLimit: 500_000 }));
                const update = policy("quick-policy-plan");
                assert.equal(update.matches, false, "detect changed policy");
                assert.deepEqual(update.onchain, wrong, "report actual policy");
                assert.deepEqual(update.expected, [0, 3], "report expected policy");
                assert.equal(getAddress(update.transaction.from), wallet.address, "owner sender");
                assert.equal(getAddress(update.transaction.to), getAddress(router.target), "policy target");
                assert.throws(() => policy("quick-policy-check"), (error) => error.status === 1);
                await mine(() => wallet.sendTransaction({ to: update.transaction.to, data: update.transaction.data, gasLimit: 500_000 }));
                assert.equal(policy("quick-policy-check").matches, true, "restored policy");
            }
            assert.throws(() => policy("quick-policy-plan", "56"), (error) => error.status === 1);
            policyVerified = true;
        } finally { await rm(work, { recursive: true, force: true }); }
    }
    const { core: coreAddress, gateway, usdt, stoveRouter } = plan.bindings;
    const asset = new Contract(usdt, [
        "function faucet(uint256)", "function balanceOf(address) view returns(uint256)",
        "function approve(address,uint256) returns(bool)", "function allowance(address,address) view returns(uint256)",
        "function transfer(address,uint256) returns(bool)"
    ], wallet);
    const amount = parseEther(values.budget ?? (values["api-test-bin"] ? "200" : "100"));
    stage = "funding";
    if (values["asset-holder"]) {
        const holder = values["asset-holder"];
        await guard();
        await provider.send("anvil_impersonateAccount", [holder]);
        await provider.send("anvil_setBalance", [holder, toQuantity(parseEther("10"))]);
        const signer = await provider.getSigner(holder);
        await mine(() => asset.connect(signer).transfer(wallet.address, amount, { gasLimit: 600_000 }));
        await provider.send("anvil_stopImpersonatingAccount", [holder]);
    } else {
        await mine(() => asset.faucet(amount, { gasLimit: 600_000 }));
    }
    const config = { router: stoveRouter, initialAssetToken: usdt, quoteApi: {
        baseUrl: "https://api-qa.proto.stove.finance", apiKeyEnv: values["key-env"], apiSecretEnv: values["secret-env"],
        ticker: values.ticker, exchange: Number(values.exchange), slippageBps: 0, timeoutMs: 12_000
    }};
    const quote = (isBuy, raw) => requestStoveForkQuote({
        config, caller: wallet.address, isBuy, amount: formatUnits(raw, 18),
        env: { ...process.env, STOVE_API_BASE_URL: config.quoteApi.baseUrl }
    });
    stage = "market";
    const stockQuote = await quote(true, amount);
    const stock = stockQuote.quote.stockToken;
    const factory = new Contract(report.contracts.cookFactory.address, await abi("ICookFactory"), wallet);
    const core = new Contract(coreAddress, await abi("ICookCore"), wallet);
    const creation = await mine(async () => factory.createMarket({
        pairedAsset: stock, name: "Quick Trade Fork", symbol: "QFORK", initialSupply: parseEther("21000000"),
        initialFdv: parseEther("100"), tradeFeeBps: 200, holderWeight: 30, buybackWeight: 20,
        devWeight: 10, devRecipient: wallet.address, minimumInitialSqrtPriceX96: minPrice,
        maximumInitialSqrtPriceX96: maxPrice, maximumTail: 10n ** 12n
    }, { value: await factory.nativeIssuanceFee(), gasLimit: 10_000_000 }));
    const findEvent = (receipt, contract, name) => {
        const events = receipt.logs.filter(log => log.address.toLowerCase() === contract.target.toLowerCase())
            .map(log => { try { return contract.interface.parseLog(log); } catch { return null; } })
            .filter(event => event?.name === name);
        assert.equal(events.length, 1);
        return events[0].args;
    };
    const meme = findEvent(creation, factory, "MarketCreated").token;
    const memeToken = new Contract(meme, await abi("ICookToken"), wallet);
    const market = await core.market(meme);
    if (values["api-test-bin"]) {
        stage = "api-e2e";
        await guard();
        const backend = resolve(values["backend-root"]);
        const start = await provider.getBlock("latest");
        const settings = {
            ...process.env,
            COOK_QUICK_FORK_RPC: local.rpcUrl, COOK_QUICK_FORK_INSTANCE: instance,
            COOK_QUICK_FORK_SOURCE_BLOCK: String(source.number), COOK_QUICK_FORK_SOURCE_HASH: source.hash,
            COOK_QUICK_FORK_MANIFEST: JSON.stringify(manifest), COOK_QUICK_FORK_MEME: meme,
            COOK_QUICK_FORK_STOCK: stock, COOK_QUICK_FORK_TICKER: values.ticker,
            COOK_QUICK_FORK_EXCHANGE: values.exchange, COOK_QUICK_FORK_BUDGET: amount.toString(),
            COOK_QUICK_FORK_START: String(start.number), COOK_QUICK_FORK_TEST_KEY: wallet.privateKey,
            COOK_QUICK_FORK_STOVE_KEY: process.env[values["key-env"]],
            COOK_QUICK_FORK_STOVE_SECRET: process.env[values["secret-env"]]
        };
        try {
            const evidence = execFileSync(values["api-test-bin"], ["-test.run", "^TestQuickTradeAPIOnOwnedFork$", "-test.v", "-test.timeout", "3m"],
                { cwd: resolve(backend, "internal/httpapi"), encoding: "utf8", env: settings, timeout: 190000 });
            process.stdout.write(evidence);
        } catch (error) {
            if (error.stdout) process.stdout.write(error.stdout);
            throw error;
        }
    } else {
        await mine(() => asset.approve(router.target, amount, { gasLimit: 600_000 }));
        const stoveContract = new Contract(stoveRouter, await abi("IStoveRouter"), provider);
        const gatewayContract = new Contract(gateway, await abi("CookStoveGateway"), provider);
        const stoveEvents = new Interface([
            "event BuyExecuted(bytes32 indexed quoteId,address indexed caller,address indexed recipient,string ticker,uint16 exchange,uint256 stockAmount,uint256 assetAmount,uint256 feeAmount,uint256 expiresAt)",
            "event BuyExecuted(bytes32 indexed quoteId,address indexed caller,address indexed recipient,string ticker,uint16 exchange,uint256 stockAmount,uint256 assetAmount,uint256 feeAmount,uint256 expiresAt,uint256 extra)"
        ]);
        const params = (buy, operation) => [operation, meme, amount, 1, buy.quote.expiresAt];
        stage = "buy-prewarm-core";
        await core.previewExactInput.staticCall([meme, stockQuote.quote.amountOut, 0,
            market.memeIsToken0 ? maxPrice : minPrice, Math.floor(Date.now() / 1000) + 120, wallet.address, true]);
        stage = "buy-prewarm-stove";
        // Pin the simulation to an existing local block to warm fork reads before the timed transaction.
        const warmBlock = await provider.getBlockNumber();
        const warm = await quote(true, amount);
        const warmOperation = id(randomUUID());
        const calldata = (trade, operation) => router.interface.encodeFunctionData("buy", [params(trade, operation), trade.quote, trade.signature]);
        const warmData = calldata(warm, warmOperation);
        let warmed;
        for (let attempt = 0; attempt < 2 && !warmed; attempt++) {
            try {
                await provider.call({ from: wallet.address, to: router.target, data: warmData, gasLimit: 8_000_000, blockTag: warmBlock });
                warmed = true;
            } catch (error) {
                if (error.code !== "TIMEOUT" || attempt === 1) throw error;
            }
        }
        stage = "buy-quote";
        await guard();
        const [initialUSDT, initialGateway, nonce, { gasPrice }, latest] = await Promise.all([
            asset.balanceOf(wallet.address), asset.balanceOf(gateway),
            provider.getTransactionCount(wallet.address, "pending"), provider.getFeeData(), provider.getBlock("latest")
        ]);
        assert(gasPrice > 0n);
        const buy = await quote(true, amount);
        assert.equal(BigInt(buy.quote.amountIn), amount);
        assert.equal(buy.quote.stockToken, stock);
        const nextTime = Math.max(latest.timestamp + 1, Math.floor(Date.now() / 1000));
        if (Number(buy.quote.expiresAt) - nextTime < 3) throw new StoveForkError("Fresh quote has insufficient remaining validity");
        // Historical fork blocks can be behind wall time. Move only the owned fork
        // forward before mining so the check uses the quote's real validity window.
        await provider.send("evm_setNextBlockTimestamp", [nextTime]);
        stage = "buy-broadcast";
        const operation = id(randomUUID());
        const signed = await wallet.signTransaction({ chainId: 97, nonce, gasPrice: gasPrice * 2n, type: 0, gasLimit: 8_000_000,
            to: router.target, data: calldata(buy, operation) });
        const hash = await provider.send("eth_sendRawTransaction", [signed]);
        stage = "buy-receipt";
        let buyReceipt;
        try {
            if (!await provider.getTransactionReceipt(hash)) {
                // Finish a pending transaction on the attested local node.
                await guard();
                await provider.send("evm_mine", []);
            }
            buyReceipt = await receiptFor(provider, { hash });
        } catch (error) {
            const receipt = await provider.getTransactionReceipt(hash);
            if (receipt?.status !== 0) throw error;
            const trace = await provider.send("debug_traceTransaction", [hash, { tracer: "callTracer" }]).catch(() => null);
            const selector = typeof trace?.output === "string" ? trace.output.slice(0, 10) : "";
            const block = await provider.getBlock(receipt.blockNumber);
            throw new StoveForkError(`Local buy reverted, selector ${/^0x[0-9a-f]{8}$/i.test(selector) ? selector : "unavailable"}, ${Number(buy.quote.expiresAt) - block.timestamp}s until expiry at mining`);
        }
        stage = "buy-evidence";
        const bought = findEvent(buyReceipt, router, "QuickTradeExecuted");
        assert(bought.amountIn > 0n && bought.amountIn <= amount);
        assert.equal(initialUSDT - await asset.balanceOf(wallet.address), bought.amountIn);
        assert.equal(initialGateway, await asset.balanceOf(gateway));
        assert.equal(await memeToken.balanceOf(wallet.address), bought.amountOut);
        const settled = findEvent(buyReceipt, gatewayContract, "TradeExecuted");
        const stoveFill = findEvent(buyReceipt, new Contract(stoveRouter, stoveEvents, provider), "BuyExecuted");
        assert.equal(settled.caller, router.target);
        assert.equal(stoveFill.caller, gateway);
        assert.equal(stoveFill.recipient, router.target);
        assert.equal(bought.quoteId, buy.quote.quoteId);
        assert.equal(settled.quoteId, bought.quoteId);
        assert.equal(stoveFill.quoteId, bought.quoteId);
        assert.equal(settled.amountOutReceived, bought.stockReceived);
        assert.equal(stoveFill.stockAmount, bought.stockReceived);
        assert.equal(stoveFill.feeAmount, BigInt(buy.quote.feeAmount));
        assert.equal(stoveFill.assetAmount, bought.amountIn);
        assert.equal(settled.amountInSpent, bought.amountIn);
        assert.equal(bought.amountIn, BigInt(buy.quote.amountInUsed));
        assert.equal(bought.amountIn, BigInt(buy.requiredApprovalAmount));
        assert.equal(settled.amountRefunded, bought.inputRefund);
        assert.equal(bought.inputRefund, amount - bought.amountIn);
        assert(await stoveContract.isQuoteUsed(bought.quoteId));
        assert(await router.operationExecuted(wallet.address, operation));
        assert.equal(await asset.allowance(wallet.address, router.target), 0n);
        assert.equal(await asset.allowance(router.target, gateway), 0n);
        assert.equal(await asset.allowance(gateway, stoveRouter), 0n);
        const header = await provider.getBlock(buyReceipt.blockNumber);
        assert(header.timestamp >= nextTime);
        const evidence = { chainId: 97, block: source.number, ticker: values.ticker, policyVerified,
            router: manifest.address, deploymentHash: manifest.transactionHash, creation: plan.build.creationHash,
            buy: { hash: buyReceipt.transactionHash, spent: bought.amountIn.toString(), output: bought.amountOut.toString(),
                amountIn: buy.quote.amountIn, amountInUsed: buy.quote.amountInUsed, feeAmount: buy.quote.feeAmount,
                requiredApprovalAmount: buy.requiredApprovalAmount, refund: bought.inputRefund.toString(),
                stockReceived: bought.stockReceived.toString(), gatewaySpent: settled.amountInSpent.toString(),
                stoveSpent: stoveFill.assetAmount.toString(), secondsUntilExpiryAtMine: Number(buy.quote.expiresAt) - header.timestamp } };
        console.log(JSON.stringify(evidence, null, 2));
        if (!values["buy-only"]) {
            stage = "sell";
            const sellAmount = bought.amountOut;
            await mine(() => memeToken.approve(router.target, sellAmount, { gasLimit: 600_000 }));
            const preview = await core.previewExactInput.staticCall([meme, sellAmount, 0,
                market.memeIsToken0 ? minPrice : maxPrice, Math.floor(Date.now() / 1000) + 60, router.target, false]);
            assert.equal(preview.actualAmountIn, sellAmount);
            const sell = await quote(false, preview.amountOut * 99n / 100n);
            const sellReceipt = await mine(() => router.sell([id(randomUUID()), meme, sellAmount, sell.quote.amountOut, sell.quote.expiresAt],
                sell.quote, sell.signature, { gasLimit: 8_000_000 }));
            const sold = findEvent(sellReceipt, router, "QuickTradeExecuted");
            assert.equal(sold.stockReceived, sold.stockRedeemed + sold.stockRefunded);
            assert.equal(sold.amountOut, BigInt(sell.quote.amountOut));
            assert.equal(await memeToken.balanceOf(wallet.address), 0n);
            assert.equal(findEvent(sellReceipt, gatewayContract, "TradeExecuted").caller, router.target);
            assert.equal(await asset.allowance(wallet.address, router.target), 0n);
            assert.equal(await memeToken.allowance(wallet.address, router.target), 0n);
            console.log(JSON.stringify({ sell: { hash: sellReceipt.transactionHash,
                output: sold.amountOut.toString(), stockRefunded: sold.stockRefunded.toString() } }, null, 2));
        }
    }
} catch (error) {
    // Ethers errors can embed transaction bytes containing an executable quote.
    const selector = /^0x[0-9a-f]{8}/i.test(error.data ?? "") ? error.data.slice(0, 10) : undefined;
    const detail = error instanceof StoveQuoteError || error instanceof StoveForkError ? error.message
        : stage === "policy-tools" && error.code === "ERR_ASSERTION" ? error.message
        : error.revert?.name ?? selector ?? error.code ?? error.name;
    console.error(`Quick trade fork failed at ${stage} (${detail})`);
    process.exitCode = 1;
} finally {
    if (local) {
        await local.provider.destroy();
        await stopNode(local.child);
    }
}
