import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import {
    AbiCoder, Contract, ContractFactory, MaxUint256,
    NonceManager, Wallet, keccak256, parseEther, toUtf8Bytes
} from "ethers";
import { stringify } from "yaml";

import { buildUniArtifacts, deployUni } from "../script/deploy-uni.mjs";
import { BufferedJsonRpcProvider } from "../script/buffered-json-rpc-provider.mjs";
import { deployCook, normalizeConfig } from "./deploy-cook.mjs";

// All keys and balances in this test are local to Anvil. Never load .env or use a public RPC.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const MIN_SQRT_PRICE = 4_295_128_740n;
const MAX_SQRT_PRICE = 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341n;
const MAX_UINT128 = (1n << 128n) - 1n;
const Q96 = 1n << 96n;
const ABI = AbiCoder.defaultAbiCoder();
const POOL_KEY_TYPE = "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const integrationSkip = ["anvil", "forge"].some(
    (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0
) ? "Foundry (Anvil and Forge) is not installed" : false;

async function artifact(file) {
    return JSON.parse(await readFile(file, "utf8"));
}

async function startAnvil(t) {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    const child = spawn("anvil", [
        "--host", "127.0.0.1", "--port", String(port),
        "--chain-id", "97", "--hardfork", "cancun", "--silent"
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const exited = once(child, "exit");
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    t.after(async () => {
        if (child.exitCode === null && !child.killed) child.kill();
        await exited;
    });
    await once(child, "spawn");
    const rpcUrl = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 100; attempt++) {
        if (child.exitCode !== null) throw new Error(`Anvil exited: ${stderr}`);
        try {
            const response = await fetch(rpcUrl, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })
            });
            if (Number((await response.json()).result) === 97) return rpcUrl;
        } catch {
            // Wait for the local listener to be ready.
        }
        await setTimeout(25);
    }
    throw new Error(`Anvil did not start: ${stderr}`);
}

// Same official Actions encoding as the existing T02 lifecycle: close both currency deltas.
function positionPlan(action, types, values, currencies) {
    return ABI.encode(["bytes", "bytes[]"], [
        `0x${action.toString(16).padStart(2, "0")}1212`,
        [ABI.encode(types, values), ...currencies.map((currency) => ABI.encode(["address"], [currency]))]
    ]);
}

function liquidityForAmounts(sqrtPrice, amount0, amount1) {
    // Full-range position with a 50% margin for the approximate tick conversion and rounding.
    const sqrtA = BigInt(Math.floor(Math.pow(1.0001, -887_220 / 2) * 2 ** 96));
    const sqrtB = BigInt(Math.floor(Math.pow(1.0001, 887_220 / 2) * 2 ** 96));
    const liquidity0 = amount0 * ((sqrtPrice * sqrtB) / Q96) / (sqrtB - sqrtPrice);
    const liquidity1 = amount1 * Q96 / (sqrtPrice - sqrtA);
    return (liquidity0 < liquidity1 ? liquidity0 : liquidity1) / 2n;
}

test("fresh chain 97 V4 deployment supports Cook creation, trading, LP NFTs and all revenue paths", {
    skip: integrationSkip,
    timeout: 180_000
}, async (t) => {
    const proxyNames = ["no_proxy", "NO_PROXY"];
    const previous = proxyNames.map((name) => process.env[name]);
    proxyNames.forEach((name) => { process.env[name] = "127.0.0.1,localhost"; });
    t.after(() => proxyNames.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
    }));
    const rpcUrl = await startAnvil(t);
    const provider = new BufferedJsonRpcProvider(
        { rpcUrl, rpcUrlEnv: "BSC_TESTNET_RPC_URL" }, { cacheTimeout: -1 }
    );
    provider.pollingInterval = 20;
    t.after(() => provider.destroy());
    const deployer = new Wallet(TEST_KEY, provider);
    const sender = new NonceManager(deployer);
    const directory = await mkdtemp(path.join(tmpdir(), "cook-uni-lifecycle-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const uniOutput = `deployments/uniswap-v4/.lifecycle-${process.pid}.json`;
    const cookOutput = `deployments/.uni-lifecycle-${process.pid}.json`;
    t.after(() => Promise.all([uniOutput, cookOutput].map((file) => rm(file, { force: true }))));
    await buildUniArtifacts();
    const wethArtifact = await artifact("out/uniswap-v4-state-view/WETH.sol/WETH.json");
    const weth = await new ContractFactory(wethArtifact.abi, wethArtifact.bytecode.object, sender).deploy();
    await weth.waitForDeployment();
    const configPath = path.join(directory, "uniswap-v4.yaml");
    await writeFile(configPath, stringify({
        schemaVersion: 1, chainId: 97, rpcUrlEnv: "BSC_TESTNET_RPC_URL",
        deployerPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY", wrappedNative: await weth.getAddress(),
        nativeCurrencyLabel: "BNB", unsubscribeGasLimit: 300_000,
        confirmations: 1, rpcTimeoutMs: 30_000, transactionTimeoutMs: 30_000, output: uniOutput
    }));
    const environment = { BSC_TESTNET_RPC_URL: rpcUrl, COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY };
    const uniswap = await deployUni({ configPath, build: false, environment });
    const address = (name) => uniswap.contracts[name].address;
    for (const [name, record] of Object.entries(uniswap.contracts)) {
        assert.ok((await provider.getCode(record.address)).length <= 2 + 24_576 * 2, `${name} must obey EIP-170`);
    }
    const roles = Object.fromEntries(["creator", "buyer", "holder", "dev", "platform"].map((name) => {
        const wallet = new Wallet(keccak256(toUtf8Bytes(`COOK_LOCAL_V4_LIFECYCLE_${name}`)), provider);
        return [name, { wallet, sender: new NonceManager(wallet), address: wallet.address }];
    }));
    for (const role of Object.values(roles)) {
        await provider.send("anvil_setBalance", [role.address, `0x${parseEther("10").toString(16)}`]);
    }
    const build = spawnSync("forge", ["build", "--no-lint", "--skip", "test"], { encoding: "utf8" });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
    const issuanceFee = parseEther("0.001");
    const cook = await deployCook(normalizeConfig({
        schemaVersion: 2, network: "bsc-testnet-local-lifecycle", chainId: 97,
        rpcUrlEnv: "BSC_TESTNET_RPC_URL", privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
        poolManager: uniswap.poolManager, poolManagerRuntimeHash: uniswap.poolManagerRuntimeHash,
        deployTestAssets: true, nativeIssuanceFee: issuanceFee.toString(),
        issuanceFeeRecipient: roles.platform.address, tradeFeeRecipient: roles.platform.address,
        confirmations: 1, output: cookOutput
    }, environment), { build: false, provider });
    const factory = new Contract(cook.system.factory, (await artifact("out/CookFactory.sol/CookFactory.json")).abi, roles.creator.sender);
    const core = new Contract(cook.system.core, (await artifact("out/CookCore.sol/CookCore.json")).abi, roles.creator.sender);
    // deployCook has advanced the deployer's nonce independently.
    sender.reset();
    const paired = new Contract(cook.contracts.mockSPCX18.address, (await artifact("out/MockSPCX.sol/MockSPCX.json")).abi, sender);
    for (const name of ["creator", "buyer"]) await (await paired.mint(roles[name].address, parseEther("100"))).wait();
    const createParams = {
        pairedAsset: paired.target, name: "Cook Local V4", symbol: "CV4",
        initialSupply: parseEther("21000000"), initialFdv: parseEther("100"),
        tradeFeeBps: 200, holderWeight: 30, buybackWeight: 20, devWeight: 10,
        devRecipient: roles.dev.address, minimumInitialSqrtPriceX96: MIN_SQRT_PRICE,
        maximumInitialSqrtPriceX96: MAX_SQRT_PRICE, maximumTail: 1_000_000_000_000n
    };
    const tokenAddress = await factory.predictTokenAddress(roles.creator.address, createParams);
    await (await factory.createMarket(createParams, { value: issuanceFee })).wait();
    assert.equal(await factory.isCookToken(tokenAddress), true);
    const token = new Contract(tokenAddress, (await artifact("out/CookToken.sol/CookToken.json")).abi, roles.creator.sender);
    for (const name of ["creator", "buyer"]) {
        for (const asset of [paired, token]) await (await asset.connect(roles[name].sender).approve(cook.system.executor, MaxUint256)).wait();
    }
    const deadline = async () => BigInt((await provider.getBlock("latest")).timestamp + 3600);
    async function swap(name, buyMeme, amount) {
        const market = await core.market(tokenAddress);
        const zeroForOne = buyMeme ? !market.memeIsToken0 : market.memeIsToken0;
        const connected = core.connect(roles[name].sender);
        const params = {
            token: tokenAddress, grossAmountIn: amount, minimumAmountOut: 0n,
            sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE : MAX_SQRT_PRICE,
            deadline: await deadline(), recipient: roles[name].address, buyMeme
        };
        const preview = await connected.exactInput.staticCall(params);
        await (await connected.exactInput(params, { gasLimit: 1_500_000n })).wait();
        assert.ok(preview.amountOut > 0n);
        return preview;
    }
    const firstBuy = await swap("buyer", true, parseEther("2"));
    await swap("creator", true, parseEther("2"));
    await swap("creator", false, (await token.balanceOf(roles.creator.address)) / 2n);
    await (await token.connect(roles.buyer.sender).transfer(roles.holder.address, firstBuy.amountOut / 3n)).wait();

    const posm = new Contract(address("positionManager"), (await artifact("out/uniswap-v4-position-manager/PositionManager.sol/PositionManager.json")).abi, roles.creator.sender);
    const permit2 = new Contract(address("permit2"), (await artifact("out/uniswap-v4-permit2/Permit2.sol/Permit2.json")).abi, roles.creator.sender);
    const stateView = new Contract(address("stateView"), (await artifact("out/uniswap-v4-state-view/StateView.sol/StateView.json")).abi, provider);
    const currencies = BigInt(tokenAddress) < BigInt(paired.target) ? [tokenAddress, paired.target] : [paired.target, tokenAddress];
    const market = await core.market(tokenAddress);
    const poolKey = { currency0: currencies[0], currency1: currencies[1], fee: 0, tickSpacing: 60, hooks: core.target };
    const slot0 = await stateView.getSlot0(market.poolId);
    assert.ok(slot0.sqrtPriceX96 > 0n);
    const amount0 = await new Contract(currencies[0], ["function balanceOf(address) view returns(uint256)"], provider).balanceOf(roles.creator.address);
    const amount1 = await new Contract(currencies[1], ["function balanceOf(address) view returns(uint256)"], provider).balanceOf(roles.creator.address);
    const liquidity = liquidityForAmounts(slot0.sqrtPriceX96, amount0 / 4n, amount1 / 4n);
    assert.ok(liquidity > 0n);
    const tokenId = await posm.nextTokenId();
    const mintPlan = positionPlan(0x02,
        [POOL_KEY_TYPE, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
        [poolKey, -887_220, 887_220, liquidity, MAX_UINT128, MAX_UINT128, roles.creator.address, "0x"], currencies);
    for (const asset of [paired, token]) await (await asset.connect(roles.creator.sender).approve(permit2.target, MaxUint256)).wait();
    // The ERC-20 approval alone must not authorize the PositionManager to spend via Permit2.
    await assert.rejects(() => posm.modifyLiquidities.staticCall(mintPlan, MaxUint256));
    for (const asset of [paired, token]) {
        await (await permit2.approve(asset.target, posm.target, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
    }
    let lpSigner = roles.creator.sender;
    const modify = async (plan) => (await posm.connect(lpSigner).modifyLiquidities(plan, await deadline(), { gasLimit: 2_000_000n })).wait();
    const poolLiquidityBefore = await stateView.getLiquidity(market.poolId);
    await modify(mintPlan);
    assert.equal(await posm.ownerOf(tokenId), roles.creator.address);
    assert.equal(await posm.getPositionLiquidity(tokenId), liquidity);
    assert.equal(await stateView.getLiquidity(market.poolId), poolLiquidityBefore + liquidity);
    const tokenUri = await posm.tokenURI(tokenId);
    assert.ok(tokenUri.startsWith("data:application/json;base64,"));
    const metadata = JSON.parse(Buffer.from(tokenUri.split(",")[1], "base64").toString("utf8"));
    assert.ok(metadata.name && metadata.description && metadata.image);
    assert.ok(metadata.image.startsWith("data:image/svg+xml;base64,"));
    const increase = liquidity / 4n;
    await modify(positionPlan(0x00, ["uint256", "uint256", "uint128", "uint128", "bytes"],
        [tokenId, increase, MAX_UINT128, MAX_UINT128, "0x"], currencies));
    assert.equal(await posm.getPositionLiquidity(tokenId), liquidity + increase);
    await swap("buyer", true, parseEther("2"));
    const decreasePlan = (amount) => positionPlan(0x01, ["uint256", "uint256", "uint128", "uint128", "bytes"],
        [tokenId, amount, 0n, 0n, "0x"], currencies);
    const pairedBeforeCollect = await paired.balanceOf(roles.creator.address);
    await modify(decreasePlan(0n));
    assert.ok(await paired.balanceOf(roles.creator.address) > pairedBeforeCollect);

    await (await posm.transferFrom(roles.creator.address, roles.holder.address, tokenId)).wait();
    lpSigner = roles.holder.sender;
    assert.equal(await posm.ownerOf(tokenId), roles.holder.address);
    await swap("buyer", true, parseEther("1"));
    const newOwnerBeforeCollect = await paired.balanceOf(roles.holder.address);
    await modify(decreasePlan(0n));
    assert.ok(await paired.balanceOf(roles.holder.address) > newOwnerBeforeCollect);

    await provider.send("evm_increaseTime", [7201]);
    await provider.send("evm_mine", []);
    const holderBefore = await paired.balanceOf(roles.holder.address);
    await (await token.connect(roles.holder.sender).claimDividends({ gasLimit: 500_000n })).wait();
    assert.ok(await paired.balanceOf(roles.holder.address) > holderBefore);
    await (await core.settleLaunchPosition(tokenAddress, { gasLimit: 1_000_000n })).wait();
    const creatorClaim = await core.creatorClaimable(tokenAddress);
    assert.ok(creatorClaim.pairedAmount > 0n);
    const creatorBefore = await paired.balanceOf(roles.creator.address);
    await (await core.claimCreatorIncome(tokenAddress, { gasLimit: 500_000n })).wait();
    assert.equal(await paired.balanceOf(roles.creator.address), creatorBefore + creatorClaim.pairedAmount);
    const accounting = await core.accounting(tokenAddress);
    for (const [name, claim, expected] of [
        ["dev", "claimDevIncome", accounting.devClaimable],
        ["platform", "claimPlatformTradeFees", accounting.platformClaimable]
    ]) {
        assert.ok(expected > 0n);
        const before = await paired.balanceOf(roles[name].address);
        await (await core[claim](tokenAddress, { gasLimit: 500_000n })).wait();
        assert.equal(await paired.balanceOf(roles[name].address), before + expected);
    }
    assert.equal(await factory.nativeIssuanceFeesAccrued(), issuanceFee);
    const platformNativeBefore = await provider.getBalance(roles.platform.address);
    const issuanceReceipt = await (await factory.connect(roles.platform.sender).claimIssuanceFees()).wait();
    assert.equal(await provider.getBalance(roles.platform.address) + issuanceReceipt.gasUsed * issuanceReceipt.gasPrice,
        platformNativeBefore + issuanceFee);
    assert.equal(await factory.nativeIssuanceFeesAccrued(), 0n);

    // Refresh the stable-price observation using the live LP, then execute an actual buyback.
    await modify(decreasePlan(0n));
    const supplyBefore = await token.totalSupply();
    const buyback = await core.executeBuyback.staticCall(tokenAddress);
    assert.ok(buyback.spent > 0n && buyback.burned > 0n);
    await (await core.executeBuyback(tokenAddress, { gasLimit: 1_500_000n })).wait();
    assert.equal(await token.totalSupply(), supplyBefore - buyback.burned);
    await modify(decreasePlan(liquidity + increase));
    assert.equal(await posm.getPositionLiquidity(tokenId), 0n);
    await modify(positionPlan(0x03, ["uint256", "uint128", "uint128", "bytes"], [tokenId, 0n, 0n, "0x"], currencies));
    await assert.rejects(() => posm.ownerOf(tokenId));
    assert.ok(await paired.balanceOf(core.target) >= await core.pairedAssetLiability(paired.target));
    assert.equal(await paired.balanceOf(cook.system.executor), 0n);
    assert.equal(await token.balanceOf(cook.system.executor), 0n);
});
