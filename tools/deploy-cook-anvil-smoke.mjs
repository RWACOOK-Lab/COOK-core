#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { Contract, ContractFactory, JsonRpcProvider, NonceManager, Wallet, keccak256 } from "ethers";

import { deployCook, normalizeConfig } from "./deploy-cook.mjs";

const rpcUrl = process.env.COOK_ANVIL_URL ?? "http://127.0.0.1:8545";
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(rpcUrl)) {
    throw new Error("COOK_ANVIL_URL must point to localhost");
}
const privateKey =
    process.env.COOK_ANVIL_TEST_KEY ??
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const provider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true });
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
