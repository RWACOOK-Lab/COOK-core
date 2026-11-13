import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createStoveBuyTrade, createStoveForkFixture, quoteToTrade, stoveAuthHeaders } from "./stove-quotes.mjs";

const config = {
    router: "0x0000000000000000000000000000000000000001",
    initialAssetToken: "0x0000000000000000000000000000000000000002",
    quoteApi: { slippageBps: 50, ticker: "AAPLs", exchange: 0, buyAmount: "2000", sellAmount: "1", baseUrl: "https://example.invalid" }
};
const assetToken = config.initialAssetToken;
const caller = "0x0000000000000000000000000000000000000003";
function payload(isBuy = true) {
    return { code: 0, data: {
        quote: {
            quote_id: `0x${"11".repeat(32)}`, ticker: "AAPLs", exchange: 0, is_buy: isBuy, chain_id: 97,
            amount_type: isBuy ? "stablecoin_in" : "stocktoken_in", amount_in: "1000000000000000000000",
            amount_in_used: "700000000000000000000", amount_out: isBuy ? "1" : "700000000000000000000",
            fee_amount: "2000000000000000000", stock_token: caller, asset_token: assetToken,
            price: "700000000000000000000", expires_at: 2000000000
        }, signature: `0x${"22".repeat(65)}`,
        required_approvals: [{ token_address: isBuy ? assetToken : caller, spender: config.router, amount: "700000000000000000000" }]
    } };
}

test("REST authentication signs exact query with an empty maker field and Base64 output", () => {
    const query = "ticker=AAPLs&exchange=0&is_buy=true&amount_in=1000";
    const headers = stoveAuthHeaders(query, "local-test-key", "local-test-secret", 1000);
    assert.deepEqual(headers, {
        "X-API-Key": "local-test-key", "X-API-Timestamp": "1000",
        "X-API-Signature": createHmac("sha256", "local-test-secret")
            .update(`GET|/api/v1/router/quote||1000|${query}`).digest("base64")
    });
    assert.deepEqual(stoveAuthHeaders(query), {});
    assert.throws(() => stoveAuthHeaders(query, "key"), /Configure both/);
});

test("quote conversion preserves exact signed amounts and gives a nonzero whole-share minimum", () => {
    const trade = quoteToTrade(payload(), { config, caller, isBuy: true, assetToken });
    assert.equal(trade.quote.amountIn, "1000000000000000000000");
    assert.equal(trade.quote.amountType, "stablecoin_in");
    assert.equal(trade.maxAmountIn, "1000000000000000000000");
    assert.equal(trade.requiredApprovalAmount, trade.quote.amountInUsed);
    assert.equal(trade.minAmountOut, "1");
    const sell = quoteToTrade(payload(false), { config, caller, isBuy: false, assetToken });
    assert.equal(sell.maxAmountIn, sell.quote.amountIn);
    assert.equal(sell.minAmountOut, "696500000000000000000");
});

test("stocktoken_in buy budgets use amountInUsed, which already includes the asset-denominated fee", () => {
    const response = payload();
    Object.assign(response.data.quote, { amount_type: "stocktoken_in", amount_in: "1000000000000000000",
        amount_in_used: "383971414242728050452", amount_out: "1000000000000000000",
        fee_amount: "2031093279839518484", price: "381940320962888531968" });
    response.data.required_approvals[0].amount = "383971414242728050452";
    const signed = structuredClone(response.data.quote);
    const trade = quoteToTrade(response, { config, caller, isBuy: true, assetToken });
    assert.equal(trade.maxAmountIn, "383971414242728050452");
    assert.equal(trade.quote.amountIn, "1000000000000000000");
    assert.equal(trade.quote.feeAmount, "2031093279839518484");
    assert.deepEqual(response.data.quote, signed);
    response.data.required_approvals[0].amount = "383971414242728050453";
    assert.throws(() => quoteToTrade(response, { config, caller, isBuy: true, assetToken }), /single-input budget/);
});

test("quotes reject wrong chain, direction, budget, signature and additional fee approvals", () => {
    for (const [field, value] of Object.entries({ chain_id: 56, is_buy: false, ticker: "TSLA", exchange: 1, amount_in: Number.MAX_SAFE_INTEGER + 1,
        amount_in_used: "999999999999999999999999999999", amount_out: "0", quote_id: "0x00" })) {
        const raw = payload(); raw.data.quote[field] = value;
        assert.throws(() => quoteToTrade(raw, { config, caller, isBuy: true, assetToken }));
    }
    const invalid = payload(); invalid.data.signature = "0x00";
    assert.throws(() => quoteToTrade(invalid, { config, caller, isBuy: true, assetToken }), /signed quote/);
    assert.throws(() => quoteToTrade(payload(), { config, caller, isBuy: true, assetToken: "0x0000000000000000000000000000000000000004" }), /differs/);
    for (const [field, value] of Object.entries({ spender: caller, token_address: caller, amount: "999999999999999999999999999999" })) {
        const raw = payload(); raw.data.required_approvals[0][field] = value;
        assert.throws(() => quoteToTrade(raw, { config, caller, isBuy: true, assetToken }), /single-input budget/);
    }
});

test("API requests only the chain default settlement asset in both directions and surfaces quote failure", async () => {
    const requests = [];
    const request = async url => {
        const asset = url.searchParams.get("asset"), isBuy = url.searchParams.get("is_buy") === "true";
        requests.push([asset, isBuy]);
        const raw = payload(isBuy);
        Object.assign(raw.data.quote, { asset_token: asset, amount_out: isBuy ? "5" : "90",
            amount_in: isBuy ? "100" : "1", amount_in_used: isBuy ? "100" : "1", fee_amount: "0" });
        raw.data.required_approvals[0].token_address = isBuy ? asset : caller;
        raw.data.required_approvals[0].amount = isBuy ? "100" : "1";
        return { ok: true, status: 200, json: async () => raw };
    };
    const fixture = await createStoveForkFixture({ config, caller, env: {}, request });
    assert.equal(fixture.trades.length, 2);
    assert.deepEqual(requests, [[assetToken, true], [assetToken, false]]);
    const failed = async () => ({ ok: false, status: 400, json: async () => ({ code: 1004 }) });
    await assert.rejects(() => createStoveForkFixture({ config, caller, env: {}, request: failed }), /0002 buy quote failed: HTTP 400, API code 1004/);
});

test("authenticated Cook funding buys an exact 18-decimal share quantity without changing signed fields", async () => {
    const stockAmount = 25n * 10n ** 17n;
    const env = { STOVE_API_KEY: "offline-test-key", STOVE_API_SECRET: "offline-test-secret" };
    let calls = 0;
    const response = payload();
    response.data.quote.amount_out = stockAmount.toString();
    const signedQuote = structuredClone(response.data.quote);
    const request = async (url, options) => {
        calls++;
        assert.equal(url.searchParams.get("amount_type"), "stocktoken");
        assert.equal(url.searchParams.get("amount_in"), "2.5");
        assert.equal(url.searchParams.get("is_buy"), "true");
        assert.equal(url.searchParams.get("asset"), assetToken);
        assert.equal(url.searchParams.get("chain_id"), "97");
        assert.deepEqual(options.headers, stoveAuthHeaders(url.searchParams.toString(), env.STOVE_API_KEY,
            env.STOVE_API_SECRET, Number(options.headers["X-API-Timestamp"])));
        assert.equal(options.redirect, "error");
        return { ok: true, status: 200, json: async () => response };
    };
    const result = await createStoveBuyTrade({ config, caller, stockAmount, env, request });
    assert.equal(calls, 1);
    assert.equal(result.authenticatedQuotes, true);
    assert.equal(result.trade.minAmountOut, stockAmount.toString());
    assert.equal(result.trade.quote.amountIn, signedQuote.amount_in);
    assert.equal(result.trade.quote.amountOut, signedQuote.amount_out);
    assert.equal(result.trade.signature, response.data.signature);
    assert.deepEqual(response.data.quote, signedQuote);
    response.data.quote.amount_out = (stockAmount - 1n).toString();
    await assert.rejects(createStoveBuyTrade({ config, caller, stockAmount, env, request }), /cannot fund/);
});

test("Cook funding forbids anonymous quotes, invalid amounts and raw network error leakage", async () => {
    let calls = 0;
    const request = async () => { calls++; throw new Error("https://secret.invalid/token raw-signature-secret"); };
    for (const env of [{}, { STOVE_API_KEY: "key" }, { STOVE_API_SECRET: "secret" }]) {
        await assert.rejects(createStoveBuyTrade({ config, caller, stockAmount: 1n, env, request }), /required/);
    }
    for (const stockAmount of [0n, -1n, 1, 1n << 256n]) {
        await assert.rejects(createStoveBuyTrade({ config, caller, stockAmount, env: {}, request }), /uint256/);
    }
    assert.equal(calls, 0);
    await assert.rejects(createStoveBuyTrade({ config, caller, stockAmount: 1n,
        env: { STOVE_API_KEY: "key", STOVE_API_SECRET: "secret" }, request }), error => {
        assert.match(error.message, /quote request failed/);
        assert.doesNotMatch(error.message, /secret.invalid|raw-signature/);
        return true;
    });
});

test("dual-asset Cook quotes request 1.25 shares per configured token and bind each exact settlement asset", async () => {
    const additionalAssetToken = "0x0000000000000000000000000000000000000004";
    const dualConfig = { ...config, additionalAssetToken };
    const env = { STOVE_API_KEY: "offline-key", STOVE_API_SECRET: "offline-secret" };
    const requested = [];
    const request = async (url, options) => {
        const asset = url.searchParams.get("asset");
        requested.push(asset);
        assert.equal(url.searchParams.get("amount_in"), "1.25");
        assert.equal(url.searchParams.get("amount_type"), "stocktoken");
        assert.deepEqual(options.headers, stoveAuthHeaders(url.searchParams.toString(), env.STOVE_API_KEY,
            env.STOVE_API_SECRET, Number(options.headers["X-API-Timestamp"])));
        const response = payload();
        response.data.quote.asset_token = asset;
        response.data.quote.amount_out = "1250000000000000000";
        response.data.required_approvals[0].token_address = asset;
        return { ok: true, status: 200, json: async () => response };
    };
    for (const asset of [assetToken, additionalAssetToken]) {
        const { trade } = await createStoveBuyTrade({ config: dualConfig, caller, assetToken: asset,
            stockAmount: 125n * 10n ** 16n, env, request });
        assert.equal(trade.quote.assetToken, asset);
        assert.equal(trade.quote.stockToken, caller);
        assert.equal(trade.minAmountOut, "1250000000000000000");
    }
    assert.deepEqual(requested, [assetToken, additionalAssetToken]);
    await assert.rejects(createStoveBuyTrade({ config: dualConfig, caller, assetToken: caller,
        stockAmount: 1n, env, request }), /configured settlement assets/);
    assert.equal(requested.length, 2, "unknown settlement assets must fail before sending an API request");
    const wrongResponse = async () => ({ ok: true, status: 200, json: async () => payload() });
    await assert.rejects(createStoveBuyTrade({ config: dualConfig, caller, assetToken: additionalAssetToken,
        stockAmount: 1n, env, request: wrongResponse }), /asset differs/);
});

test("USDC API refusal preserves safe HTTP/API codes without rewriting a USDT quote", async () => {
    const additionalAssetToken = "0x0000000000000000000000000000000000000004";
    let calls = 0;
    const request = async url => {
        calls++;
        assert.equal(url.searchParams.get("asset"), additionalAssetToken);
        return { ok: false, status: 400, json: async () => ({ code: 1004,
            message: `asset ${additionalAssetToken} does not match default asset ${assetToken} for chain 97; https://private.invalid offline-key offline-secret 0x${"ab".repeat(65)}`,
            data: payload().data }) };
    };
    await assert.rejects(createStoveBuyTrade({ config: { ...config, additionalAssetToken }, caller,
        stockAmount: 125n * 10n ** 16n, assetToken: additionalAssetToken,
        env: { STOVE_API_KEY: "offline-key", STOVE_API_SECRET: "offline-secret" }, request }), error => {
        assert.equal(error.httpStatus, 400);
        assert.equal(error.apiCode, 1004);
        assert.match(error.message, /does not match default asset/);
        assert.doesNotMatch(error.message, /private.invalid|offline-key|offline-secret|abababab/);
        assert.ok(error.apiMessage.length <= 300);
        return true;
    });
    assert.equal(calls, 1, "USDC failure must not fall back to a USDT request");
});

test("quote API errors retain lot-size reasons and redact every credential-like environment value", async () => {
    const reason = "ShareToken quantity 1250000000000000000 is not a whole ShareToken (lot size: 1)";
    const env = { STOVE_API_KEY: "offline-api-key", STOVE_API_SECRET: "offline-api-secret",
        APP_TOKEN: "offline-app-token", DB_PASSWORD: "offline-db-password", CUSTOM_KEY_ID: "offline-key-id" };
    const request = async () => ({ ok: false, status: 400, json: async () => ({ code: 17010012,
        message: `${reason}; ${Object.values(env).join(" ")} https://private.invalid/path 0x${"fe".repeat(65)} ${"x".repeat(400)}` }) });
    await assert.rejects(createStoveBuyTrade({ config, caller, stockAmount: 125n * 10n ** 16n, env, request }), error => {
        assert.equal(error.httpStatus, 400);
        assert.equal(error.apiCode, 17010012);
        assert.ok(error.message.includes(reason));
        assert.ok(error.apiMessage.length <= 300);
        for (const secret of Object.values(env)) assert.ok(!error.message.includes(secret));
        assert.doesNotMatch(error.message, /private.invalid|fefefefe/);
        return true;
    });
});

test("API errors redact actual credentials under custom environment names and the request HMAC", async () => {
    const env = { STOVE_AUTH_ID: "offline-custom-auth-id", STOVE_CREDENTIAL: "offline-custom-credential" };
    const customConfig = { ...config, quoteApi: { ...config.quoteApi,
        apiKeyEnv: "STOVE_AUTH_ID", apiSecretEnv: "STOVE_CREDENTIAL" } };
    let requestSignature;
    const request = async (_url, options) => {
        requestSignature = options.headers["X-API-Signature"];
        return { ok: false, status: 401, json: async () => ({ code: 1001,
            message: `Invalid credentials: ${env.STOVE_AUTH_ID}; ${env.STOVE_CREDENTIAL}; ${requestSignature}` }) };
    };
    await assert.rejects(createStoveBuyTrade({ config: customConfig, caller, stockAmount: 10n ** 18n, env, request }), error => {
        assert.match(error.message, /Invalid credentials/);
        for (const secret of [...Object.values(env), requestSignature]) {
            assert.ok(!error.message.includes(secret));
            assert.ok(!error.apiMessage.includes(secret));
        }
        assert.match(error.apiMessage, /\[redacted\]/);
        return true;
    });
});
