import { createHmac } from "node:crypto";
import { formatUnits, getAddress, MaxUint256 } from "ethers";
import { EnvHttpProxyAgent, fetch } from "undici";

const QUOTE_PATH = "/api/v1/router/quote";
export class StoveQuoteError extends Error {}
const UINT_FIELDS = ["chainId", "amountIn", "amountInUsed", "amountOut", "feeAmount", "price", "expiresAt"];
const FIELDS = {
    quoteId: "quote_id", ticker: "ticker", exchange: "exchange", isBuy: "is_buy", chainId: "chain_id",
    amountType: "amount_type", amountIn: "amount_in", amountInUsed: "amount_in_used", amountOut: "amount_out",
    feeAmount: "fee_amount", stockToken: "stock_token", assetToken: "asset_token", price: "price", expiresAt: "expires_at"
};

function settlementAsset(config, value) {
    let asset;
    try {
        asset = getAddress(value);
        if ([config.initialAssetToken, config.additionalAssetToken].filter(Boolean).map(getAddress).includes(asset)) return asset;
    } catch { /* Do not expose invalid API/config values in an error. */ }
    throw new StoveQuoteError("Stove quote asset differs from the configured settlement assets");
}

function safeApiMessage(value, env, credentials) {
    let message = typeof value === "string" ? value : "";
    for (const secret of credentials.filter(secret => typeof secret === "string" && secret !== "").sort((left, right) => right.length - left.length)) {
        message = message.replaceAll(secret, "[redacted]");
    }
    for (const [name, secret] of Object.entries(env)) {
        if (/KEY|SECRET|TOKEN|PASSWORD/i.test(name) && typeof secret === "string" && secret !== "") {
            message = message.replaceAll(secret, "[redacted]");
        }
    }
    return message.replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]")
        .replace(/0x[0-9a-f]{64,}/gi, "[redacted hex]").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300);
}

export function stoveAuthHeaders(query, key, secret, timestamp = Date.now()) {
    if (!key && !secret) return {};
    if (!key || !secret) throw new StoveQuoteError("Configure both STOVE_API_KEY and STOVE_API_SECRET, or leave both empty for QA public access");
    const message = `GET|${QUOTE_PATH}||${timestamp}|${query}`;
    return {
        "X-API-Key": key,
        "X-API-Timestamp": String(timestamp),
        "X-API-Signature": createHmac("sha256", secret).update(message).digest("base64")
    };
}

export function quoteToTrade(payload, { config, caller, isBuy, assetToken }) {
    if (payload?.code !== 0 || !payload.data?.quote || !/^0x[0-9a-fA-F]{130}$/.test(payload.data.signature ?? "")) {
        throw new StoveQuoteError("Stove API did not return a successful signed quote");
    }
    const quote = Object.fromEntries(Object.entries(FIELDS).map(([name, source]) => [name, payload.data.quote[source]]));
    for (const name of UINT_FIELDS) {
        const value = quote[name];
        if ((typeof value === "number" && !Number.isSafeInteger(value)) || !/^(0|[1-9][0-9]*)$/.test(String(value))
            || BigInt(value) > MaxUint256) {
            throw new StoveQuoteError(`Stove quote ${name} must be an exact unsigned integer`);
        }
        quote[name] = String(value);
    }
    if (quote.chainId !== "97" || quote.isBuy !== isBuy || getAddress(quote.assetToken) !== settlementAsset(config, assetToken)) {
        throw new StoveQuoteError("Stove quote chain, direction or asset differs from the BSC Testnet request");
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(quote.quoteId ?? "") || BigInt(quote.quoteId) === 0n || !quote.ticker || !quote.amountType
        || !Number.isInteger(quote.exchange) || quote.exchange < 0 || quote.exchange > 65535) {
        throw new StoveQuoteError("Stove quote identity or exchange is invalid");
    }
    if (quote.ticker !== config.quoteApi.ticker || quote.exchange !== config.quoteApi.exchange) {
        throw new StoveQuoteError("Stove quote ticker or exchange differs from the request");
    }
    quote.stockToken = getAddress(quote.stockToken);
    quote.assetToken = getAddress(quote.assetToken);
    // Fixed-share buys sign shares in amountIn. Fixed-settlement buys sign
    // the full stablecoin cap, including the fee, on this QA chain.
    const maxAmountIn = isBuy && quote.amountType === "stocktoken_in"
        ? BigInt(quote.amountInUsed) : BigInt(quote.amountIn);
    const bps = config.quoteApi.slippageBps;
    if (!Number.isInteger(bps) || bps < 0 || bps >= 10000) throw new StoveQuoteError("quoteApi.slippageBps must be in [0, 10000)");
    const minimum = BigInt(quote.amountOut) * BigInt(10000 - bps) / 10000n;
    if (maxAmountIn <= 0n || maxAmountIn > MaxUint256 || BigInt(quote.amountOut) <= 0n
        || BigInt(quote.amountInUsed) <= 0n || BigInt(quote.amountInUsed) > maxAmountIn) {
        throw new StoveQuoteError("Stove quote contains an unusable input/output amount");
    }
    const approvals = payload.data.required_approvals;
    if (!Array.isArray(approvals) || approvals.length === 0) throw new StoveQuoteError("Stove quote requires explicit input approval information");
    for (const approval of approvals) {
        if (getAddress(approval.spender) !== getAddress(config.router)
            || getAddress(approval.token_address) !== (isBuy ? quote.assetToken : quote.stockToken)
            || !/^(0|[1-9][0-9]*)$/.test(String(approval.amount)) || BigInt(approval.amount) > maxAmountIn) {
            throw new StoveQuoteError("Stove required approvals do not match the Gateway single-input budget");
        }
    }
    return { caller, quote, signature: payload.data.signature, requiredApprovalAmount: String(approvals[0].amount),
        maxAmountIn: maxAmountIn.toString(), minAmountOut: (minimum > 0n ? minimum : 1n).toString() };
}

async function requestStoveTrades({ config, caller, requests, env, request, requireAuthentication = false }) {
    const api = config.quoteApi;
    if (!api) throw new StoveQuoteError("Configure quoteApi or provide a signed --fixture");
    if (typeof api.ticker !== "string" || !/^[a-zA-Z0-9._-]{1,32}$/.test(api.ticker)
        || !Number.isInteger(api.exchange) || api.exchange < 0 || api.exchange > 65535
        || requests.some(({ amount }) => typeof amount !== "string"
            || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount) || !/[1-9]/.test(amount))) {
        throw new StoveQuoteError("quoteApi requires a ticker, uint16 exchange and positive decimal-string amounts");
    }
    const timeoutMs = api.timeoutMs ?? 15000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
        throw new StoveQuoteError("quoteApi.timeoutMs must be a positive timeout");
    }
    let base;
    try { base = new URL(env.STOVE_API_BASE_URL || api.baseUrl); }
    catch { throw new StoveQuoteError("Stove API base URL must be a valid HTTPS origin"); }
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || base.pathname !== "/") {
        throw new StoveQuoteError("Stove API base URL must be an HTTPS origin without credentials, path or query");
    }
    const key = env[api.apiKeyEnv ?? "STOVE_API_KEY"];
    const secret = env[api.apiSecretEnv ?? "STOVE_API_SECRET"];
    if (requireAuthentication && (!key?.trim() || !secret?.trim())) {
        throw new StoveQuoteError("STOVE_API_KEY and STOVE_API_SECRET are required for the full Cook fork lifecycle");
    }
    let dispatcher;
    try { dispatcher = new EnvHttpProxyAgent(); }
    catch { throw new StoveQuoteError("Invalid HTTP_PROXY or HTTPS_PROXY configuration"); }
    try {
        const trades = [];
        for (const { isBuy, amount, amountType, assetToken: requestedAsset = config.initialAssetToken } of requests) {
            const assetToken = settlementAsset(config, requestedAsset);
            const url = new URL(QUOTE_PATH, base);
            const params = { ticker: api.ticker, exchange: api.exchange, is_buy: isBuy, chain_id: 97,
                asset: assetToken, amount_in: amount };
            if (amountType) params.amount_type = amountType;
            for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
            const headers = stoveAuthHeaders(url.searchParams.toString(), key, secret);
            let response;
            try {
                response = await request(url, { headers, dispatcher, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
            } catch { throw new StoveQuoteError("Stove quote request failed; check API access, proxy and timeout settings"); }
            let payload;
            try { payload = await response.json(); } catch { throw new StoveQuoteError("Stove quote response is not JSON"); }
            if (!response.ok || payload?.code !== 0) {
                const code = Number.isSafeInteger(payload?.code) ? payload.code : "unknown";
                const apiMessage = safeApiMessage(payload?.message, env, [key, secret, headers["X-API-Signature"]]);
                throw Object.assign(new StoveQuoteError(`Stove ${assetToken} ${isBuy ? "buy" : "sell"} quote failed: HTTP ${response.status}, API code ${code}${apiMessage ? `; ${apiMessage}` : "; check API access and quote parameters"}`),
                    { httpStatus: response.status, apiCode: code, ...(apiMessage ? { apiMessage } : {}) });
            }
            try { trades.push(quoteToTrade(payload, { config, caller, isBuy, assetToken })); }
            catch (error) {
                if (error instanceof StoveQuoteError) throw error;
                throw new StoveQuoteError("Stove quote contains invalid address or signed fields");
            }
        }
        return { trades, quoteSource: base.origin, authenticatedQuotes: Boolean(key) };
    } finally { await dispatcher.close(); }
}

export async function createStoveForkFixture({ config, caller, env = process.env, request = fetch }) {
    const fixture = await requestStoveTrades({ config, caller, env, request, requests: [
        { isBuy: true, amount: config.quoteApi?.buyAmount, amountType: "stablecoin" },
        { isBuy: false, amount: config.quoteApi?.sellAmount }
    ] });
    const [buy, sell] = fixture.trades;
    if (buy.quote.stockToken !== sell.quote.stockToken || BigInt(buy.quote.amountOut) < BigInt(sell.maxAmountIn)) {
        throw new StoveQuoteError("Buy quote must produce enough of the same stock token to fund its sell quote; adjust quoteApi amounts");
    }
    return fixture;
}

export async function createStoveBuyTrade({ config, caller, stockAmount, assetToken = config.initialAssetToken, env = process.env, request = fetch }) {
    if (typeof stockAmount !== "bigint" || stockAmount <= 0n || stockAmount > MaxUint256) {
        throw new StoveQuoteError("stockAmount must be a positive uint256 in 18-decimal stock units");
    }
    const { trades, ...source } = await requestStoveTrades({ config, caller, env, request, requireAuthentication: true,
        requests: [{ isBuy: true, amount: formatUnits(stockAmount, 18), amountType: "stocktoken", assetToken }] });
    const trade = trades[0];
    if (BigInt(trade.quote.amountOut) < stockAmount) {
        throw new StoveQuoteError("Stove buy quote cannot fund the complete Cook lifecycle; reduce forkTest.rolePairedFunding");
    }
    // Keep every signed field intact; only the Gateway's independent output guard changes.
    trade.minAmountOut = stockAmount.toString();
    return { trade, ...source };
}

export async function requestStoveForkQuote({ config, caller, isBuy, amount, env = process.env, request = fetch }) {
    const { trades } = await requestStoveTrades({ config, caller, env, request, requireAuthentication: true,
        requests: [{ isBuy, amount, amountType: isBuy ? "stablecoin" : undefined }] });
    return trades[0];
}
