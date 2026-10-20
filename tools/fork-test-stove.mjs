import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, NonceManager, getAddress, parseEther } from "ethers";
import { parse as parseYaml } from "yaml";
import { runRegistration } from "../script/register-stove-assets.mjs";
import { deploymentErrorSummary } from "./deployment-error.mjs";
import { TESTNET_DEFAULT_ASSET, TESTNET_ROUTER, StoveForkError, address, check, isLocalUrl, normalizeForkConfig, quoteIdentity, raw } from "./stove-fork.mjs";
import { createStoveBuyTrade, StoveQuoteError } from "./stove-quotes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STOCK_ABI = [
    "function balanceOf(address) view returns(uint256)", "function totalSupply() view returns(uint256)",
    "function decimals() view returns(uint8)", "function symbol() view returns(string)",
    "function allowance(address,address) view returns(uint256)", "function approve(address,uint256) returns(bool)",
    "function transfer(address,uint256) returns(bool)"
];

export async function assertLocalStoveFork(provider, previousInstance) {
    let rpcUrl;
    try { rpcUrl = provider._getConnection().url; }
    catch { throw new StoveForkError("Stove funding requires an inspectable localhost RPC provider"); }
    check(isLocalUrl(rpcUrl), "Stove funding refuses a non-local RPC");
    check((await provider.getNetwork()).chainId === 97n, "Stove funding requires local chain ID 97");
    const meta = await provider.send("anvil_metadata", []);
    const fork = meta?.forkedNetwork;
    check(meta?.instanceId && fork && BigInt(fork.chainId) === 97n
        && Number.isSafeInteger(Number(fork.forkBlockNumber)) && Number(fork.forkBlockNumber) >= 0
        && /^0x[0-9a-fA-F]{64}$/.test(fork.forkBlockHash ?? ""), "Stove funding requires an Anvil BSC Testnet fork");
    const source = await provider.getBlock(Number(fork.forkBlockNumber));
    check(source?.hash?.toLowerCase() === fork.forkBlockHash.toLowerCase(), "Stove funding source block hash mismatch");
    if (previousInstance !== undefined) check(meta.instanceId === previousInstance, "Stove funding Anvil instance changed");
    return { rpcUrl, instanceId: meta.instanceId };
}

export function forkRegistrationConfig(template, config, deployment) {
    check(BigInt(config.chainId) === 97n && config.stoveGateway?.enabled, "Full fork lifecycle requires configured chain 97 and Stove Gateway");
    return { ...template, schemaVersion: 1, chainId: 97, rpcUrlEnv: "T02_LOCAL_RPC_URL",
        adminPrivateKeyEnv: config.privateKeyEnv, assetRegistry: address(deployment.contracts.assetRegistry.address, "assetRegistry"),
        operation: "register", tokensApiUrlEnv: "STOVE_TOKENS_API_URL", confirmations: 1, assets: [] };
}

export function verifyStovePurchase({ before, after, event, budget, requiredStockAmount, maximumStockAmount, caller, gateway, router, quote }) {
    const spent = before.userAsset - after.userAsset;
    const received = after.userStock - before.userStock;
    check(spent > 0n && spent <= budget && received >= requiredStockAmount, "Stove purchase did not satisfy the Cook funding budget/output");
    check(received <= maximumStockAmount, "Stove purchase exceeded forkTest.maxStockAmount");
    check(received === BigInt(quote.amountOut), "Stove purchase actual output differs from the signed quote");
    check(after.gatewayAsset === before.gatewayAsset && after.gatewayStock === before.gatewayStock,
        "Stove purchase changed historical Gateway balances");
    check(after.routerAllowance === 0n && after.userAllowance === 0n && after.quoteUsed === true,
        "Stove purchase left an allowance or did not consume the quote");
    check(event && event.quoteId === quote.quoteId && getAddress(event.caller) === caller
        && getAddress(event.stockToken) === quote.stockToken && event.isBuy === true
        && getAddress(event.inputToken) === quote.assetToken && getAddress(event.outputToken) === quote.stockToken
        && event.amountInSpent === spent && event.amountOutReceived === received && event.amountRefunded === budget - spent,
    "Stove TradeExecuted event does not match actual balances/refund");
    return { amountInSpent: spent.toString(), amountOutReceived: received.toString(), refund: (budget - spent).toString(),
        requiredStockAmount: requiredStockAmount.toString(), maximumStockAmount: maximumStockAmount.toString(),
        gateway, router, routerAllowanceAfter: "0", userAllowanceAfter: "0", quoteUsedAfter: true };
}

export function planStovePurchases(config, requiredStockAmount, maximumStockAmount, purchaseAssets = ["initial"]) {
    check(Array.isArray(purchaseAssets) && purchaseAssets.length > 0 && purchaseAssets.length <= 2
        && purchaseAssets.every(asset => ["initial", "additional"].includes(asset))
        && new Set(purchaseAssets).size === purchaseAssets.length, "purchaseAssets must select initial/additional without duplicates");
    check(typeof requiredStockAmount === "bigint" && requiredStockAmount >= BigInt(purchaseAssets.length),
        "Cook funding requires at least one raw stock unit per selected settlement asset");
    check(requiredStockAmount <= maximumStockAmount, "Cook lifecycle stock funding exceeds forkTest.maxStockAmount; reduce rolePairedFunding");
    const perAsset = requiredStockAmount / BigInt(purchaseAssets.length);
    const purchases = purchaseAssets.map((selection, index) => ({
        assetToken: address(config?.[`${selection}AssetToken`], `stoveGateway.${selection}AssetToken`),
        symbol: selection === "initial" ? "USDT" : "USDC",
        stockAmount: index === purchaseAssets.length - 1 ? requiredStockAmount - perAsset * BigInt(index) : perAsset
    }));
    check(new Set(purchases.map(purchase => purchase.assetToken)).size === purchases.length,
        "Dual-asset Cook funding requires distinct USDT and USDC settlement assets");
    return purchases;
}

export async function prepareStoveAssets({ provider, deployer, deployment, config, settings, runDirectory,
    requiredStockAmount, env = process.env, recordTransaction, checkpoint, evidence }) {
    let stage = "local-preflight";
    const save = async next => {
        stage = next;
        evidence.stove ??= { realStoveVerified: false, authenticatedQuotes: true };
        evidence.stove.stage = stage;
        await checkpoint();
    };
    try {
        const maximumStockAmount = raw(parseEther(settings.maxStockAmount ?? "3").toString(), "forkTest.maxStockAmount", true);
        const purchaseAssets = settings.purchaseAssets ?? ["initial"];
        const purchases = planStovePurchases(config?.stoveGateway, requiredStockAmount, maximumStockAmount, purchaseAssets);
        const { rpcUrl, instanceId } = await assertLocalStoveFork(provider);
        check(typeof env.STOVE_API_KEY === "string" && env.STOVE_API_KEY.trim()
            && typeof env.STOVE_API_SECRET === "string" && env.STOVE_API_SECRET.trim(),
        "STOVE_API_KEY and STOVE_API_SECRET are required for the full Cook fork lifecycle");
        const localEnv = { ...env, T02_LOCAL_RPC_URL: rpcUrl, [config.privateKeyEnv]: config.privateKey };
        evidence.stove = { realStoveVerified: false, configuredRouterTradeVerified: false, allSettlementAssetsVerified: false,
            requestedSettlementAssetsVerified: false, purchaseAssets: [...purchaseAssets],
            authenticatedQuotes: true, requiredStockAmount: requiredStockAmount.toString(),
            maximumStockAmount: maximumStockAmount.toString(), fundingSource: "existing-deployer-balances",
            trades: purchases.map(purchase => ({ assetToken: purchase.assetToken, symbol: purchase.symbol,
                requestedStockAmount: purchase.stockAmount.toString(), stage: "not-started", status: "pending" })) };
        await save("asset-registration");
        const template = JSON.parse(await readFile(path.resolve(ROOT, settings.registrationConfig), "utf8"));
        const registrationConfig = forkRegistrationConfig(template, config, deployment);
        const registrationFile = path.resolve(runDirectory, "stove-assets.json");
        await writeFile(registrationFile, `${JSON.stringify(registrationConfig, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        const registration = await runRegistration(registrationFile, localEnv);
        const assets = JSON.parse(await readFile(registrationFile, "utf8")).assets.map(asset => address(asset, "registered Stove share"));
        evidence.stove.registration = { configFile: registrationFile, ...registration, assets };

        await save("quote-request");
        const stoveTemplate = parseYaml(await readFile(path.resolve(ROOT, settings.stoveConfig), "utf8"));
        check(stoveTemplate?.schemaVersion === 1 && stoveTemplate.chainId === 97, "Stove quote/funding config must use schemaVersion 1 and chainId 97");
        // Deployment config supplies contract bindings; the Stove file only supplies API/funding settings.
        const stove = { ...normalizeForkConfig({ ...stoveTemplate, rpcUrlEnv: "T02_LOCAL_RPC_URL",
            router: config.stoveGateway.router, initialAssetToken: config.stoveGateway.initialAssetToken,
            quoteApi: { ...stoveTemplate.quoteApi, ticker: settings.ticker, apiKeyEnv: "STOVE_API_KEY", apiSecretEnv: "STOVE_API_SECRET" }
        }, localEnv), ...(config.stoveGateway.additionalAssetToken
            ? { additionalAssetToken: address(config.stoveGateway.additionalAssetToken, "stoveGateway.additionalAssetToken") } : {}) };
        const caller = address(await deployer.getAddress(), "Stove buyer");
        const gatewayAddress = address(deployment.contracts.stoveGateway.address, "Stove Gateway");
        const routerAbi = JSON.parse(await readFile(path.join(ROOT, "abi/IStoveRouter.json"), "utf8"));
        const gatewayAbi = JSON.parse(await readFile(path.join(ROOT, "out/CookStoveGateway.sol/CookStoveGateway.json"), "utf8")).abi;
        const sender = new NonceManager(deployer);
        const gateway = new Contract(gatewayAddress, gatewayAbi, sender);
        const router = new Contract(stove.router, routerAbi, provider);
        check(await gateway.stoveRouter() === stove.router && !await gateway.paused(),
            "Deployed Stove Gateway differs from deployment config or is paused");
        const registry = new Contract(registrationConfig.assetRegistry, ["function isRegistered(address) view returns(bool)"], provider);
        let stockToken, initialStockBalance, stock;
        let totalReceived = 0n;
        const quoteIds = new Set();
        for (const [index, purchase] of purchases.entries()) {
            const report = evidence.stove.trades[index];
            report.status = "running";
            const legStep = async name => { report.stage = name; await save(`${report.symbol}:${name}`); };
            try {
                await legStep("settlement-preflight");
                check(await gateway.isSupportedAsset(purchase.assetToken), "Configured settlement asset is not enabled in the deployed Gateway");
                const asset = new Contract(purchase.assetToken, STOCK_ABI, sender);
                const symbol = await asset.symbol();
                report.symbol = typeof symbol === "string" && /^[a-zA-Z0-9._-]{1,32}$/.test(symbol) ? symbol : purchase.symbol;
                report.assetDecimals = Number(await asset.decimals());
                await legStep("quote-request");
                const { trade } = await createStoveBuyTrade({ config: stove, caller, assetToken: purchase.assetToken,
                    stockAmount: purchase.stockAmount, env: localEnv });
                const q = trade.quote;
                await legStep("quote-validation");
                check(BigInt(q.amountOut) === purchase.stockAmount, "Stove fixed-share quote output differs from the requested quantity");
                check(totalReceived + BigInt(q.amountOut) <= maximumStockAmount, "Stove buy quote exceeds remaining forkTest.maxStockAmount");
                check(assets.includes(q.stockToken), "Quoted stock is absent from this run's registered Stove share assets");
                check(stockToken === undefined || stockToken === q.stockToken, "Selected settlement-asset Stove quotes must buy the same stock token");
                check(!quoteIds.has(q.quoteId.toLowerCase()), "Selected settlement-asset Stove buys must use independent quote IDs");
                quoteIds.add(q.quoteId.toLowerCase());
                report.stockToken = q.stockToken;
                await legStep("stock-registration");
                stock = new Contract(q.stockToken, STOCK_ABI, provider);
                check(await registry.isRegistered(q.stockToken) && await stock.decimals() === 18n,
                    "Quoted stock must be a registered 18-decimal Stove share");
                if (stockToken === undefined) {
                    stockToken = q.stockToken;
                    await legStep("stock-balance");
                    initialStockBalance = await stock.balanceOf(caller);
                }
                await legStep("quote-expiry");
                const localBlock = await provider.getBlock("latest");
                check(raw(q.expiresAt, "quote.expiresAt", true) > BigInt(localBlock.timestamp), "Stove quote expired at the local fork timestamp");
                await legStep("quote-identity");
                const identity = quoteIdentity(routerAbi, stove, q, trade.signature);
                await legStep("router-domain");
                check(await router.DOMAIN_SEPARATOR() === identity.domainSeparator, "Stove Router EIP-712 domain mismatch");
                await legStep("router-digest");
                check(await router.getQuoteDigest(q) === identity.digest, "Stove Router quote digest mismatch");
                await legStep("router-quote-used");
                check(!await router.isQuoteUsed(q.quoteId), "Stove quote is already consumed in the local fork");
                const budget = raw(trade.maxAmountIn, "maxAmountIn", true);
                report.quote = { quoteId: q.quoteId, ticker: q.ticker, exchange: q.exchange, stockToken: q.stockToken,
                    assetToken: q.assetToken, expiresAt: q.expiresAt, ...identity, maxAmountIn: budget.toString() };
                await legStep("wallet-balance");
                const balance = await asset.balanceOf(caller);
                report.walletBalance = balance.toString();
                report.requiredBudget = budget.toString();
                check(balance >= budget, "Stove buyer lacks the settlement budget; full fork testing only uses existing deployer balances");
                await legStep("gateway-approval");
                if (await asset.allowance(caller, gatewayAddress) !== 0n) {
                    await recordTransaction(`Reset Stove Gateway ${report.symbol} approval`, "deployer",
                        asset.approve(gatewayAddress, 0n, { gasLimit: 3_000_000 }));
                }
                await recordTransaction(`Approve Stove Gateway ${report.symbol} budget`, "deployer",
                    asset.approve(gatewayAddress, budget, { gasLimit: 3_000_000 }));
                const snapshot = async () => {
                    const values = await Promise.all([asset.balanceOf(caller), stock.balanceOf(caller), asset.balanceOf(gatewayAddress),
                        stock.balanceOf(gatewayAddress), asset.allowance(gatewayAddress, stove.router),
                        asset.allowance(caller, gatewayAddress), router.isQuoteUsed(q.quoteId)]);
                    return Object.fromEntries(["userAsset", "userStock", "gatewayAsset", "gatewayStock", "routerAllowance", "userAllowance", "quoteUsed"]
                        .map((key, index) => [key, values[index]]));
                };
                await legStep("gateway-simulation");
                await assertLocalStoveFork(provider, instanceId);
                const before = await snapshot();
                const [spent, received] = await gateway.trade.staticCall(q, trade.signature, budget, purchase.stockAmount, { gasLimit: 3_000_000 });
                check(spent > 0n && spent <= budget && received === purchase.stockAmount
                    && totalReceived + received <= maximumStockAmount, "Stove simulated purchase violates the requested shares or remaining total cap");
                await legStep("gateway-purchase");
                const receipt = await recordTransaction(`Buy real Stove shares through Gateway with ${report.symbol}`, "deployer",
                    gateway.trade(q, trade.signature, budget, purchase.stockAmount, { gasLimit: 3_000_000 }), [], { omitCalldata: true });
                const events = receipt.logs.filter(log => log.address.toLowerCase() === gatewayAddress.toLowerCase())
                    .flatMap(log => {
                        try { const event = gateway.interface.parseLog(log); return event?.name === "TradeExecuted" ? [event] : []; }
                        catch { return []; }
                    });
                check(events.length === 1, "Stove purchase must emit exactly one Gateway TradeExecuted event");
                const acquisition = verifyStovePurchase({ before, after: await snapshot(), event: events[0].args,
                    budget, requiredStockAmount: purchase.stockAmount, maximumStockAmount: maximumStockAmount - totalReceived,
                    caller, gateway: gatewayAddress, router: stove.router, quote: q });
                totalReceived += BigInt(acquisition.amountOutReceived);
                report.acquisition = { ...acquisition, transactionHash: receipt.hash, blockNumber: receipt.blockNumber };
                report.status = "passed";
                await legStep("complete");
            } catch (error) {
                const summary = deploymentErrorSummary(error, {
                    COOK_DEPLOYER_PRIVATE_KEY: config.privateKey, BSC_TESTNET_RPC_URL: localEnv.T02_UPSTREAM_RPC_URL
                });
                let message = error instanceof StoveForkError || error instanceof StoveQuoteError ? error.message : summary.message;
                let rpcMessage = typeof error.info?.error?.message === "string"
                    ? deploymentErrorSummary({ message: error.info.error.message }, {
                        COOK_DEPLOYER_PRIVATE_KEY: config.privateKey, BSC_TESTNET_RPC_URL: localEnv.T02_UPSTREAM_RPC_URL
                    }).message : undefined;
                for (const secret of [localEnv.STOVE_API_KEY, localEnv.STOVE_API_SECRET]) {
                    if (secret) {
                        message = message.replaceAll(secret, "[redacted]");
                        rpcMessage = rpcMessage?.replaceAll(secret, "[redacted]");
                    }
                }
                report.status = "failed";
                report.error = { message,
                    ...(rpcMessage ? { rpcMessage } : {}),
                    ...(summary.code ? { code: summary.code } : {}),
                    ...(/^0x[0-9a-fA-F]{8}/.test(error.data ?? "") ? { revertSelector: error.data.slice(0, 10) } : {}),
                    ...(Number.isSafeInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}),
                    ...(Number.isSafeInteger(error.apiCode) ? { apiCode: error.apiCode } : {}),
                    ...(typeof error.apiMessage === "string" ? { apiMessage: error.apiMessage } : {}) };
                for (const remaining of evidence.stove.trades.filter(item => item.status === "pending")) remaining.status = "not-run";
                await checkpoint();
                throw new StoveForkError(`Stove ${report.symbol} (${purchase.assetToken}) ${report.stage} failed: ${message}`);
            }
        }
        const actualReceived = await stock.balanceOf(caller) - initialStockBalance;
        check(actualReceived === totalReceived && totalReceived === requiredStockAmount && totalReceived <= maximumStockAmount,
            "Combined Stove acquisition did not match the requested stock funding or total cap");
        evidence.stove.acquisition = { stockToken, caller, gateway: gatewayAddress, router: stove.router,
            amountOutReceived: totalReceived.toString(), requiredStockAmount: requiredStockAmount.toString(),
            maximumStockAmount: maximumStockAmount.toString(), settlementAssetCount: purchases.length,
            purchaseAssets: [...purchaseAssets], settlementAssets: purchases.map(purchase => purchase.assetToken),
            transactions: evidence.stove.trades.map(report => ({ assetToken: report.assetToken, symbol: report.symbol, ...report.acquisition })) };
        evidence.stove.configuredRouterTradeVerified = true;
        evidence.stove.requestedSettlementAssetsVerified = true;
        evidence.stove.allSettlementAssetsVerified = purchases.length === 2;
        evidence.stove.realStoveVerified = evidence.stove.requestedSettlementAssetsVerified
            && stove.router === TESTNET_ROUTER && stove.initialAssetToken === TESTNET_DEFAULT_ASSET;
        await save("complete");
        return { stockToken, stockAbi: STOCK_ABI, acquisition: evidence.stove.acquisition };
    } catch (error) {
        if (error instanceof StoveForkError || error instanceof StoveQuoteError) throw error;
        // RPC errors may embed the signed quote calldata, API credentials or the upstream URL.
        throw new StoveForkError(`Stove ${stage} failed; check local receipts and configuration (no mock fallback)`);
    }
}
