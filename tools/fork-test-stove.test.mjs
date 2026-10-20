import assert from "node:assert/strict";
import test from "node:test";
import { assertLocalStoveFork, forkRegistrationConfig, planStovePurchases, prepareStoveAssets, verifyStovePurchase } from "./fork-test-stove.mjs";
import { normalizeDeploymentConfig, readDeploymentConfig } from "../script/deploy-core.mjs";

const caller = "0x0000000000000000000000000000000000000001";
const gateway = "0x0000000000000000000000000000000000000002";
const stockToken = "0x0000000000000000000000000000000000000003";
const assetToken = "0x0000000000000000000000000000000000000004";
const router = "0x0000000000000000000000000000000000000005";

test("Stove funding requires localhost, chain 97 and a consistent real Anvil fork", async () => {
    const hash = `0x${"11".repeat(32)}`;
    const meta = { instanceId: "owned-fork", forkedNetwork: { chainId: 97, forkBlockNumber: 100, forkBlockHash: hash } };
    const provider = {
        _getConnection: () => ({ url: "http://127.0.0.1:8557" }),
        getNetwork: async () => ({ chainId: 97n }), send: async () => meta,
        getBlock: async number => { assert.equal(number, 100); return { hash }; }
    };
    assert.equal((await assertLocalStoveFork(provider, "owned-fork")).rpcUrl, "http://127.0.0.1:8557");
    for (const url of ["https://public.invalid", "http://localhost.evil.invalid", "http://user:secret@localhost:8557", "http://localhost:8557/?token=secret"]) {
        await assert.rejects(assertLocalStoveFork({ ...provider, _getConnection: () => ({ url }) }), /non-local/);
    }
    await assert.rejects(assertLocalStoveFork({ ...provider, getNetwork: async () => ({ chainId: 56n }) }), /chain ID 97/);
    await assert.rejects(assertLocalStoveFork({ ...provider, send: async () => ({ instanceId: "plain-anvil" }) }), /Anvil BSC Testnet fork/);
    await assert.rejects(assertLocalStoveFork({ ...provider, getBlock: async () => ({ hash: `0x${"22".repeat(32)}` }) }), /hash mismatch/);
    await assert.rejects(assertLocalStoveFork(provider, "another-fork"), /instance changed/);
});

test("registration starts with a fresh run-local list and preserves the template", () => {
    const template = { assets: [stockToken], confirmations: 9, rpcUrlEnv: "PUBLIC_RPC", tokensApiMaxAttempts: 2 };
    const original = structuredClone(template);
    const config = { chainId: 97, privateKeyEnv: "FORK_DEPLOYER_KEY", stoveGateway: { enabled: true } };
    const result = forkRegistrationConfig(template, config, { contracts: { assetRegistry: { address: gateway } } });
    assert.deepEqual(template, original);
    assert.deepEqual(result.assets, []);
    assert.equal(result.rpcUrlEnv, "T02_LOCAL_RPC_URL");
    assert.equal(result.adminPrivateKeyEnv, "FORK_DEPLOYER_KEY");
    assert.equal(result.assetRegistry, gateway);
    assert.equal(result.tokensApiUrlEnv, "STOVE_TOKENS_API_URL");
    assert.equal(result.tokensApiMaxAttempts, 2);
    assert.equal(result.confirmations, 1);
    assert.throws(() => forkRegistrationConfig(template, { ...config, chainId: 56 }, {}), /chain 97/);
});

test("registration accepts the actual normalized deployment config with bigint chain ID", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const { deployConfig } = normalizeDeploymentConfig(raw, {
        [raw.rpcUrlEnv]: "https://offline-rpc.invalid", [raw.deployerPrivateKeyEnv]: `0x${"11".repeat(32)}`
    });
    assert.equal(deployConfig.chainId, 97n);
    const registration = forkRegistrationConfig({ assets: [stockToken] }, deployConfig,
        { contracts: { assetRegistry: { address: gateway } } });
    assert.equal(registration.chainId, 97);
    assert.equal(registration.adminPrivateKeyEnv, deployConfig.privateKeyEnv);
    assert.deepEqual(registration.assets, []);
});

test("real share acquisition reconciles actual balances, refund, event and cleared allowances", () => {
    const quote = { quoteId: `0x${"11".repeat(32)}`, stockToken, assetToken, amountOut: "50" };
    const before = { userAsset: 1000n, userStock: 7n, gatewayAsset: 10n, gatewayStock: 3n };
    const after = { userAsset: 920n, userStock: 57n, gatewayAsset: 10n, gatewayStock: 3n,
        routerAllowance: 0n, userAllowance: 0n, quoteUsed: true };
    const event = { ...quote, caller, isBuy: true, inputToken: assetToken, outputToken: stockToken,
        amountInSpent: 80n, amountOutReceived: 50n, amountRefunded: 20n };
    const input = { before, after, event, budget: 100n, requiredStockAmount: 50n, maximumStockAmount: 60n, caller, gateway, router, quote };
    assert.deepEqual(verifyStovePurchase(input), { amountInSpent: "80", amountOutReceived: "50", refund: "20",
        requiredStockAmount: "50", maximumStockAmount: "60",
        gateway, router, routerAllowanceAfter: "0", userAllowanceAfter: "0", quoteUsedAfter: true });
    for (const changes of [{ userAsset: 899n }, { userAsset: 1000n }, { userStock: 56n }, { userStock: 58n }, { userStock: 68n },
        { gatewayAsset: 9n }, { gatewayStock: 4n }, { routerAllowance: 1n }, { userAllowance: 1n }, { quoteUsed: false }]) {
        assert.throws(() => verifyStovePurchase({ ...input, after: { ...after, ...changes } }));
    }
    for (const changes of [{ amountRefunded: 19n }, { amountInSpent: 81n }, { amountOutReceived: 49n },
        { caller: gateway }, { stockToken: assetToken }, { isBuy: false }]) {
        assert.throws(() => verifyStovePurchase({ ...input, event: { ...event, ...changes } }), /event/);
    }
    assert.throws(() => verifyStovePurchase({ ...input, maximumStockAmount: 49n }), /maxStockAmount/);
    assert.throws(() => verifyStovePurchase({ ...input, quote: { ...quote, amountOut: "51" } }), /signed quote/);
    assert.doesNotThrow(() => verifyStovePurchase({ ...input, maximumStockAmount: 50n }));
});

test("stock funding over the configured or default three-share cap fails before RPC or registration", async () => {
    let rpcReads = 0;
    const provider = { _getConnection: () => { rpcReads++; throw new Error("must not touch RPC"); } };
    const args = { provider, requiredStockAmount: 3n * 10n ** 18n + 1n, settings: {} };
    await assert.rejects(prepareStoveAssets(args), /exceeds forkTest.maxStockAmount/);
    await assert.rejects(prepareStoveAssets({ ...args, requiredStockAmount: 25n * 10n ** 17n,
        settings: { maxStockAmount: "2.49" } }), /exceeds forkTest.maxStockAmount/);
    assert.equal(rpcReads, 0);
});

test("default stock funding only purchases with USDT, even when USDC is allowlisted", () => {
    const required = 2n * 10n ** 18n;
    const maximum = 3n * 10n ** 18n;
    const expected = [{ assetToken, symbol: "USDT", stockAmount: required }];
    assert.deepEqual(planStovePurchases({ initialAssetToken: assetToken, additionalAssetToken: router }, required, maximum), expected);
    assert.deepEqual(planStovePurchases({ initialAssetToken: assetToken }, required, maximum), expected);
});

test("explicit dual-asset funding splits shares with exact integer accounting", () => {
    const gatewayConfig = { initialAssetToken: assetToken, additionalAssetToken: router };
    const required = 25n * 10n ** 17n;
    const maximum = 3n * 10n ** 18n;
    const selection = ["initial", "additional"];
    assert.deepEqual(planStovePurchases(gatewayConfig, required, maximum, selection), [
        { assetToken, symbol: "USDT", stockAmount: 125n * 10n ** 16n },
        { assetToken: router, symbol: "USDC", stockAmount: 125n * 10n ** 16n }
    ]);
    const odd = planStovePurchases(gatewayConfig, required + 1n, maximum, selection);
    assert.equal(odd[0].stockAmount + odd[1].stockAmount, required + 1n);
    assert.equal(odd[1].stockAmount - odd[0].stockAmount, 1n);
    assert.throws(() => planStovePurchases(gatewayConfig, 1n, maximum, selection), /per selected/);
    assert.throws(() => planStovePurchases(gatewayConfig, maximum + 1n, maximum), /maxStockAmount/);
    assert.throws(() => planStovePurchases({ initialAssetToken: assetToken }, required, maximum, selection), /additionalAssetToken/);
    assert.throws(() => planStovePurchases({ ...gatewayConfig, additionalAssetToken: assetToken }, required, maximum, selection), /distinct/);
});

test("settlement selection is validated and each explicit mode keeps the full requested amount", () => {
    const gatewayConfig = { initialAssetToken: assetToken, additionalAssetToken: router };
    const required = 2n * 10n ** 18n;
    const maximum = 3n * 10n ** 18n;
    assert.deepEqual(planStovePurchases(gatewayConfig, required, maximum, ["initial", "additional"]), [
        { assetToken, symbol: "USDT", stockAmount: 10n ** 18n },
        { assetToken: router, symbol: "USDC", stockAmount: 10n ** 18n }
    ]);
    assert.deepEqual(planStovePurchases(gatewayConfig, required, maximum, ["initial"]), [
        { assetToken, symbol: "USDT", stockAmount: required }
    ]);
    assert.deepEqual(planStovePurchases(gatewayConfig, required, maximum, ["additional"]), [
        { assetToken: router, symbol: "USDC", stockAmount: required }
    ]);
    for (const invalid of [[], ["initial", "initial"], ["additional", "additional"], ["USDT"], "initial", ["initial", "additional", "initial"]]) {
        assert.throws(() => planStovePurchases(gatewayConfig, required, maximum, invalid), /purchaseAssets/);
    }
});
