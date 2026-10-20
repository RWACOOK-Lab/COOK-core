#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Contract, ContractFactory, JsonRpcProvider, NonceManager, Transaction, Wallet, keccak256 } from "ethers";

import { deployCook, normalizeConfig } from "./deploy-cook.mjs";
import { deployConfiguredNetwork } from "../script/deploy-core.mjs";
import { ensureStoveGateway } from "./stove-gateway.mjs";

const rpcUrl = process.env.COOK_ANVIL_URL ?? "http://127.0.0.1:8545";
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(rpcUrl)) {
    throw new Error("COOK_ANVIL_URL must point to localhost");
}
const privateKey =
    process.env.COOK_ANVIL_TEST_KEY ??
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const provider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 });
const wallet = new Wallet(privateKey, provider);
const artifact = JSON.parse(
    await readFile("out/PoolManager.sol/PoolManager.json", "utf8")
);
const poolManagerFactory = new ContractFactory(
    artifact.abi,
    artifact.bytecode.object,
    wallet
);
const poolManager = await poolManagerFactory.deploy(wallet.address);
await poolManager.waitForDeployment();
const poolManagerAddress = await poolManager.getAddress();
const runtimeHash = keccak256(await provider.getCode(poolManagerAddress));

const raw = {
    schemaVersion: 2,
    network: "anvil-smoke",
    chainId: 31337,
    rpcUrlEnv: "COOK_ANVIL_URL",
    privateKeyEnv: "COOK_ANVIL_TEST_KEY",
    poolManager: poolManagerAddress,
    poolManagerRuntimeHash: runtimeHash,
    deployTestAssets: true,
    nativeIssuanceFee: "10000000000000000",
    issuanceFeeRecipient: wallet.address,
    tradeFeeRecipient: wallet.address,
    confirmations: 1,
    output: `deployments/anvil-smoke-${process.pid}.json`
};
const config = normalizeConfig(raw, {
    COOK_ANVIL_URL: rpcUrl,
    COOK_ANVIL_TEST_KEY: privateKey
});
const result = await deployCook(config, { build: false });
if (result.status !== "complete") throw new Error("Anvil deployment did not complete");
const transactionCount = result.transactions.length;
const resumed = await deployCook(config, { build: false });
if (
    resumed.status !== "complete" ||
    resumed.transactions.length !== transactionCount ||
    JSON.stringify(resumed.system) !== JSON.stringify(result.system)
) {
    throw new Error("Anvil deployment resume was not idempotent");
}

const factoryArtifact = JSON.parse(await readFile("out/CookFactory.sol/CookFactory.json", "utf8"));
const factory = new Contract(result.system.factory, factoryArtifact.abi, new NonceManager(wallet));
const pairedAsset = result.contracts.mockSPCX18.address;
const params = {
    pairedAsset,
    name: "COOK Anvil Smoke",
    symbol: "COOKSMOKE",
    initialSupply: 21_000_000n * 10n ** 18n,
    initialFdv: 100n * 10n ** 18n,
    tradeFeeBps: 200,
    holderWeight: 30,
    buybackWeight: 20,
    devWeight: 10,
    devRecipient: wallet.address,
    minimumInitialSqrtPriceX96: 4_295_128_740n,
    maximumInitialSqrtPriceX96: 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341n,
    maximumTail: 1_000_000_000_000n
};
const predictedToken = await factory.predictTokenAddress(wallet.address, params);
await factory.previewCreation(params);
const createTransaction = await factory.createMarket(params, {
    value: config.nativeIssuanceFee
});
const createReceipt = await createTransaction.wait();
if (createReceipt.status !== 1 || !(await factory.isCookToken(predictedToken))) {
    throw new Error("Anvil market lifecycle smoke failed");
}
console.log(`COOK market created: ${predictedToken}`);

const rotatedRecipients = {
    issuanceFeeRecipient: "0x0000000000000000000000000000000000000003",
    tradeFeeRecipient: "0x0000000000000000000000000000000000000004"
};
await (await factory.setIssuanceFeeRecipient(rotatedRecipients.issuanceFeeRecipient)).wait();
await (await factory.setTradeFeeRecipient(rotatedRecipients.tradeFeeRecipient)).wait();
const resumedAfterTransfer = await deployCook(config, { build: false });
if (
    resumedAfterTransfer.transactions.length !== transactionCount ||
    JSON.stringify(resumedAfterTransfer.currentFeeRecipients) !== JSON.stringify(rotatedRecipients) ||
    resumedAfterTransfer.config.issuanceFeeRecipient !== wallet.address ||
    resumedAfterTransfer.config.tradeFeeRecipient !== wallet.address
) {
    throw new Error("completed deployment resume did not preserve initialization and read current recipients");
}
console.log("COOK deployment resumed after independent fee recipient transfers");

// Gateway deployment and trade accounting are independent of COOK markets.
const mockSigner = new NonceManager(new Wallet(privateKey, provider));
async function deployMock(name, args) {
    const mockArtifact = JSON.parse(await readFile(`out/${name}.sol/${name}.json`, "utf8"));
    const mock = await new ContractFactory(mockArtifact.abi, mockArtifact.bytecode.object, mockSigner).deploy(...args);
    await mock.waitForDeployment();
    return mock;
}
const stable = await deployMock("MockERC20", ["USD", 6]);
const secondStable = await deployMock("MockERC20", ["USD18", 18]);
const stock = await deployMock("MockERC20", ["STOCK", 18]);
const router = await deployMock("MockStoveRouter", [wallet.address]);
const stoveGateway = {
    enabled: true, router: await router.getAddress(),
    initialAssetToken: await stable.getAddress(), owner: wallet.address
};
const appendedConfig = normalizeConfig({ ...raw, stoveGateway }, {
    COOK_ANVIL_URL: rpcUrl, COOK_ANVIL_TEST_KEY: privateKey
});
// Lose the broadcast response after Anvil accepts it. Resume must recover the
// saved transaction instead of creating another Gateway or redeploying Core.
const interruptedProvider = new Proxy(provider, {
    get(target, key) {
        if (key === "broadcastTransaction") return async (signed) => {
            await target.broadcastTransaction(signed);
            throw new Error("simulated lost Gateway broadcast response");
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    }
});
await assert.rejects(() => deployCook(appendedConfig, { build: false, provider: interruptedProvider }), /simulated lost/);
const appended = await deployCook(appendedConfig, { build: false, provider });
assert.deepEqual(appended.system, result.system);
assert.equal(appended.transactions.length, transactionCount + 1);
const gatewayNonce = await provider.getTransactionCount(wallet.address, "latest");
const gatewayResumed = await deployCook(appendedConfig, { build: false, provider });
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), gatewayNonce);
assert.equal(gatewayResumed.contracts.stoveGateway.address, appended.contracts.stoveGateway.address);

const gatewayArtifact = JSON.parse(await readFile("out/CookStoveGateway.sol/CookStoveGateway.json", "utf8"));
mockSigner.reset();
const gateway = new Contract(appended.contracts.stoveGateway.address, gatewayArtifact.abi, mockSigner);
assert.equal(await gateway.isSupportedAsset(await stable.getAddress()), true);
assert.equal(await gateway.isSupportedAsset(await secondStable.getAddress()), false);
await (await gateway.setAssetSupported(await secondStable.getAddress(), true)).wait();
const quoteTypes = { Quote: [
    ["quoteId", "bytes32"], ["ticker", "string"], ["exchange", "uint16"], ["isBuy", "bool"],
    ["chainId", "uint256"], ["amountType", "string"], ["amountIn", "uint256"], ["amountInUsed", "uint256"],
    ["amountOut", "uint256"], ["feeAmount", "uint256"], ["stockToken", "address"], ["assetToken", "address"],
    ["price", "uint256"], ["expiresAt", "uint256"]
].map(([name, type]) => ({ name, type })) };
const domain = { name: "StoveRouter", version: "1", chainId: 31337, verifyingContract: await router.getAddress() };
const stableAssets = [stable, secondStable];
for (const [index, asset] of stableAssets.entries()) {
    const scale = 10n ** BigInt(await asset.decimals());
    const other = stableAssets[1 - index];
    const otherBalances = async () => Promise.all([
        other.balanceOf(wallet.address), other.balanceOf(await gateway.getAddress()),
        other.allowance(await gateway.getAddress(), await router.getAddress())
    ]);
    const beforeOther = await otherBalances();
    await (await asset.mint(wallet.address, 10n * scale)).wait();
    await (await asset.approve(await gateway.getAddress(), 10n * scale)).wait();
    const quote = {
        quoteId: `0x${(index * 2 + 1).toString(16).padStart(64, "0")}`,
        ticker: "STOCK", exchange: 1, isBuy: true, chainId: 31337, amountType: "exactIn",
        amountIn: 8n * scale, amountInUsed: 8n * scale, amountOut: 2n * 10n ** 18n,
        feeAmount: scale / 10n, stockToken: await stock.getAddress(), assetToken: await asset.getAddress(),
        price: 1n, expiresAt: (await provider.getBlock("latest")).timestamp + 3600
    };
    await (await gateway.trade(quote, await wallet.signTypedData(domain, quoteTypes, quote), 10n * scale, quote.amountOut)).wait();
    assert.equal(await asset.balanceOf(wallet.address), 19n * scale / 10n);
    assert.equal(await stock.balanceOf(wallet.address), quote.amountOut);
    assert.equal(await asset.allowance(await gateway.getAddress(), await router.getAddress()), 0n);
    assert.deepEqual(await otherBalances(), beforeOther);
    await (await stock.approve(await gateway.getAddress(), quote.amountOut)).wait();
    const sellQuote = { ...quote, quoteId: `0x${(index * 2 + 2).toString(16).padStart(64, "0")}`,
        isBuy: false, amountIn: quote.amountOut, amountInUsed: quote.amountOut, amountOut: 79n * scale / 10n, feeAmount: 0n };
    await (await gateway.trade(sellQuote, await wallet.signTypedData(domain, quoteTypes, sellQuote), sellQuote.amountIn, sellQuote.amountOut)).wait();
    assert.equal(await asset.balanceOf(wallet.address), 98n * scale / 10n);
    assert.equal(await stock.balanceOf(wallet.address), 0n);
    assert.equal(await asset.balanceOf(await gateway.getAddress()), 0n);
    assert.equal(await stock.balanceOf(await gateway.getAddress()), 0n);
    assert.equal(await stock.allowance(await gateway.getAddress(), await router.getAddress()), 0n);
    assert.deepEqual(await otherBalances(), beforeOther);
    await (await gateway.setAssetSupported(await asset.getAddress(), false)).wait();
    assert.equal(await gateway.isSupportedAsset(await asset.getAddress()), false);
    for (const [removedQuote, maximum] of [[quote, 10n * scale], [sellQuote, sellQuote.amountIn]]) {
        const signature = await wallet.signTypedData(domain, quoteTypes, removedQuote);
        await assert.rejects(() => gateway.trade.staticCall(removedQuote, signature, maximum, removedQuote.amountOut),
            error => error.data?.startsWith(gateway.interface.getError("UnsupportedAsset").selector));
    }
    const afterRemoval = await deployCook(appendedConfig, { build: false, provider });
    assert.equal(afterRemoval.contracts.stoveGateway.initialAssetSupported, index !== 0);
    assert.equal(await gateway.isSupportedAsset(await asset.getAddress()), false, "resume must not change the allowlist");
    await (await gateway.setAssetSupported(await asset.getAddress(), true)).wait();
}
await (await gateway.pause()).wait();
await (await gateway.transferOwnership(rotatedRecipients.issuanceFeeRecipient)).wait();
const pausedResume = await deployCook(appendedConfig, { build: false, provider });
assert.equal(pausedResume.contracts.stoveGateway.owner, rotatedRecipients.issuanceFeeRecipient);
assert.equal(pausedResume.contracts.stoveGateway.paused, true);
console.log("Stove Gateway appended independently: allowlist updates, removed buy/sell rejection, isolated balances, lost response recovery and owner transfer verified");

const jointDirectory = `deployments/anvil-joint-${process.pid}`;
await mkdir(jointDirectory, { recursive: true });
const finalGatewayOwner = Wallet.createRandom().connect(provider);
mockSigner.reset();
await (await mockSigner.sendTransaction({ to: finalGatewayOwner.address, value: 10n ** 17n })).wait();
const gatewayWithSecondAsset = { ...stoveGateway, additionalAssetToken: await secondStable.getAddress(), owner: finalGatewayOwner.address };

// Each initialization step must survive a lost response without completing early
// or issuing another transaction. These fault proxies still target only this Anvil.
const initializationFile = `${jointDirectory}/gateway-initialization.json`;
const initializationContext = {
    config: { privateKey, chainId: 31337n, confirmations: 1, stoveGateway: gatewayWithSecondAsset },
    provider, state: { contracts: {}, transactions: [] }
};
const saveInitialization = () => writeFile(initializationFile, JSON.stringify(initializationContext.state));
const initializeGateway = rpc => ensureStoveGateway({ ...initializationContext, provider: rpc }, gatewayArtifact, saveInitialization);
const withFaults = overrides => new Proxy(provider, {
    get(target, key) {
        if (Object.hasOwn(overrides, key)) return overrides[key];
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    }
});
const addAssetSelector = gateway.interface.getFunction("setAssetSupported").selector;
const transferOwnerSelector = gateway.interface.getFunction("transferOwnership").selector;
const nonceBeforeInitialization = await provider.getTransactionCount(wallet.address, "latest");
let lostSignedInitialization;
await assert.rejects(initializeGateway(withFaults({ broadcastTransaction: async signed => {
    const sent = await provider.broadcastTransaction(signed);
    if (Transaction.from(signed).data.startsWith(addAssetSelector)) {
        lostSignedInitialization = signed;
        throw new Error("simulated lost additional-asset response");
    }
    return sent;
} })), /simulated lost additional-asset response/);
initializationContext.state = JSON.parse(await readFile(initializationFile, "utf8"));
assert.ok(!JSON.stringify(initializationContext.state).includes(lostSignedInitialization));
let initializing = initializationContext.state.contracts.stoveGateway;
assert.notEqual(initializing.status, "confirmed");
assert.equal(initializing.constructorOwner, wallet.address);
assert.equal(initializing.assetSupportTransaction.status, "submitted");
const initializingGateway = new Contract(initializing.address, gatewayArtifact.abi, provider);
assert.equal(await initializingGateway.isSupportedAsset(gatewayWithSecondAsset.initialAssetToken), true);
assert.equal(await initializingGateway.isSupportedAsset(gatewayWithSecondAsset.additionalAssetToken), true);
assert.equal(await initializingGateway.owner(), wallet.address);
const nonceAfterAssetSubmission = await provider.getTransactionCount(wallet.address, "latest");
await assert.rejects(initializeGateway(withFaults({ waitForTransaction: async (...args) =>
    args[0] === initializing.assetSupportTransaction.transactionHash ? null : provider.waitForTransaction(...args)
})), /not confirmed/);
assert.notEqual(initializing.status, "confirmed");
assert.equal(initializing.assetSupportTransaction.status, "submitted");
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), nonceAfterAssetSubmission);
await assert.rejects(initializeGateway(withFaults({ waitForTransaction: async (...args) => {
    const receipt = await provider.waitForTransaction(...args);
    return args[0] === initializing.assetSupportTransaction.transactionHash ? { ...receipt, status: 0 } : receipt;
} })), /reverted/);
assert.notEqual(initializing.status, "confirmed");
assert.equal(initializing.assetSupportTransaction.status, "submitted");

// Fail before acceptance, then fail after acceptance on retry. Recovery must
// reconstruct the same ownership transaction from its saved unsigned request.
await assert.rejects(initializeGateway(withFaults({ broadcastTransaction: async signed => {
    if (Transaction.from(signed).data.startsWith(transferOwnerSelector)) throw new Error("simulated dropped ownership broadcast");
    return provider.broadcastTransaction(signed);
} })), /simulated dropped ownership broadcast/);
initializing = initializationContext.state.contracts.stoveGateway;
assert.equal(initializing.assetSupportTransaction.status, "confirmed");
assert.equal(initializing.ownershipTransferTransaction.status, "submitted");
assert.notEqual(initializing.status, "confirmed");
assert.equal(await initializingGateway.owner(), wallet.address);
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), nonceAfterAssetSubmission);
const savedOwnershipHash = initializing.ownershipTransferTransaction.transactionHash;
await assert.rejects(initializeGateway(withFaults({ broadcastTransaction: async signed => {
    const sent = await provider.broadcastTransaction(signed);
    if (Transaction.from(signed).data.startsWith(transferOwnerSelector)) {
        assert.equal(sent.hash, savedOwnershipHash);
        throw new Error("simulated lost ownership response");
    }
    return sent;
} })), /simulated lost ownership response/);
assert.notEqual(initializing.status, "confirmed");
const initialized = await initializeGateway(provider);
assert.equal(initialized.status, "confirmed");
assert.equal(initialized.assetSupportTransaction.status, "confirmed");
assert.equal(initialized.ownershipTransferTransaction.status, "confirmed");
assert.equal(initialized.owner, finalGatewayOwner.address);
assert.equal(initialized.initialAssetSupported, true);
assert.equal(initialized.additionalAssetSupported, true);
const initializedNonce = await provider.getTransactionCount(wallet.address, "latest");
assert.equal(initializedNonce, nonceBeforeInitialization + 3);
await initializeGateway(provider);
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), initializedNonce);
assert.equal(initializationContext.state.transactions.length, 3);
console.log("Gateway second-asset initialization: temporary deployer owner, pending/reverted receipts, lost responses, retry and final owner verified");

const jointConfigPath = `${jointDirectory}/config.yaml`;
await writeFile(jointConfigPath, JSON.stringify({
    schemaVersion: 2, chainId: 31337, rpcUrlEnv: "COOK_ANVIL_URL", deployerPrivateKeyEnv: "COOK_ANVIL_TEST_KEY",
    confirmations: 1, rpcTimeoutMs: 30000, output: `${jointDirectory}/deployment.json`,
    v4: { poolManager: poolManagerAddress, poolManagerRuntimeHash: runtimeHash },
    initialization: { issuanceFeeRecipient: wallet.address, tradeFeeRecipient: wallet.address, nativeIssuanceFee: "0.01" },
    stoveGateway: gatewayWithSecondAsset
}));
const joint = await deployConfiguredNetwork({ configPath: jointConfigPath, build: false });
assert.equal(joint.report.verification.stoveGatewayBindingsMatched, true);
assert.equal(joint.report.contracts.stoveGateway.router, stoveGateway.router);
assert.equal(joint.report.contracts.stoveGateway.initialAssetToken, stoveGateway.initialAssetToken);
assert.equal(joint.report.contracts.stoveGateway.initialAssetSupported, true);
assert.equal(joint.report.configuration.stoveGateway.additionalAssetToken, gatewayWithSecondAsset.additionalAssetToken);
assert.equal(joint.report.contracts.stoveGateway.additionalAssetToken, gatewayWithSecondAsset.additionalAssetToken);
assert.equal(joint.report.contracts.stoveGateway.additionalAssetSupported, true);
assert.equal(joint.report.contracts.stoveGateway.owner, finalGatewayOwner.address);
assert.ok(Number.isSafeInteger(joint.report.contracts.stoveGateway.deployedAtBlock));
const jointNonce = await provider.getTransactionCount(wallet.address, "latest");
const jointResume = await deployConfiguredNetwork({ configPath: jointConfigPath, build: false });
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), jointNonce);
assert.deepEqual(jointResume.report.contracts, joint.report.contracts);
const jointGateway = new Contract(joint.report.contracts.stoveGateway.address, gatewayArtifact.abi, new NonceManager(finalGatewayOwner));
await (await jointGateway.setAssetSupported(stoveGateway.initialAssetToken, false)).wait();
const afterRemovalNonce = await provider.getTransactionCount(wallet.address, "latest");
const jointAfterRemoval = await deployConfiguredNetwork({ configPath: jointConfigPath, build: false });
assert.equal(await provider.getTransactionCount(wallet.address, "latest"), afterRemovalNonce);
assert.equal(jointAfterRemoval.report.contracts.stoveGateway.initialAssetSupported, false);
assert.equal(jointAfterRemoval.report.configuration.stoveGateway.initialAssetToken, stoveGateway.initialAssetToken);
console.log("Core + independent Stove Gateway joint YAML deployment and report resume verified");
await provider.destroy();
