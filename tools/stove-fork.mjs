import net from "node:net";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { FetchRequest, JsonRpcProvider, TypedDataEncoder, getAddress, recoverAddress } from "ethers";

export const TESTNET_ROUTER = "0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e";
export const TESTNET_DEFAULT_ASSET = "0x09671802Cc9Bbf6402f2e7a07b220Aa7b43D8c91";
export const MAX_UINT256 = (1n << 256n) - 1n;
export class StoveForkError extends Error {}
export function check(value, message) { if (!value) throw new StoveForkError(message); }
export function raw(value, label, positive = false) {
    check(typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)
        && BigInt(value) <= MAX_UINT256 && (!positive || BigInt(value) > 0n),
    `${label} must be a ${positive ? "positive " : ""}uint256 integer string`);
    return BigInt(value);
}
export function address(value, label) {
    let result;
    try { result = getAddress(value); } catch { throw new StoveForkError(`${label} must be an address`); }
    check(BigInt(result) !== 0n, `${label} cannot be zero`);
    return result;
}
export function isLocalUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
            && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
    } catch { return false; }
}
export function normalizeForkConfig(config, env = process.env) {
    check(config?.schemaVersion === 1 && config.chainId === 97, "Stove fork requires schemaVersion 1 and chainId 97");
    const rpcUrlEnv = config.rpcUrlEnv ?? "BSC_TESTNET_RPC_URL";
    check(/^[A-Z][A-Z0-9_]*$/.test(rpcUrlEnv), "rpcUrlEnv must name an environment variable");
    const upstreamUrl = env[rpcUrlEnv];
    check(typeof upstreamUrl === "string" && upstreamUrl.length > 0, `${rpcUrlEnv} is required`);
    let upstream;
    try { upstream = new URL(upstreamUrl); } catch { throw new StoveForkError("Invalid upstream RPC URL"); }
    check(upstream.protocol === "https:" || isLocalUrl(upstreamUrl), "Upstream RPC must use HTTPS or localhost");
    const port = config.fork?.port ?? 8567;
    check(Number.isInteger(port) && port >= 1024 && port <= 65535, "fork.port must be 1024..65535");
    const blockNumber = config.fork?.blockNumber ?? null;
    check(blockNumber === null || (Number.isSafeInteger(blockNumber) && blockNumber >= 0), "Invalid fork.blockNumber");
    const rpcTimeoutMs = config.rpcTimeoutMs ?? 30_000;
    check(Number.isSafeInteger(rpcTimeoutMs) && rpcTimeoutMs > 0 && rpcTimeoutMs <= 2_147_483_647, "Invalid rpcTimeoutMs");
    const nativeBalance = config.funding?.nativeBalance ?? "10";
    check(typeof nativeBalance === "string" && /^\d+(\.\d{1,18})?$/.test(nativeBalance)
        && Number(nativeBalance) > 0, "funding.nativeBalance must be a positive native-token amount");
    check(config.assetToken === undefined && config.assetTokens === undefined, "Use initialAssetToken for the chain default settlement asset");
    const initialAssetToken = address(config.initialAssetToken, "initialAssetToken");
    check(initialAssetToken !== address(config.router, "router"), "Router and initialAssetToken must differ");
    const assetHolder = config.funding?.assetHolder == null ? null : address(config.funding.assetHolder, "funding.assetHolder");
    return { ...config, rpcUrlEnv, upstreamUrl, rpcTimeoutMs,
        router: address(config.router, "router"), initialAssetToken,
        fork: { port, blockNumber }, funding: { nativeBalance, assetHolder },
        outputDirectory: config.outputDirectory ?? "deployments/stove-fork-test" };
}
export function renderSetupData(data, gateway) {
    check(typeof data === "string", "Setup calldata must be hex");
    const rendered = data.replaceAll("$GATEWAY", address(gateway, "gateway").slice(2).toLowerCase().padStart(64, "0"));
    check(/^0x(?:[0-9a-fA-F]{2})*$/.test(rendered), "Setup calldata must be hex with optional $GATEWAY words");
    return rendered;
}
export function validateFixture(fixture, config) {
    check(Array.isArray(fixture?.trades) && fixture.trades.length === 2, "Fixture requires one buy and one sell trade for the default settlement asset");
    const ids = new Set();
    for (const trade of fixture.trades) {
        address(trade.caller, "caller");
        if (trade.expectedQuoteSigner !== undefined) address(trade.expectedQuoteSigner, "expectedQuoteSigner");
        const budget = raw(trade.maxAmountIn, "maxAmountIn", true);
        raw(trade.minAmountOut, "minAmountOut", true);
        const q = trade.quote;
        check(q && typeof q.isBuy === "boolean", "Invalid quote direction");
        check(/^0x[0-9a-fA-F]{64}$/.test(q.quoteId ?? "") && BigInt(q.quoteId) !== 0n, "Invalid quoteId");
        check(!ids.has(q.quoteId.toLowerCase()), "Duplicate quoteId"); ids.add(q.quoteId.toLowerCase());
        check(typeof q.ticker === "string" && q.ticker.length > 0
            && typeof q.amountType === "string" && q.amountType.length > 0, "Invalid quote strings");
        check(Number.isInteger(q.exchange) && q.exchange >= 0 && q.exchange <= 65535, "Invalid quote.exchange");
        for (const key of ["chainId", "amountIn", "amountInUsed", "amountOut", "feeAmount", "price", "expiresAt"]) raw(q[key], `quote.${key}`);
        check(q.chainId === "97", "Quote must keep signed chainId 97");
        check(raw(q.amountIn, "quote.amountIn", true) > 0n && raw(q.amountOut, "quote.amountOut", true) > 0n
            && raw(q.amountInUsed, "quote.amountInUsed", true) <= budget, "Invalid quote input budget");
        check(address(q.assetToken, "assetToken") === config.initialAssetToken, "Quote assetToken mismatch");
        check(address(q.stockToken, "stockToken") !== config.initialAssetToken, "Quote stock and asset must differ");
        check(/^0x(?:[0-9a-fA-F]{2})+$/.test(trade.signature ?? ""), "Invalid quote signature");
    }
    const first = fixture.trades[0].quote;
    for (const { quote } of fixture.trades) check(address(quote.stockToken, "stockToken") === address(first.stockToken, "stockToken")
        && quote.ticker === first.ticker && quote.exchange === first.exchange, "All trades must use the same stock token, ticker and exchange");
    const buy = fixture.trades.find(t => t.quote.isBuy), sell = fixture.trades.find(t => !t.quote.isBuy);
    check(buy && sell, "Fixture requires both trade directions");
    check(address(buy.caller, "caller") === address(sell.caller, "caller"), "Buy and sell must use the same caller");
    check(BigInt(buy.quote.amountOut) >= BigInt(sell.maxAmountIn), "Buy must fund its sell budget");
    const setup = fixture.setupTransactions ?? [];
    check(Array.isArray(setup) && setup.length <= 100, "setupTransactions must have at most 100 entries");
    for (const tx of setup) {
        address(tx.from, "setup.from"); address(tx.to, "setup.to");
        renderSetupData(tx.data, config.router);
        if (tx.value !== undefined) raw(tx.value, "setup.value");
    }
    return fixture;
}
export function quoteIdentity(routerAbi, config, quote, signature, expectedSigner) {
    const types = { Quote: routerAbi.find(e => e.name === "getQuoteDigest").inputs[0].components.map(({ name, type }) => ({ name, type })) };
    const domain = { name: "StoveRouter", version: "1", chainId: 97, verifyingContract: config.router };
    const digest = TypedDataEncoder.hash(domain, types, quote);
    let signer;
    try { signer = recoverAddress(digest, signature); } catch { throw new StoveForkError("Invalid quote signature"); }
    if (expectedSigner !== undefined) check(signer === address(expectedSigner, "expectedQuoteSigner"), "Quote signer mismatch");
    return { digest, domainSeparator: TypedDataEncoder.hashDomain(domain), recoveredSigner: signer };
}
export async function assertFork(provider, sourceBlock, previousInstance) {
    check((await provider.getNetwork()).chainId === 97n, "Local fork chainId changed");
    const meta = await provider.send("anvil_metadata", []);
    const fork = meta.forkedNetwork;
    check(meta.instanceId && fork && BigInt(fork.chainId) === 97n
        && Number(fork.forkBlockNumber) === sourceBlock.number
        && fork.forkBlockHash.toLowerCase() === sourceBlock.hash.toLowerCase(), "Anvil source chain/block/hash mismatch");
    if (previousInstance !== undefined) check(meta.instanceId === previousInstance, "Anvil fork instance changed");
    return meta.instanceId;
}
export async function stopNode(child) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await exited; } finally { clearTimeout(timer); }
}
export async function startNode({ port, forkUrl, blockNumber, rpcTimeoutMs = 30_000 } = {}) {
    const server = net.createServer();
    try { await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); }); }
    catch { throw new StoveForkError("Fork port is occupied; refusing to reuse an existing service"); }
    await new Promise(resolve => server.close(resolve));
    const child = spawn("anvil", ["--silent", "--host", "127.0.0.1", "--port", String(port),
        "--hardfork", "cancun", "--chain-id", "97", "--accounts", "0"], { stdio: "ignore", env: {
        ...process.env,
        NO_PROXY: `127.0.0.1,localhost,::1${process.env.NO_PROXY ? `,${process.env.NO_PROXY}` : ""}`,
        no_proxy: `127.0.0.1,localhost,::1${process.env.no_proxy ? `,${process.env.no_proxy}` : ""}`
    } });
    let failed = false; child.once("error", () => { failed = true; });
    const rpcUrl = `http://127.0.0.1:${port}`;
    const request = new FetchRequest(rpcUrl); request.timeout = rpcTimeoutMs;
    const provider = new JsonRpcProvider(request, undefined, { cacheTimeout: -1, batchMaxCount: 1 });
    provider.pollingInterval = 50;
    try {
        for (let i = 0; i < 150; i++) {
            check(!failed && child.exitCode === null && child.signalCode === null, "Anvil failed to start; check fork RPC access");
            try {
                const response = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" },
                    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_metadata", params: [] }), signal: AbortSignal.timeout(500) });
                if ((await response.json()).result?.instanceId) {
                    if (forkUrl !== undefined) {
                        try { await provider.send("anvil_reset", [{ forking: { jsonRpcUrl: forkUrl, blockNumber } }]); }
                        catch { throw new StoveForkError("Cannot initialize local Anvil fork; check upstream RPC access"); }
                    }
                    return { child, provider, rpcUrl };
                }
            } catch (error) {
                if (error instanceof StoveForkError) throw error;
                // The owned process may still be opening its listener.
            }
            await delay(100);
        }
        throw new StoveForkError("Anvil readiness timeout; check fork RPC access");
    } catch (error) { await provider.destroy(); await stopNode(child); throw error; }
}
