#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
    AbiCoder,
    Contract,
    Interface,
    MaxUint256,
    NonceManager,
    Wallet,
    formatEther,
    getAddress,
    keccak256,
    parseEther,
    toUtf8Bytes
} from "ethers";

import { deployCook } from "../tools/deploy-cook.mjs";
import { loadForkTestConfig, planForkStockFunding, scaleForkTradeAmount, verifyExistingUniswap } from "../tools/fork-test-config.mjs";
import { prepareStoveAssets } from "../tools/fork-test-stove.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";
import { BufferedJsonRpcProvider } from "./buffered-json-rpc-provider.mjs";

const selected = await loadForkTestConfig(process.env.T02_DEPLOY_CONFIG ?? "deploy/config.yaml");
const { deployConfig, publicConfig, settings, uniswapDeployment, uniswapDeploymentPath, upstreamRpcUrlEnv } = selected;
const CHAIN_ID = 97n;
const NETWORK_NAME = "BSC Testnet";
const NATIVE_SYMBOL = "BNB";
const POOL_MANAGER = getAddress(uniswapDeployment.poolManager);
const POOL_MANAGER_RUNTIME_HASH = uniswapDeployment.poolManagerRuntimeHash;
const POSITION_MANAGER = getAddress(uniswapDeployment.contracts.positionManager.address);
const STATE_VIEW = getAddress(uniswapDeployment.contracts.stateView.address);
const PERMIT2 = getAddress(uniswapDeployment.contracts.permit2.address);
const ISSUANCE_FEE = BigInt(deployConfig.nativeIssuanceFee);
const ROLE_NATIVE_FUNDING = parseEther(settings.roleNativeFunding);
const ROLE_PAIRED_FUNDING = parseEther(settings.rolePairedFunding);
const MIN_SQRT_PRICE = 4_295_128_740n;
const MAX_SQRT_PRICE =
    1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341n;
const MAX_UINT128 = (1n << 128n) - 1n;
const MAX_UINT160 = (1n << 160n) - 1n;
const MAX_UINT48 = (1n << 48n) - 1n;
const Q96 = 1n << 96n;
const Q128 = 1n << 128n;
const HOLDER_INDEX_SCALE = 10n ** 36n;
const ABI = AbiCoder.defaultAbiCoder();
const POOL_KEY_TYPE =
    "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const POSITION_ACTION = Object.freeze({
    DECREASE_LIQUIDITY: 0x01,
    MINT_POSITION: 0x02,
    BURN_POSITION: 0x03,
    CLOSE_CURRENCY: 0x12
});

const runDirectory = requiredEnv("T02_RUN_DIR");
const localRpcUrl = requiredEnv("T02_LOCAL_RPC_URL");
const expectedForkBlock = BigInt(requiredEnv("T02_FORK_BLOCK"));
const deployerPrivateKeyEnv = deployConfig.privateKeyEnv;
const minDeployerBalance = parseEther(settings.nativeBalance);
const evidencePath = path.join(runDirectory, "evidence.json");

if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(localRpcUrl)) {
    throw new Error("T02_LOCAL_RPC_URL must point to localhost; refusing a public RPC");
}

const provider = new BufferedJsonRpcProvider(
    { rpcUrl: localRpcUrl, rpcUrlEnv: "T02_LOCAL_RPC_URL", rpcTimeoutMs: deployConfig.rpcTimeoutMs },
    { cacheTimeout: -1, pollingInterval: 50 }
);
const deployer = new Wallet(requiredEnv(deployerPrivateKeyEnv), provider);
const deployerSender = new NonceManager(deployer);
const roles = createRoles(provider);
const stockFunding = planForkStockFunding(settings, Object.keys(roles).length);
const pairedTradeAmount = referenceWholeUnits => scaleForkTradeAmount(referenceWholeUnits, stockFunding.perRole);
const evidence = {
    schemaVersion: 4,
    scenario: "BSC Testnet fork: existing Uniswap V4, configured Cook/Gateway and real Stove shares",
    startedAt: new Date().toISOString(),
    fork: {},
    configuration: {
        localRpcUrl,
        chainId: CHAIN_ID,
        network: NETWORK_NAME,
        nativeCurrencySymbol: NATIVE_SYMBOL,
        uniswapDeploymentPath,
        deploymentConfig: publicConfig,
        upstreamRpcUrlEnv,
        stoveTicker: settings.ticker,
        expectedForkBlock,
        poolManager: POOL_MANAGER,
        positionManager: POSITION_MANAGER,
        stateView: STATE_VIEW,
        permit2: PERMIT2,
        nativeIssuanceFee: ISSUANCE_FEE,
        issuanceFeeRecipient: deployConfig.issuanceFeeRecipient,
        tradeFeeRecipient: deployConfig.tradeFeeRecipient,
        roleNativeFunding: ROLE_NATIVE_FUNDING,
        rolePairedFunding: ROLE_PAIRED_FUNDING,
        stockFunding,
        deployer: deployer.address,
        roles: Object.fromEntries(
            Object.entries(roles).map(([name, wallet]) => [name, wallet.address])
        )
    },
    steps: [],
    failures: [],
    deploymentReceipts: [],
    transactions: [],
    snapshots: [],
    checks: []
};

await mkdir(runDirectory, { recursive: true });

function requiredEnv(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} must be configured`);
    return value;
}

function createRoles(rpcProvider) {
    const definitions = [
        "creator",
        "firstBuyer",
        "traderA",
        "traderB",
        "holder",
        "holderB",
        "holderC",
        "holderD",
        "holderE",
        "liquidityProvider",
        "liquidityProviderB",
        "liquidityProviderC",
        "liquidityProviderD",
        "dev",
        "creatorB",
        "firstBuyerB",
        "devB",
        "issuanceRecipient",
        "tradeRecipient",
        "newIssuanceRecipient",
        "newTradeRecipient",
        "buybackCaller",
        "buybackCallerB",
        "buybackCallerC",
        "observer"
    ];
    return Object.fromEntries(
        definitions.map((name) => [
            name,
            new Wallet(
                keccak256(toUtf8Bytes(`COOK_T02_LOCAL_ANVIL_ONLY_${name}`)),
                rpcProvider
            )
        ])
    );
}

function jsonValue(value) {
    return JSON.stringify(
        value,
        (_key, item) => (typeof item === "bigint" ? item.toString() : item),
        2
    );
}

async function checkpoint() {
    await writeFile(evidencePath, `${jsonValue(evidence)}\n`, { mode: 0o600 });
}

function line(message) {
    console.log(`[fork-test] ${message}`);
}

async function checkExact(label, actual, expected, details = {}) {
    const passed = actual === expected;
    const record = { label, passed, actual, expected, ...details };
    evidence.checks.push(record);
    line(`CHECK ${passed ? "PASS" : "FAIL"} | ${label} | actual=${actual} expected=${expected}`);
    await checkpoint();
    if (!passed) throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

async function checkCondition(label, passed, details = {}) {
    evidence.checks.push({ label, passed, ...details });
    line(`CHECK ${passed ? "PASS" : "FAIL"} | ${label} | ${jsonValue(details)}`);
    await checkpoint();
    if (!passed) throw new Error(`${label} failed`);
}

function absoluteDifference(left, right) {
    return left >= right ? left - right : right - left;
}

function findEvent(receipt, contractInterface, eventName) {
    for (const log of receipt.logs) {
        try {
            const parsed = contractInterface.parseLog(log);
            if (parsed?.name === eventName) return parsed;
        } catch {
            // Ignore events owned by other contracts in the same receipt.
        }
    }
    throw new Error(`missing ${eventName} event in ${receipt.hash}`);
}

function findEvents(receipt, contractInterface, eventName) {
    const events = [];
    for (const log of receipt.logs) {
        try {
            const parsed = contractInterface.parseLog(log);
            if (parsed?.name === eventName) events.push(parsed);
        } catch {
            // Ignore events owned by other contracts in the same receipt.
        }
    }
    return events;
}

async function step(number, title, details = {}) {
    const entry = {
        number,
        title,
        timestamp: new Date().toISOString(),
        blockNumber: await provider.getBlockNumber(),
        details
    };
    evidence.steps.push(entry);
    line(`STEP ${number} | ${title}`);
    for (const [key, value] of Object.entries(details)) {
        line(`  ${key}: ${typeof value === "object" ? jsonValue(value) : value}`);
    }
    await checkpoint();
}

function serializeResult(value) {
    if (typeof value === "bigint") return value.toString();
    if (Array.isArray(value)) return value.map(serializeResult);
    if (value && typeof value === "object") {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            if (!/^\d+$/.test(key)) result[key] = serializeResult(item);
        }
        return result;
    }
    return value;
}

function parseReceiptLogs(receipt, decoders) {
    return receipt.logs.map((log) => {
        let parsed;
        let contract;
        for (const decoder of decoders) {
            try {
                parsed = decoder.interface.parseLog(log);
                if (parsed) {
                    contract = decoder.name;
                    break;
                }
            } catch {
                // A receipt can contain PoolManager, ERC-20 and protocol events.
            }
        }
        return {
            address: log.address,
            topics: [...log.topics],
            data: log.data,
            ...(parsed
                ? {
                      contract,
                      event: parsed.name,
                      args: Object.fromEntries(
                          parsed.fragment.inputs.map((input, index) => [
                              input.name || String(index),
                              serializeResult(parsed.args[index])
                          ])
                      )
                  }
                : {})
        };
    });
}

async function recordTransaction(label, role, transactionPromise, decoders = [], { omitCalldata = false } = {}) {
    line(`TX submit | ${label} | signer=${role}`);
    const transaction = await transactionPromise;
    line(`TX hash   | ${transaction.hash}`);
    const receipt = await transaction.wait();
    const record = {
        label,
        role,
        signer: transaction.from,
        hash: receipt.hash,
        nonce: transaction.nonce,
        chainId: transaction.chainId,
        type: transaction.type,
        value: transaction.value,
        ...(omitCalldata ? { calldataOmitted: true } : { data: transaction.data }),
        gasLimit: transaction.gasLimit,
        maxFeePerGas: transaction.maxFeePerGas,
        maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
        status: receipt.status,
        to: receipt.to,
        contractAddress: receipt.contractAddress,
        gasUsed: receipt.gasUsed,
        gasPrice: receipt.gasPrice,
        feePaid: receipt.gasUsed * receipt.gasPrice,
        logs: parseReceiptLogs(receipt, decoders)
    };
    evidence.transactions.push(record);
    line(
        `TX mined  | block=${receipt.blockNumber} status=${receipt.status} gas=${receipt.gasUsed} feeWei=${record.feePaid}`
    );
    for (const log of record.logs.filter((item) => item.event)) {
        line(`  EVENT ${log.contract}.${log.event} ${jsonValue(log.args)}`);
    }
    await checkpoint();
    if (receipt.status !== 1) throw new Error(`${label} reverted`);
    return receipt;
}

function extractRevert(error, contractInterface) {
    const data = error?.data ?? error?.info?.error?.data ?? error?.error?.data;
    let parsed;
    if (typeof data === "string") {
        try {
            const decoded = contractInterface.parseError(data);
            parsed = {
                name: decoded.name,
                args: decoded.fragment.inputs.map((input, index) => ({
                    name: input.name || String(index),
                    value: serializeResult(decoded.args[index])
                }))
            };
        } catch {
            // Preserve raw revert data below when it is not one of this contract's errors.
        }
    }
    return {
        shortMessage: error?.shortMessage,
        reason: error?.reason,
        code: error?.code,
        data,
        parsed
    };
}

async function expectFailure(label, role, expectedErrorName, action, contractInterface) {
    try {
        await action();
    } catch (error) {
        const decoded = extractRevert(error, contractInterface);
        const record = { label, role, expectedErrorName, ...decoded };
        evidence.failures.push(record);
        line(`EXPECTED FAILURE | ${label} | ${jsonValue(record)}`);
        await checkpoint();
        if (decoded.parsed?.name !== expectedErrorName) {
            throw new Error(
                `${label}: expected ${expectedErrorName}, got ${decoded.parsed?.name ?? "unparsed error"}`
            );
        }
        return;
    }
    throw new Error(`${label} unexpectedly succeeded`);
}

async function loadArtifact(relativePath) {
    return JSON.parse(await readFile(path.resolve(relativePath), "utf8"));
}

function namedInterface(name, abi) {
    return { name, interface: abi instanceof Interface ? abi : new Interface(abi) };
}

async function recordDeploymentReceipts(manifest) {
    for (const transaction of manifest.transactions) {
        const receipt = await provider.getTransactionReceipt(transaction.hash);
        const submitted = await provider.getTransaction(transaction.hash);
        if (receipt === null) throw new Error(`missing deployment receipt ${transaction.hash}`);
        if (submitted === null) throw new Error(`missing deployment transaction ${transaction.hash}`);
        evidence.deploymentReceipts.push({
            label: transaction.label,
            hash: receipt.hash,
            nonce: submitted.nonce,
            chainId: submitted.chainId,
            type: submitted.type,
            value: submitted.value,
            data: submitted.data,
            gasLimit: submitted.gasLimit,
            maxFeePerGas: submitted.maxFeePerGas,
            maxPriorityFeePerGas: submitted.maxPriorityFeePerGas,
            blockNumber: receipt.blockNumber,
            blockHash: receipt.blockHash,
            status: receipt.status,
            from: receipt.from,
            to: receipt.to,
            contractAddress: receipt.contractAddress,
            gasUsed: receipt.gasUsed,
            gasPrice: receipt.gasPrice,
            feePaid: receipt.gasUsed * receipt.gasPrice,
            logs: receipt.logs.map((log) => ({
                address: log.address,
                topics: [...log.topics],
                data: log.data
            }))
        });
    }
    await checkpoint();
}

function baseMarketParams(
    pairedAsset,
    {
        name = "COOK T02 Fork Lifecycle A",
        symbol = "COOKT02A",
        tradeFeeBps = 200,
        holderWeight = 30,
        buybackWeight = 20,
        devWeight = 10,
        devRecipient = roles.dev.address
    } = {}
) {
    return {
        pairedAsset,
        name,
        symbol,
        initialSupply: 21_000_000n * 10n ** 18n,
        // FDV is a valuation, not a deposit. Keep it within the protocol's 10..10,000 range.
        initialFdv: 100n * 10n ** 18n,
        tradeFeeBps,
        holderWeight,
        buybackWeight,
        devWeight,
        devRecipient,
        minimumInitialSqrtPriceX96: MIN_SQRT_PRICE,
        maximumInitialSqrtPriceX96: MAX_SQRT_PRICE,
        maximumTail: 1_000_000_000_000n
    };
}

async function latestDeadline(seconds = 3600) {
    const block = await provider.getBlock("latest");
    return BigInt(block.timestamp + seconds);
}

async function advanceTimeAndMine(seconds) {
    const before = await provider.getBlock("latest");
    await provider.send("evm_setNextBlockTimestamp", [before.timestamp + seconds]);
    await provider.send("evm_mine", []);
    const after = await provider.getBlock("latest");
    await checkExact("explicit local time advance", after.timestamp, before.timestamp + seconds);
    return { before, after };
}

function swapParams(core, tokenAddress, buyMeme, grossAmountIn, recipient, deadline) {
    return core.market(tokenAddress).then((market) => {
        const zeroForOne = buyMeme ? !market.memeIsToken0 : market.memeIsToken0;
        return {
            token: tokenAddress,
            grossAmountIn,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE : MAX_SQRT_PRICE,
            deadline,
            recipient,
            buyMeme
        };
    });
}

async function executeSwap({ label, roleName, core, tokenAddress, buyMeme, amount, decoders }) {
    const actor = roles[roleName];
    const params = await swapParams(
        core,
        tokenAddress,
        buyMeme,
        amount,
        actor.address,
        await latestDeadline()
    );
    const connected = core.connect(actor);
    const preview = await connected.exactInput.staticCall(params);
    line(
        `SWAP preview | ${label} | in=${preview.actualAmountIn} out=${preview.amountOut} fee=${preview.cookFee} unused=${preview.unusedAmountIn} sqrtAfter=${preview.sqrtPriceAfterX96}`
    );
    const receipt = await recordTransaction(
        label,
        roleName,
        connected.exactInput(params, { gasLimit: 1_500_000n }),
        decoders
    );
    return { preview, receipt };
}

function sqrtRatioAtTickApprox(tick) {
    return BigInt(Math.floor(Math.pow(1.0001, tick / 2) * 2 ** 96));
}

function liquidityForAmounts(sqrtPrice, sqrtA, sqrtB, amount0, amount1) {
    if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
    if (sqrtPrice <= sqrtA) {
        return ((amount0 * ((sqrtA * sqrtB) / Q96)) / (sqrtB - sqrtA)) / 2n;
    }
    if (sqrtPrice >= sqrtB) {
        return ((amount1 * Q96) / (sqrtB - sqrtA)) / 2n;
    }
    const liquidity0 = (amount0 * ((sqrtPrice * sqrtB) / Q96)) / (sqrtB - sqrtPrice);
    const liquidity1 = (amount1 * Q96) / (sqrtPrice - sqrtA);
    return (liquidity0 < liquidity1 ? liquidity0 : liquidity1) / 2n;
}

function finalizePositionPlan(action, actionParams, currency0, currency1) {
    const close = POSITION_ACTION.CLOSE_CURRENCY.toString(16).padStart(2, "0");
    const actions = `0x${action.toString(16).padStart(2, "0")}${close}${close}`;
    return ABI.encode(
        ["bytes", "bytes[]"],
        [
            actions,
            [
                actionParams,
                ABI.encode(["address"], [currency0]),
                ABI.encode(["address"], [currency1])
            ]
        ]
    );
}

function mintPositionPlan({ poolKey, tickLower, tickUpper, liquidity, owner, currency0, currency1 }) {
    return finalizePositionPlan(
        POSITION_ACTION.MINT_POSITION,
        ABI.encode(
            [POOL_KEY_TYPE, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
            [poolKey, tickLower, tickUpper, liquidity, MAX_UINT128, MAX_UINT128, owner, "0x"]
        ),
        currency0,
        currency1
    );
}

function decreasePositionPlan({ tokenId, liquidity, currency0, currency1 }) {
    return finalizePositionPlan(
        POSITION_ACTION.DECREASE_LIQUIDITY,
        ABI.encode(
            ["uint256", "uint256", "uint128", "uint128", "bytes"],
            [tokenId, liquidity, 0n, 0n, "0x"]
        ),
        currency0,
        currency1
    );
}

function burnPositionPlan({ tokenId, currency0, currency1 }) {
    return finalizePositionPlan(
        POSITION_ACTION.BURN_POSITION,
        ABI.encode(["uint256", "uint128", "uint128", "bytes"], [tokenId, 0n, 0n, "0x"]),
        currency0,
        currency1
    );
}

function tradeEntitlements(total, { holderWeight, buybackWeight, devWeight }) {
    const lp = (total * 30n) / 100n;
    const platform = (total * 10n) / 100n;
    const holder = (total * BigInt(holderWeight)) / 100n;
    const buyback = (total * BigInt(buybackWeight)) / 100n;
    const dev = (total * BigInt(devWeight)) / 100n;
    return {
        lp,
        platform,
        holder,
        buyback,
        dev,
        reserve: total - lp - platform - holder - buyback - dev
    };
}

async function expectedHolderFromIndex(token, holderAddress) {
    const [checkpointIndex, claimable, personalRemainder] =
        await token.holderState(holderAddress);
    const currentIndex = await token.dividendIndex();
    const balance = await token.balanceOf(holderAddress);
    const scaled = balance * (currentIndex - checkpointIndex) + personalRemainder;
    return {
        balance,
        checkpointIndex,
        currentIndex,
        claimable,
        personalRemainder,
        newlyClaimable: scaled / HOLDER_INDEX_SCALE,
        nextPersonalRemainder: scaled % HOLDER_INDEX_SCALE,
        expected: claimable + scaled / HOLDER_INDEX_SCALE
    };
}

async function claimAllHolders({
    label,
    holderRoleNames,
    token,
    core,
    paired,
    tokenAddress,
    decoders
}) {
    let enumeratedEligibleSupply = 0n;
    for (const roleName of holderRoleNames) {
        enumeratedEligibleSupply += await token.balanceOf(roles[roleName].address);
    }
    await checkExact(
        `${label}: enumerated holders cover the complete eligible supply`,
        enumeratedEligibleSupply,
        await token.eligibleSupply(),
        { holderRoleNames }
    );
    const results = [];
    for (const roleName of holderRoleNames) {
        const actor = roles[roleName];
        const reference = await expectedHolderFromIndex(token, actor.address);
        const pending = await core.pendingHolderDividends(tokenAddress, actor.address);
        await checkExact(`${label}: ${roleName} pending matches independent index model`, pending, reference.expected, {
            role: roleName,
            reference
        });
        if (pending === 0n) {
            results.push({ roleName, expected: 0n, actual: 0n, reference });
            continue;
        }
        const balanceBefore = await paired.balanceOf(actor.address);
        const receipt = await recordTransaction(
            `${label}: ${roleName} claims holder dividends`,
            roleName,
            token.connect(actor).claimDividends({ gasLimit: 500_000n }),
            decoders
        );
        const balanceAfter = await paired.balanceOf(actor.address);
        const actual = balanceAfter - balanceBefore;
        const event = findEvent(receipt, core.interface, "HolderDividendsClaimed");
        await checkExact(`${label}: ${roleName} balance delta`, actual, pending);
        await checkExact(`${label}: ${roleName} event amount`, event.args.amount, pending);
        await checkExact(
            `${label}: ${roleName} pending cleared`,
            await core.pendingHolderDividends(tokenAddress, actor.address),
            0n
        );
        results.push({ roleName, expected: pending, actual, reference, transaction: receipt.hash });
    }
    const totalExpected = results.reduce((sum, item) => sum + item.expected, 0n);
    const totalActual = results.reduce((sum, item) => sum + item.actual, 0n);
    await checkExact(`${label}: aggregate holder claims`, totalActual, totalExpected, { results });
    return { totalExpected, totalActual, results };
}

async function collectLpPosition({
    label,
    roleName,
    tokenId,
    positionManager,
    paired,
    token,
    token0,
    token1,
    decoders
}) {
    const actor = roles[roleName];
    const pairedBefore = await paired.balanceOf(actor.address);
    const memeBefore = await token.balanceOf(actor.address);
    const plan = decreasePositionPlan({ tokenId, liquidity: 0n, currency0: token0, currency1: token1 });
    const receipt = await recordTransaction(
        label,
        roleName,
        positionManager
            .connect(actor)
            .modifyLiquidities(plan, await latestDeadline(), { gasLimit: 1_000_000n }),
        decoders
    );
    const pairedDelta = (await paired.balanceOf(actor.address)) - pairedBefore;
    const memeDelta = (await token.balanceOf(actor.address)) - memeBefore;
    const result = { label, roleName, tokenId, pairedDelta, memeDelta, transaction: receipt.hash };
    line(`LP COLLECT ${jsonValue(result)}`);
    return result;
}

async function executeCheckedBuyback({ label, roleName, core, token, paired, tokenAddress, executor, decoders }) {
    const actor = roles[roleName];
    const connected = core.connect(actor);
    const marketBefore = await core.market(tokenAddress);
    const accountingBefore = await core.accounting(tokenAddress);
    const liabilityBefore = await core.pairedAssetLiability(paired.target);
    const supplyBefore = await token.totalSupply();
    const callerPairedBefore = await paired.balanceOf(actor.address);
    const callerMemeBefore = await token.balanceOf(actor.address);
    const preview = await connected.executeBuyback.staticCall(tokenAddress);
    const receipt = await recordTransaction(
        label,
        roleName,
        connected.executeBuyback(tokenAddress, { gasLimit: 1_000_000n }),
        decoders
    );
    const event = findEvent(receipt, core.interface, "BuybackExecuted");
    const lpDonated = findEvents(receipt, core.interface, "LpRewardsDonated")
        .reduce((sum, item) => sum + item.args.amount, 0n);
    const accountingAfter = await core.accounting(tokenAddress);
    const marketAfter = await core.market(tokenAddress);
    const liabilityAfter = await core.pairedAssetLiability(paired.target);
    const supplyAfter = await token.totalSupply();
    await checkExact(`${label}: event spent`, event.args.spent, preview.spent);
    await checkExact(`${label}: event burned`, event.args.burned, preview.burned);
    await checkExact(`${label}: budget decrease`, accountingBefore.buybackBudget - accountingAfter.buybackBudget, preview.spent);
    await checkExact(
        `${label}: aggregate liability decrease includes simultaneous LP donation`,
        liabilityBefore - liabilityAfter,
        preview.spent + lpDonated,
        { buybackSpent: preview.spent, lpDonated }
    );
    await checkExact(`${label}: supply decrease`, supplyBefore - supplyAfter, preview.burned);
    await checkExact(`${label}: caller paired balance unchanged`, await paired.balanceOf(actor.address), callerPairedBefore);
    await checkExact(`${label}: caller MEME balance unchanged`, await token.balanceOf(actor.address), callerMemeBefore);
    await checkExact(`${label}: executor paired balance`, await paired.balanceOf(executor), 0n);
    await checkExact(`${label}: executor MEME balance`, await token.balanceOf(executor), 0n);
    const startsNewGeneration = marketBefore.consecutiveBuybacks >= 2n;
    const expectedMinimum = startsNewGeneration || preview.spent > marketBefore.buybackIncomeRefreshMinimum
        ? preview.spent
        : marketBefore.buybackIncomeRefreshMinimum;
    await checkExact(
        `${label}: generation count`,
        marketAfter.consecutiveBuybacks,
        startsNewGeneration ? 1n : marketBefore.consecutiveBuybacks + 1n
    );
    await checkExact(
        `${label}: ${startsNewGeneration ? "new generation resets minimum to actual spend" : "generation retains maximum actual spend"}`,
        marketAfter.buybackIncomeRefreshMinimum,
        expectedMinimum
    );
    await checkExact(`${label}: no trade fee allocated`, accountingAfter.cumulativeTradeFees, accountingBefore.cumulativeTradeFees);
    await checkExact(`${label}: income checkpoint`, marketAfter.buybackIncomeCheckpoint, accountingAfter.cumulativeTradeFees);
    await checkExact(
        `${label}: successful timestamp`,
        marketAfter.lastSuccessfulBuyback,
        BigInt((await provider.getBlock(receipt.blockNumber)).timestamp)
    );
    return {
        label,
        roleName,
        preview: { spent: preview.spent, burned: preview.burned },
        lpDonated,
        supplyBefore,
        supplyAfter,
        budgetBefore: accountingBefore.buybackBudget,
        budgetAfter: accountingAfter.buybackBudget,
        generation: {
            startsNewGeneration,
            count: marketAfter.consecutiveBuybacks,
            incomeCheckpoint: marketAfter.buybackIncomeCheckpoint,
            refreshMinimum: marketAfter.buybackIncomeRefreshMinimum
        },
        transaction: receipt.hash
    };
}

async function snapshot(label, contracts) {
    const { paired, token, core, factory, executor, positionManager, lpTokenId } = contracts;
    const block = await provider.getBlock("latest");
    const roleBalances = {};
    for (const [name, wallet] of Object.entries({ deployer, ...roles })) {
        roleBalances[name] = {
            address: wallet.address,
            nativeWei: await provider.getBalance(wallet.address),
            paired: paired ? await paired.balanceOf(wallet.address) : 0n,
            meme: token ? await token.balanceOf(wallet.address) : 0n
        };
    }
    const market = token ? await core.market(token.target) : null;
    const accounting = token ? await core.accounting(token.target) : null;
    const observation = token ? await core.observation(token.target) : null;
    const state = {
        label,
        blockNumber: block.number,
        blockHash: block.hash,
        timestamp: block.timestamp,
        roleBalances,
        ...(token
            ? {
                  token: token.target,
                  totalSupply: await token.totalSupply(),
                  market: {
                      pairedAsset: market.pairedAsset,
                      devRecipient: market.devRecipient,
                      poolId: market.poolId,
                      tradeFeeBps: market.tradeFeeBps,
                      holderWeight: market.holderWeight,
                      buybackWeight: market.buybackWeight,
                      devWeight: market.devWeight,
                      lastSuccessfulBuyback: market.lastSuccessfulBuyback,
                      buybackIncomeCheckpoint: market.buybackIncomeCheckpoint,
                      buybackIncomeRefreshMinimum: market.buybackIncomeRefreshMinimum,
                      consecutiveBuybacks: market.consecutiveBuybacks,
                      memeIsToken0: market.memeIsToken0
                  },
                  accounting: {
                      holderCollecting: accounting.holderCollecting,
                      holderReleasing: accounting.holderReleasing,
                      holderRescheduleReserve: accounting.holderRescheduleReserve,
                      buybackBudget: accounting.buybackBudget,
                      devClaimable: accounting.devClaimable,
                      platformClaimable: accounting.platformClaimable,
                      tradeSplitReserve: accounting.tradeSplitReserve,
                      cumulativeTradeFees: accounting.cumulativeTradeFees,
                      cumulativeLaunchRevenue: accounting.cumulativeLaunchRevenue
                  },
                  creatorClaimable: serializeResult(await core.creatorClaimable(token.target)),
                  observation: {
                      count: observation.count,
                      index: observation.index,
                      validSince: observation.validSince,
                      latestTimestamp: observation.latestTimestamp,
                      tickCumulative: observation.tickCumulative,
                      tickAfter: observation.tickAfter,
                      activeAfter: observation.activeAfter
                  },
                  pairedAssetLiability: await core.pairedAssetLiability(paired.target),
                  corePairedBalance: await paired.balanceOf(core.target),
                  executorPairedBalance: await paired.balanceOf(executor),
                  executorMemeBalance: await token.balanceOf(executor),
                  nativeIssuanceFeesAccrued: await factory.nativeIssuanceFeesAccrued(),
                  issuanceFeeRecipient: await factory.issuanceFeeRecipient(),
                  tradeFeeRecipient: await factory.tradeFeeRecipient(),
                  ...(lpTokenId !== undefined
                      ? {
                            lpTokenId,
                            lpLiquidity: await positionManager.getPositionLiquidity(lpTokenId)
                        }
                      : {})
              }
            : {})
    };
    evidence.snapshots.push(state);
    line(`SNAPSHOT | ${label} | ${jsonValue(state)}`);
    await checkpoint();
    return state;
}

async function main() {
    await step(1, `Validate latest ${NETWORK_NAME} fork and deployer state`);
    const network = await provider.getNetwork();
    if (network.chainId !== CHAIN_ID) {
        throw new Error(`expected chain ${CHAIN_ID}, got ${network.chainId}`);
    }
    const forkBlock = await provider.getBlock(expectedForkBlock);
    if (forkBlock === null) throw new Error(`fork block ${expectedForkBlock} is unavailable`);
    const initialBlock = await provider.getBlock("latest");
    if (BigInt(initialBlock.number) < expectedForkBlock) {
        throw new Error(`expected fork at or after ${expectedForkBlock}, got ${initialBlock.number}`);
    }
    evidence.uniswapDeploymentReceipts = await verifyExistingUniswap(provider, uniswapDeployment, Number(expectedForkBlock));
    const poolManagerHash = keccak256(await provider.getCode(POOL_MANAGER));
    if (poolManagerHash.toLowerCase() !== POOL_MANAGER_RUNTIME_HASH.toLowerCase()) {
        throw new Error(`PoolManager runtime hash mismatch: ${poolManagerHash}`);
    }
    // Funding and impersonation affect this owned localhost fork only.
    await provider.send("anvil_setBalance", [deployer.address, `0x${minDeployerBalance.toString(16)}`]);
    if (ISSUANCE_FEE <= 0n) throw new Error("fork-test fee failure scenarios require a positive configured issuance fee");
    if (ROLE_NATIVE_FUNDING <= ISSUANCE_FEE) throw new Error("forkTest.roleNativeFunding must cover the configured issuance fee plus gas");
    if (deployConfig.issuanceFeeRecipient === deployConfig.tradeFeeRecipient) {
        throw new Error("fork-test recipient-isolation scenarios require distinct configured fee recipients");
    }
    for (const [name, account] of [["issuanceRecipient", deployConfig.issuanceFeeRecipient], ["tradeRecipient", deployConfig.tradeFeeRecipient]]) {
        await provider.send("anvil_impersonateAccount", [account]);
        roles[name] = await provider.getSigner(account);
    }
    if (new Set([deployer.address, ...Object.values(roles).map(role => role.address)]).size !== Object.keys(roles).length + 1) {
        throw new Error("fork-test deployer, configured recipients and scenario roles must have distinct addresses");
    }
    evidence.configuration.roles = Object.fromEntries(Object.entries(roles).map(([name, role]) => [name, role.address]));
    const deployerInitialBalance = await provider.getBalance(deployer.address);
    const roleFundingTotal = BigInt(Object.keys(roles).length) * ROLE_NATIVE_FUNDING;
    const requiredBalance = roleFundingTotal > minDeployerBalance ? roleFundingTotal : minDeployerBalance;
    if (deployerInitialBalance < requiredBalance) {
        throw new Error(
            `deployer needs at least ${formatEther(requiredBalance)} local-fork ${NATIVE_SYMBOL} before deployment (plus deployment and funding gas), got ${formatEther(deployerInitialBalance)}`
        );
    }
    for (const [name, wallet] of Object.entries(roles)) {
        if (["issuanceRecipient", "tradeRecipient"].includes(name)) continue;
        const balance = await provider.getBalance(wallet.address);
        if (balance !== 0n) throw new Error(`${name} must start with zero native balance`);
        const nonce = await provider.getTransactionCount(wallet.address);
        if (nonce !== 0) throw new Error(`${name} must start with zero nonce, got ${nonce}`);
        const code = await provider.getCode(wallet.address);
        if (code !== "0x") throw new Error(`${name} must start without code`);
    }
    evidence.fork = {
        requestedBlockNumber: expectedForkBlock,
        blockNumber: forkBlock.number,
        blockHash: forkBlock.hash,
        parentHash: forkBlock.parentHash,
        timestamp: forkBlock.timestamp,
        baseFeePerGas: forkBlock.baseFeePerGas,
        chainId: network.chainId,
        initialLocalBlockNumber: initialBlock.number,
        initialLocalBlockHash: initialBlock.hash,
        poolManagerRuntimeHash: poolManagerHash,
        deployer: deployer.address,
        deployerInitialBalance,
        deployerInitialBalanceBnb: formatEther(deployerInitialBalance)
    };
    line(`FORK ${jsonValue(evidence.fork)}`);
    await checkpoint();

    // Keep the fork clock fixed while fetching and executing short-lived Stove quotes.
    await provider.send("anvil_setBlockTimestampInterval", [0]);
    const sourceTimestamp = (await provider.getBlock("latest")).timestamp;
    evidence.configuration.stoveTimestamp = sourceTimestamp;

    await step(2, "Deploy configured COOK, its real AssetRegistry and Stove Gateway on localhost");
    const deployment = await deployCook(deployConfig, { build: false, provider });
    await recordDeploymentReceipts(deployment);
    if (deployConfig.stoveGateway.additionalAssetToken) {
        const gateway = new Contract(deployment.contracts.stoveGateway.address,
            ["function isSupportedAsset(address) view returns (bool)"], provider);
        await checkExact("Gateway supports configured second settlement asset",
            await gateway.isSupportedAsset(deployConfig.stoveGateway.additionalAssetToken), true);
    }
    deployerSender.reset();

    const [factoryArtifact, coreArtifact, tokenArtifact] = await Promise.all([
        loadArtifact("out/CookFactory.sol/CookFactory.json"),
        loadArtifact("out/CookCore.sol/CookCore.json"),
        loadArtifact("out/CookToken.sol/CookToken.json")
    ]);
    const factoryInterface = namedInterface("CookFactory", factoryArtifact.abi);
    const coreInterface = namedInterface("CookCore", coreArtifact.abi);
    const tokenInterface = namedInterface("CookToken", tokenArtifact.abi);
    const erc20Interface = namedInterface(
        "ERC20",
        [
            "event Transfer(address indexed from,address indexed to,uint256 amount)",
            "event Approval(address indexed owner,address indexed spender,uint256 amount)"
        ]
    );
    const erc721Interface = namedInterface(
        "ERC721",
        [
            "event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)",
            "event Approval(address indexed owner,address indexed approved,uint256 indexed tokenId)"
        ]
    );
    const decoders = [factoryInterface, coreInterface, tokenInterface, erc20Interface];

    const factory = new Contract(deployment.system.factory, factoryArtifact.abi, provider);
    const core = new Contract(deployment.system.core, coreArtifact.abi, provider);
    const positionManager = new Contract(
        POSITION_MANAGER,
        [
            "function nextTokenId() view returns (uint256)",
            "function getPositionLiquidity(uint256 tokenId) view returns (uint128)",
            "function ownerOf(uint256 tokenId) view returns (address)",
            "function safeTransferFrom(address from,address to,uint256 tokenId)",
            "function modifyLiquidities(bytes unlockData,uint256 deadline) payable"
        ],
        provider
    );
    const permit2 = new Contract(
        PERMIT2,
        ["function approve(address token,address spender,uint160 amount,uint48 expiration)"],
        provider
    );
    const stateView = new Contract(
        STATE_VIEW,
        [
            "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)",
            "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)"
        ],
        provider
    );

    await step(3, `Fund all ${Object.keys(roles).length} Anvil role accounts from the forked ${NETWORK_NAME} deployer`);
    for (const [name, wallet] of Object.entries(roles)) {
        await recordTransaction(
            `fund native ${name}`,
            "deployer",
            deployerSender.sendTransaction({ to: wallet.address, value: ROLE_NATIVE_FUNDING })
        );
    }

    await step(4, "Register Stove share assets, buy real stock through Gateway and fund scenario users");
    const totalPaired = stockFunding.requested;
    line(`STOVE FUNDING | ticker=${settings.ticker} requested=${formatEther(totalPaired)} shares cap=${formatEther(stockFunding.maximum)} shares`);
    const { stockToken, stockAbi } = await prepareStoveAssets({
        provider, deployer, deployment, config: deployConfig, settings, runDirectory,
        env: process.env, requiredStockAmount: totalPaired, recordTransaction, checkpoint, evidence
    });
    deployerSender.reset();
    // The settlement holder may also be a configured recipient; funding releases its impersonation.
    for (const account of [deployConfig.issuanceFeeRecipient, deployConfig.tradeFeeRecipient]) {
        await provider.send("anvil_impersonateAccount", [account]);
    }
    const paired = new Contract(stockToken, stockAbi, provider);
    const pairedFromDeployer = paired.connect(deployerSender);
    for (const [name, wallet] of Object.entries(roles)) {
        await recordTransaction(
            `distribute Stove ${settings.ticker} to ${name}`,
            "deployer",
            pairedFromDeployer.transfer(wallet.address, ROLE_PAIRED_FUNDING),
            decoders
        );
    }
    // Only after Stove acquisition, align the existing hourly Cook reference models.
    const referenceTimestamp = (await provider.getBlock("latest")).timestamp;
    const firstScenarioTimestamp = referenceTimestamp - (referenceTimestamp % 3600) + 3600;
    await provider.send("anvil_setBlockTimestampInterval", [1]);
    await provider.send("evm_setNextBlockTimestamp", [firstScenarioTimestamp]);
    await provider.send("evm_mine", []);
    evidence.configuration.blockTimestampInterval = 1;
    evidence.configuration.firstScenarioTimestamp = firstScenarioTimestamp;
    await snapshot("after role funding", {
        paired,
        token: null,
        core,
        factory,
        executor: deployment.system.executor,
        positionManager
    });

    await step(5, "Exercise public failure cases before market creation");
    const params = baseMarketParams(paired.target);
    const creatorFactory = factory.connect(roles.creator);
    await expectFailure(
        "create market with insufficient native fee",
        "creator",
        "IncorrectNativeFee",
        () => creatorFactory.createMarket.staticCall(params, { value: ISSUANCE_FEE - 1n }),
        factory.interface
    );
    await expectFailure(
        "create market with excessive native fee",
        "creator",
        "IncorrectNativeFee",
        () => creatorFactory.createMarket.staticCall(params, { value: ISSUANCE_FEE + 1n }),
        factory.interface
    );
    await expectFailure(
        "create market with unregistered paired asset",
        "creator",
        "InvalidPairedAsset",
        () =>
            creatorFactory.createMarket.staticCall(
                { ...params, pairedAsset: roles.observer.address },
                { value: ISSUANCE_FEE }
            ),
        factory.interface
    );
    await expectFailure(
        "create market with zero dev recipient",
        "creator",
        "InvalidDevRecipient",
        () =>
            creatorFactory.createMarket.staticCall(
                { ...params, devRecipient: "0x0000000000000000000000000000000000000000" },
                { value: ISSUANCE_FEE }
            ),
        factory.interface
    );

    await step(6, "Create market as a dedicated creator; creation remains separate from first buy");
    const creationPreview = await factory.previewCreation(params);
    const predictedToken = await factory.predictTokenAddress(roles.creator.address, params);
    line(`CREATION PREVIEW ${jsonValue(serializeResult(creationPreview))}`);
    line(`PREDICTED TOKEN ${predictedToken}`);
    const createReceipt = await recordTransaction(
        "create COOK market",
        "creator",
        creatorFactory.createMarket(params, { value: ISSUANCE_FEE, gasLimit: 4_000_000n }),
        decoders
    );
    if (!(await factory.isCookToken(predictedToken))) {
        throw new Error("predicted token was not registered by Factory");
    }
    const token = new Contract(predictedToken, tokenArtifact.abi, provider);
    const poolId = await factory.poolIdOf(predictedToken);
    line(`MARKET token=${predictedToken} poolId=${poolId} createTx=${createReceipt.hash}`);

    await checkExact("initial issuance fee recipient", await factory.issuanceFeeRecipient(), roles.issuanceRecipient.address);
    await checkExact("initial trade fee recipient", await factory.tradeFeeRecipient(), roles.tradeRecipient.address);
    await checkCondition("issuance and trade recipients are independent", roles.issuanceRecipient.address !== roles.tradeRecipient.address);
    await checkExact("market A accrues issuance fee before recipient transfer", await factory.nativeIssuanceFeesAccrued(), ISSUANCE_FEE);
    await expectFailure(
        "trade recipient cannot change issuance recipient",
        "tradeRecipient",
        "Unauthorized",
        () => factory.connect(roles.tradeRecipient).setIssuanceFeeRecipient.staticCall(roles.observer.address),
        factory.interface
    );
    await expectFailure(
        "issuance recipient cannot set zero recipient",
        "issuanceRecipient",
        "InvalidFeeRecipient",
        () => factory.connect(roles.issuanceRecipient).setIssuanceFeeRecipient.staticCall("0x0000000000000000000000000000000000000000"),
        factory.interface
    );
    const issuanceTransferReceipt = await recordTransaction(
        "issuance recipient transfers its role with accrued fees",
        "issuanceRecipient",
        factory.connect(roles.issuanceRecipient).setIssuanceFeeRecipient(roles.newIssuanceRecipient.address, { gasLimit: 100_000n }),
        decoders
    );
    const issuanceTransferEvent = findEvent(issuanceTransferReceipt, factory.interface, "IssuanceFeeRecipientChanged");
    await checkExact("issuance transfer records old recipient", issuanceTransferEvent.args.previousRecipient, roles.issuanceRecipient.address);
    await checkExact("issuance transfer records new recipient", issuanceTransferEvent.args.newRecipient, roles.newIssuanceRecipient.address);
    await checkExact("issuance recipient changes immediately", await factory.issuanceFeeRecipient(), roles.newIssuanceRecipient.address);
    await checkExact("issuance transfer leaves trade recipient unchanged", await factory.tradeFeeRecipient(), roles.tradeRecipient.address);
    await checkExact("issuance transfer preserves historical fees", await factory.nativeIssuanceFeesAccrued(), ISSUANCE_FEE);
    await expectFailure(
        "old issuance recipient cannot transfer again",
        "issuanceRecipient",
        "Unauthorized",
        () => factory.connect(roles.issuanceRecipient).setIssuanceFeeRecipient.staticCall(roles.observer.address),
        factory.interface
    );
    await expectFailure(
        "old issuance recipient cannot claim accrued fees",
        "issuanceRecipient",
        "Unauthorized",
        () => factory.connect(roles.issuanceRecipient).claimIssuanceFees.staticCall(),
        factory.interface
    );

    const paramsB = baseMarketParams(paired.target, {
        name: "COOK T02 Isolation Market B",
        symbol: "COOKT02B",
        tradeFeeBps: 300,
        holderWeight: 20,
        buybackWeight: 25,
        devWeight: 15,
        devRecipient: roles.devB.address
    });
    const creatorBFactory = factory.connect(roles.creatorB);
    const predictedTokenB = await factory.predictTokenAddress(roles.creatorB.address, paramsB);
    const createReceiptB = await recordTransaction(
        "create isolated COOK market B",
        "creatorB",
        creatorBFactory.createMarket(paramsB, { value: ISSUANCE_FEE, gasLimit: 4_000_000n }),
        decoders
    );
    const tokenB = new Contract(predictedTokenB, tokenArtifact.abi, provider);
    const poolIdB = await factory.poolIdOf(predictedTokenB);
    await checkCondition("market A and B token addresses differ", predictedTokenB !== predictedToken, {
        marketA: predictedToken,
        marketB: predictedTokenB
    });
    await checkCondition("market A and B pool IDs differ", poolIdB !== poolId, {
        marketA: poolId,
        marketB: poolIdB
    });
    line(`MARKET B token=${predictedTokenB} poolId=${poolIdB} createTx=${createReceiptB.hash}`);

    await step(7, "Approve the executor and execute independent multi-user trading");
    const executor = deployment.system.executor;
    const marketATradingRoles = [
        "creator",
        "firstBuyer",
        "traderA",
        "traderB",
        "liquidityProvider",
        "liquidityProviderB",
        "liquidityProviderC",
        "liquidityProviderD"
    ];
    for (const roleName of marketATradingRoles) {
        await recordTransaction(
            `approve paired for executor (${roleName})`,
            roleName,
            paired.connect(roles[roleName]).approve(executor, MaxUint256),
            decoders
        );
    }
    const firstBuy = await executeSwap({
        label: "third-party first buy",
        roleName: "firstBuyer",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(10n),
        decoders
    });
    if (firstBuy.receipt.hash === createReceipt.hash) {
        throw new Error("market creation and first buy must be separate transactions");
    }
    const creatorBuy = await executeSwap({
        label: "creator ordinary buy",
        roleName: "creator",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(15n),
        decoders
    });
    const traderABuy = await executeSwap({
        label: "trader A buy",
        roleName: "traderA",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(12n),
        decoders
    });
    const traderBBuy = await executeSwap({
        label: "trader B buy",
        roleName: "traderB",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(8n),
        decoders
    });
    const lpABuy = await executeSwap({
        label: "liquidity provider buy",
        roleName: "liquidityProvider",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(20n),
        decoders
    });

    const lpBBuy = await executeSwap({
        label: "liquidity provider B buy",
        roleName: "liquidityProviderB",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(12n),
        decoders
    });
    const lpCBuy = await executeSwap({
        label: "liquidity provider C buy",
        roleName: "liquidityProviderC",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(10n),
        decoders
    });
    const lpDBuy = await executeSwap({
        label: "liquidity provider D buy",
        roleName: "liquidityProviderD",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(6n),
        decoders
    });

    for (const roleName of marketATradingRoles) {
        await recordTransaction(
            `approve MEME for executor (${roleName})`,
            roleName,
            token.connect(roles[roleName]).approve(executor, MaxUint256),
            decoders
        );
    }
    const creatorSellAmount = (await token.balanceOf(roles.creator.address)) / 4n;
    const traderASellAmount = (await token.balanceOf(roles.traderA.address)) / 3n;
    const creatorSell = await executeSwap({
        label: "creator ordinary sell",
        roleName: "creator",
        core,
        tokenAddress: predictedToken,
        buyMeme: false,
        amount: creatorSellAmount,
        decoders
    });
    const traderASell = await executeSwap({
        label: "trader A partial sell",
        roleName: "traderA",
        core,
        tokenAddress: predictedToken,
        buyMeme: false,
        amount: traderASellAmount,
        decoders
    });

    const historicalPlatformA = (await core.accounting(predictedToken)).platformClaimable;
    await checkCondition("market A has historical platform trade fees before transfer", historicalPlatformA > 0n, { historicalPlatformA });
    for (const roleName of ["creatorB", "firstBuyerB"]) {
        await recordTransaction(
            `approve paired for executor market B (${roleName})`,
            roleName,
            paired.connect(roles[roleName]).approve(executor, MaxUint256),
            decoders
        );
    }
    const marketBFirstBuy = await executeSwap({
        label: "market B third-party first buy",
        roleName: "firstBuyerB",
        core,
        tokenAddress: predictedTokenB,
        buyMeme: true,
        amount: pairedTradeAmount(5n),
        decoders
    });
    const historicalPlatformB = (await core.accounting(predictedTokenB)).platformClaimable;
    await checkCondition("market B has historical platform trade fees before transfer", historicalPlatformB > 0n, { historicalPlatformB });
    await expectFailure(
        "issuance recipient cannot change trade recipient",
        "newIssuanceRecipient",
        "Unauthorized",
        () => factory.connect(roles.newIssuanceRecipient).setTradeFeeRecipient.staticCall(roles.observer.address),
        factory.interface
    );
    await expectFailure(
        "trade recipient cannot set zero recipient",
        "tradeRecipient",
        "InvalidFeeRecipient",
        () => factory.connect(roles.tradeRecipient).setTradeFeeRecipient.staticCall("0x0000000000000000000000000000000000000000"),
        factory.interface
    );
    const tradeTransferReceipt = await recordTransaction(
        "trade recipient transfers all markets and historical fees",
        "tradeRecipient",
        factory.connect(roles.tradeRecipient).setTradeFeeRecipient(roles.newTradeRecipient.address, { gasLimit: 100_000n }),
        decoders
    );
    const tradeTransferEvent = findEvent(tradeTransferReceipt, factory.interface, "TradeFeeRecipientChanged");
    await checkExact("trade transfer records old recipient", tradeTransferEvent.args.previousRecipient, roles.tradeRecipient.address);
    await checkExact("trade transfer records new recipient", tradeTransferEvent.args.newRecipient, roles.newTradeRecipient.address);
    await checkExact("trade recipient changes immediately", await factory.tradeFeeRecipient(), roles.newTradeRecipient.address);
    await checkExact("trade transfer leaves issuance recipient unchanged", await factory.issuanceFeeRecipient(), roles.newIssuanceRecipient.address);
    await checkExact("trade transfer preserves historical market A fees", (await core.accounting(predictedToken)).platformClaimable, historicalPlatformA);
    await checkExact("trade transfer preserves historical market B fees", (await core.accounting(predictedTokenB)).platformClaimable, historicalPlatformB);
    await expectFailure(
        "old trade recipient cannot transfer again",
        "tradeRecipient",
        "Unauthorized",
        () => factory.connect(roles.tradeRecipient).setTradeFeeRecipient.staticCall(roles.observer.address),
        factory.interface
    );
    await factory.connect(roles.newIssuanceRecipient).setIssuanceFeeRecipient.staticCall(roles.observer.address);
    await factory.connect(roles.newTradeRecipient).setTradeFeeRecipient.staticCall(roles.observer.address);
    await checkCondition("both new recipients own further transfer permission", true);

    const marketBCreatorBuy = await executeSwap({
        label: "market B creator ordinary buy",
        roleName: "creatorB",
        core,
        tokenAddress: predictedTokenB,
        buyMeme: true,
        amount: pairedTradeAmount(7n),
        decoders
    });

    const marketAInitialTrades = [
        firstBuy,
        creatorBuy,
        traderABuy,
        traderBBuy,
        lpABuy,
        lpBBuy,
        lpCBuy,
        lpDBuy,
        creatorSell,
        traderASell
    ];
    let marketATradeFees = marketAInitialTrades.reduce((sum, trade) => sum + trade.preview.cookFee, 0n);
    const marketALpDonated = marketAInitialTrades.reduce(
        (sum, trade) => sum + findEvents(trade.receipt, core.interface, "LpRewardsDonated")
            .reduce((amount, event) => amount + event.args.amount, 0n),
        0n
    );
    const marketBTradeFees = marketBFirstBuy.preview.cookFee + marketBCreatorBuy.preview.cookFee;
    const expectedTradeA = tradeEntitlements(marketATradeFees, {
        holderWeight: 30,
        buybackWeight: 20,
        devWeight: 10
    });
    const expectedTradeB = tradeEntitlements(marketBTradeFees, {
        holderWeight: 20,
        buybackWeight: 25,
        devWeight: 15
    });
    const accountingAfterTradesA = await core.accounting(predictedToken);
    const accountingAfterTradesB = await core.accounting(predictedTokenB);
    await checkExact("market A cumulative trade fees", accountingAfterTradesA.cumulativeTradeFees, marketATradeFees);
    await checkExact("market A LP allocation donated to V4", marketALpDonated, expectedTradeA.lp);
    await checkExact("market A holder allocation", accountingAfterTradesA.holderCollecting, expectedTradeA.holder);
    await checkExact("market A buyback allocation", accountingAfterTradesA.buybackBudget, expectedTradeA.buyback);
    await checkExact("market A dev allocation", accountingAfterTradesA.devClaimable, expectedTradeA.dev);
    await checkExact("market A platform allocation", accountingAfterTradesA.platformClaimable, expectedTradeA.platform);
    await checkExact("market A trade reserve", accountingAfterTradesA.tradeSplitReserve, expectedTradeA.reserve);
    await checkExact("market B cumulative trade fees", accountingAfterTradesB.cumulativeTradeFees, marketBTradeFees);
    const marketBLpDonated = [marketBFirstBuy, marketBCreatorBuy].reduce(
        (sum, trade) => sum + findEvents(trade.receipt, core.interface, "LpRewardsDonated")
            .reduce((amount, event) => amount + event.args.amount, 0n),
        0n
    );
    await checkExact("market B LP allocation donated to V4", marketBLpDonated, expectedTradeB.lp);
    await checkExact("market B holder allocation", accountingAfterTradesB.holderCollecting, expectedTradeB.holder);
    await checkExact("market B buyback allocation", accountingAfterTradesB.buybackBudget, expectedTradeB.buyback);
    await checkExact("market B dev allocation", accountingAfterTradesB.devClaimable, expectedTradeB.dev);
    await checkExact("market B platform allocation", accountingAfterTradesB.platformClaimable, expectedTradeB.platform);
    await checkExact("market B trade reserve", accountingAfterTradesB.tradeSplitReserve, expectedTradeB.reserve);

    await step(8, "Transfer MEME between users and establish a holder position");
    const holderTransfer = (await token.balanceOf(roles.firstBuyer.address)) / 3n;
    await recordTransaction(
        "first buyer transfers MEME to holder",
        "firstBuyer",
        token.connect(roles.firstBuyer).transfer(roles.holder.address, holderTransfer),
        decoders
    );
    const holderBTransfer = (await token.balanceOf(roles.firstBuyer.address)) / 4n;
    await recordTransaction(
        "first buyer transfers MEME to holder B",
        "firstBuyer",
        token.connect(roles.firstBuyer).transfer(roles.holderB.address, holderBTransfer),
        decoders
    );
    const holderCTransfer = (await token.balanceOf(roles.traderA.address)) / 5n;
    await recordTransaction(
        "trader A transfers MEME to holder C",
        "traderA",
        token.connect(roles.traderA).transfer(roles.holderC.address, holderCTransfer),
        decoders
    );
    const holderDTransfer = (await token.balanceOf(roles.traderB.address)) / 5n;
    await recordTransaction(
        "trader B transfers MEME to holder D",
        "traderB",
        token.connect(roles.traderB).transfer(roles.holderD.address, holderDTransfer),
        decoders
    );

    const marketAEligibleHolderRoles = [
        "creator",
        "firstBuyer",
        "traderA",
        "traderB",
        "holder",
        "holderB",
        "holderC",
        "holderD",
        "holderE",
        "liquidityProvider",
        "liquidityProviderB",
        "liquidityProviderC",
        "liquidityProviderD"
    ];

    await step(9, "Add a full-range external LP position through official PositionManager");
    const market = await core.market(predictedToken);
    const token0 = BigInt(predictedToken) < BigInt(paired.target) ? predictedToken : paired.target;
    const token1 = token0 === predictedToken ? paired.target : predictedToken;
    const poolKey = {
        currency0: token0,
        currency1: token1,
        fee: 0,
        tickSpacing: 60,
        hooks: core.target
    };
    const tickLower = -887_220;
    const tickUpper = 887_220;
    const slot0 = await stateView.getSlot0(market.poolId);
    let centerTick = Number(slot0.tick) - (Number(slot0.tick) % 60);
    if (Number(slot0.tick) % 60 < 0) centerTick -= 60;
    const lpDefinitions = [
        { name: "fullA", roleName: "liquidityProvider", lower: tickLower, upper: tickUpper, divisor: 4n },
        { name: "fullB", roleName: "liquidityProviderB", lower: tickLower, upper: tickUpper, divisor: 8n },
        { name: "activeNarrow", roleName: "liquidityProviderC", lower: centerTick - 1_200, upper: centerTick + 1_200, divisor: 6n },
        { name: "inactiveBelow", roleName: "liquidityProviderD", lower: centerTick - 4_800, upper: centerTick - 3_600, divisor: 6n }
    ];

    for (const definition of lpDefinitions) {
        for (const asset of [paired, token]) {
            await recordTransaction(
                `${definition.name}: approve Permit2 for ${asset.target}`,
                definition.roleName,
                asset.connect(roles[definition.roleName]).approve(PERMIT2, MaxUint256),
                decoders
            );
            await recordTransaction(
                `${definition.name}: Permit2 approves PositionManager for ${asset.target}`,
                definition.roleName,
                permit2
                    .connect(roles[definition.roleName])
                    .approve(asset.target, POSITION_MANAGER, MAX_UINT160, MAX_UINT48)
            );
        }
    }

    const lpPositions = [];
    for (const definition of lpDefinitions) {
        const actor = roles[definition.roleName];
        const amount0 =
            token0 === predictedToken
                ? (await token.balanceOf(actor.address)) / definition.divisor
                : (await paired.balanceOf(actor.address)) / definition.divisor;
        const amount1 =
            token1 === predictedToken
                ? (await token.balanceOf(actor.address)) / definition.divisor
                : (await paired.balanceOf(actor.address)) / definition.divisor;
        const liquidity = liquidityForAmounts(
            slot0.sqrtPriceX96,
            sqrtRatioAtTickApprox(definition.lower),
            sqrtRatioAtTickApprox(definition.upper),
            amount0,
            amount1
        );
        if (liquidity <= 0n) throw new Error(`${definition.name} calculated LP liquidity is zero`);
        const tokenId = await positionManager.nextTokenId();
        const mintPlan = mintPositionPlan({
            poolKey,
            tickLower: definition.lower,
            tickUpper: definition.upper,
            liquidity,
            owner: actor.address,
            currency0: token0,
            currency1: token1
        });
        line(`LP PLAN ${jsonValue({ ...definition, tokenId, amount0, amount1, liquidity, currentTick: slot0.tick })}`);
        await recordTransaction(
            `mint ${definition.name} external LP position`,
            definition.roleName,
            positionManager
                .connect(actor)
                .modifyLiquidities(mintPlan, await latestDeadline(), { gasLimit: 1_500_000n }),
            [coreInterface, tokenInterface, erc20Interface, erc721Interface]
        );
        await checkExact(`${definition.name} NFT owner`, await positionManager.ownerOf(tokenId), actor.address);
        await checkExact(`${definition.name} liquidity`, await positionManager.getPositionLiquidity(tokenId), liquidity);
        lpPositions.push({ ...definition, tokenId, liquidity, ownerRole: definition.roleName });
    }

    for (const position of lpPositions) {
        const immediate = await collectLpPosition({
            label: `${position.name}: immediate collect cannot take prior rewards`,
            roleName: position.ownerRole,
            tokenId: position.tokenId,
            positionManager,
            paired,
            token,
            token0,
            token1,
            decoders: [coreInterface, tokenInterface, erc20Interface]
        });
        await checkExact(`${position.name} immediate paired reward`, immediate.pairedDelta, 0n);
        await checkExact(`${position.name} immediate MEME reward`, immediate.memeDelta, 0n);
    }

    const fullA = lpPositions[0];
    await recordTransaction(
        "transfer fullA LP NFT to observer",
        fullA.ownerRole,
        positionManager
            .connect(roles[fullA.ownerRole])
            .safeTransferFrom(roles[fullA.ownerRole].address, roles.observer.address, fullA.tokenId),
        [erc721Interface]
    );
    fullA.ownerRole = "observer";
    await checkExact("fullA NFT transferred owner", await positionManager.ownerOf(fullA.tokenId), roles.observer.address);
    await snapshot("after trades and external LP", {
        paired,
        token,
        core,
        factory,
        executor,
        positionManager,
        lpTokenId: fullA.tokenId
    });

    await step(10, "Advance through half and full holder release windows");
    const firstTradeBlock = await provider.getBlock(firstBuy.receipt.blockNumber);
    const releaseBucketStart = firstTradeBlock.timestamp - (firstTradeBlock.timestamp % 3600);
    const halfTarget = releaseBucketStart + 5_400;
    const halfStart = await provider.getBlock("latest");
    const { before: beforeHalf, after: atHalf } = await advanceTimeAndMine(
        Math.max(1, halfTarget - halfStart.timestamp)
    );
    const eligibleSupplyBeforeHalfTransfer = await token.eligibleSupply();
    const dividendIndexBeforeHalfTransfer = await token.dividendIndex();
    const numeratorRemainderBeforeHalfTransfer = await token.holderNumeratorRemainder();
    const holderBalanceBeforeHalfTransfer = await token.balanceOf(roles.holder.address);
    const [holderCheckpointBeforeHalfTransfer, holderClaimableBeforeHalfTransfer, holderRemainderBeforeHalfTransfer] =
        await token.holderState(roles.holder.address);
    const [, lateEntrantClaimableBeforeHalfTransfer, lateEntrantRemainderBeforeHalfTransfer] =
        await token.holderState(roles.holderE.address);
    await checkExact("late entrant starts without MEME", await token.balanceOf(roles.holderE.address), 0n);
    await checkExact("late entrant starts without stored dividends", lateEntrantClaimableBeforeHalfTransfer, 0n);
    await checkExact("late entrant starts without personal dividend remainder", lateEntrantRemainderBeforeHalfTransfer, 0n);
    const lateEntryAmount = holderBalanceBeforeHalfTransfer / 2n;
    const halfTransferReceipt = await recordTransaction(
        "half-window holder transfers MEME to late entrant holder E",
        "holder",
        token.connect(roles.holder).transfer(roles.holderE.address, lateEntryAmount),
        decoders
    );
    const halfTransferBlock = await provider.getBlock(halfTransferReceipt.blockNumber);
    const firstReleaseStart = releaseBucketStart + 3_600;
    const firstElapsed = Math.min(3_600, Math.max(0, halfTransferBlock.timestamp - firstReleaseStart));
    const firstWindowHolderBudget = expectedTradeA.holder;
    const independentlyVestedAtTransfer =
        (firstWindowHolderBudget * BigInt(firstElapsed)) / 3_600n;
    const halfScaled =
        independentlyVestedAtTransfer * HOLDER_INDEX_SCALE
        + numeratorRemainderBeforeHalfTransfer;
    const expectedHalfIndexDelta = halfScaled / eligibleSupplyBeforeHalfTransfer;
    const expectedHalfIndex = dividendIndexBeforeHalfTransfer + expectedHalfIndexDelta;
    await checkExact(
        "first holder window half-release index advancement",
        await token.dividendIndex(),
        expectedHalfIndex,
        {
            firstWindowHolderBudget,
            firstElapsed,
            independentlyVestedAtTransfer,
            eligibleSupplyBeforeHalfTransfer
        }
    );
    const holderScaledAtHalfTransfer =
        holderBalanceBeforeHalfTransfer * (expectedHalfIndex - holderCheckpointBeforeHalfTransfer)
        + holderRemainderBeforeHalfTransfer;
    const [holderCheckpointAfterHalfTransfer, holderClaimableAfterHalfTransfer, holderRemainderAfterHalfTransfer] =
        await token.holderState(roles.holder.address);
    await checkExact("transferring holder checkpoints the half-window index", holderCheckpointAfterHalfTransfer, expectedHalfIndex);
    await checkExact(
        "transferring holder preserves dividends earned before transfer",
        holderClaimableAfterHalfTransfer,
        holderClaimableBeforeHalfTransfer + holderScaledAtHalfTransfer / HOLDER_INDEX_SCALE
    );
    await checkExact(
        "transferring holder preserves personal dividend remainder",
        holderRemainderAfterHalfTransfer,
        holderScaledAtHalfTransfer % HOLDER_INDEX_SCALE
    );
    const [lateEntrantCheckpointAfterHalfTransfer] = await token.holderState(roles.holderE.address);
    await checkExact("late entrant checkpoints the half-window index", lateEntrantCheckpointAfterHalfTransfer, expectedHalfIndex);
    await checkExact("late entrant receives no dividends earned before entry", await token.pendingDividends(roles.holderE.address), 0n);
    const fullTarget = releaseBucketStart + 7_201;
    const fullStart = await provider.getBlock("latest");
    const { after: timeAfter } = await advanceTimeAndMine(
        Math.max(1, fullTarget - fullStart.timestamp)
    );
    const firstWindowModel = {
        budget: firstWindowHolderBudget,
        vestedAtTransfer: independentlyVestedAtTransfer,
        remainingAtFullRelease: firstWindowHolderBudget - independentlyVestedAtTransfer,
        indexAfterHalfTransfer: await token.dividendIndex(),
        eligibleSupplyBeforeFullRelease: await token.eligibleSupply(),
        numeratorRemainderBeforeFullRelease: await token.holderNumeratorRemainder()
    };
    evidence.steps.at(-1).details = {
        releaseBucketStart,
        timestampBefore: beforeHalf.timestamp,
        halfTimestamp: atHalf.timestamp,
        timestampAfter: timeAfter.timestamp,
        elapsed: timeAfter.timestamp - beforeHalf.timestamp,
        minedBlock: timeAfter.number,
        minedBlockHash: timeAfter.hash
    };
    line(`TIME ADVANCE ${jsonValue(evidence.steps.at(-1).details)}`);
    await checkpoint();

    await step(11, "Trigger post-window accounting and claim holder/LP rewards");
    const activeLiquidityBeforeFirstDonation = await stateView.getLiquidity(poolId);
    const postWindowTrade = await executeSwap({
        label: "post-window trader B buy",
        roleName: "traderB",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(1n),
        decoders
    });
    marketATradeFees += postWindowTrade.preview.cookFee;
    const firstDonation = findEvents(
        postWindowTrade.receipt,
        core.interface,
        "LpRewardsDonated"
    ).reduce((sum, item) => sum + item.args.amount, 0n);
    const firstFeeGrowthDelta = (firstDonation * Q128) / activeLiquidityBeforeFirstDonation;
    const expectedFullIndexDelta =
        (
            firstWindowModel.remainingAtFullRelease * HOLDER_INDEX_SCALE
            + firstWindowModel.numeratorRemainderBeforeFullRelease
        ) / firstWindowModel.eligibleSupplyBeforeFullRelease;
    await checkExact(
        "first holder window full-release index advancement",
        await token.dividendIndex(),
        firstWindowModel.indexAfterHalfTransfer + expectedFullIndexDelta,
        { firstWindowModel, expectedFullIndexDelta }
    );
    const firstHolderClaims = await claimAllHolders({
        label: "first release window",
        holderRoleNames: marketAEligibleHolderRoles,
        token,
        core,
        paired,
        tokenAddress: predictedToken,
        decoders
    });
    await checkCondition("multiple holders received first-window dividends", firstHolderClaims.results.filter((item) => item.actual > 0n).length >= 5, {
        positiveClaimants: firstHolderClaims.results.filter((item) => item.actual > 0n).map((item) => item.roleName)
    });
    await checkCondition(
        "first holder window aggregate matches independent budget within per-holder dust",
        absoluteDifference(firstHolderClaims.totalActual, firstWindowHolderBudget)
            <= BigInt(marketAEligibleHolderRoles.length),
        {
            actual: firstHolderClaims.totalActual,
            independentBudget: firstWindowHolderBudget,
            dust: absoluteDifference(firstHolderClaims.totalActual, firstWindowHolderBudget)
        }
    );

    const oldFullAOwnerBefore = await paired.balanceOf(roles.liquidityProvider.address);
    const firstLpClaims = [];
    for (const position of lpPositions) {
        firstLpClaims.push(
            await collectLpPosition({
                label: `${position.name}: first reward-window collect`,
                roleName: position.ownerRole,
                tokenId: position.tokenId,
                positionManager,
                paired,
                token,
                token0,
                token1,
                decoders: [coreInterface, tokenInterface, erc20Interface]
            })
        );
    }
    await checkExact(
        "transferred fullA old owner receives no later paired reward",
        await paired.balanceOf(roles.liquidityProvider.address),
        oldFullAOwnerBefore
    );
    const fullAClaim = firstLpClaims[0];
    const fullBClaim = firstLpClaims[1];
    const activeClaim = firstLpClaims[2];
    const inactiveClaim = firstLpClaims[3];
    await checkCondition("fullA receives LP rewards", fullAClaim.pairedDelta + fullAClaim.memeDelta > 0n, fullAClaim);
    await checkCondition("fullB receives LP rewards", fullBClaim.pairedDelta + fullBClaim.memeDelta > 0n, fullBClaim);
    await checkCondition("active narrow LP receives rewards", activeClaim.pairedDelta + activeClaim.memeDelta > 0n, activeClaim);
    await checkExact("inactive LP paired reward is zero", inactiveClaim.pairedDelta, 0n);
    await checkExact("inactive LP MEME reward is zero", inactiveClaim.memeDelta, 0n);
    for (const [position, claim] of lpPositions.slice(0, 3).map((position, index) => [position, firstLpClaims[index]])) {
        const expectedPairedReward = (firstFeeGrowthDelta * position.liquidity) / Q128;
        await checkExact(
            `${position.name} first-window absolute LP reward`,
            claim.pairedDelta,
            expectedPairedReward,
            { firstDonation, activeLiquidityBeforeFirstDonation, firstFeeGrowthDelta }
        );
    }
    const proportionalTolerance = lpPositions[0].liquidity + lpPositions[1].liquidity;
    const pairedCrossDifference = absoluteDifference(
        fullAClaim.pairedDelta * lpPositions[1].liquidity,
        fullBClaim.pairedDelta * lpPositions[0].liquidity
    );
    await checkCondition("identical full-range LP paired rewards are proportional", pairedCrossDifference <= proportionalTolerance, {
        pairedCrossDifference,
        tolerance: proportionalTolerance,
        fullA: fullAClaim,
        fullB: fullBClaim
    });
    const tickAfterFirstWindow = Number((await stateView.getSlot0(market.poolId)).tick);
    await checkCondition(
        "active narrow position remained in range",
        tickAfterFirstWindow >= lpPositions[2].lower && tickAfterFirstWindow < lpPositions[2].upper,
        { tickAfterFirstWindow, lower: lpPositions[2].lower, upper: lpPositions[2].upper }
    );
    await checkCondition(
        "inactive position remained below current price",
        tickAfterFirstWindow > lpPositions[3].upper,
        { tickAfterFirstWindow, upper: lpPositions[3].upper }
    );

    const collectPlan = decreasePositionPlan({
        tokenId: fullA.tokenId,
        liquidity: 0n,
        currency0: token0,
        currency1: token1
    });

    await step(12, "Exit one LP, run a second holder window, and verify new LP fees");
    const fullB = lpPositions[1];
    const fullBDecreasePlan = decreasePositionPlan({
        tokenId: fullB.tokenId,
        liquidity: fullB.liquidity,
        currency0: token0,
        currency1: token1
    });
    await recordTransaction(
        "fullB exits before later trades",
        fullB.ownerRole,
        positionManager
            .connect(roles[fullB.ownerRole])
            .modifyLiquidities(fullBDecreasePlan, await latestDeadline(), { gasLimit: 1_000_000n }),
        [coreInterface, tokenInterface, erc20Interface]
    );
    await checkExact("fullB liquidity after early exit", await positionManager.getPositionLiquidity(fullB.tokenId), 0n);
    const fullBBurnPlan = burnPositionPlan({
        tokenId: fullB.tokenId,
        currency0: token0,
        currency1: token1
    });
    const fullBBurnReceipt = await recordTransaction(
        "burn fullB LP NFT after early exit",
        fullB.ownerRole,
        positionManager
            .connect(roles[fullB.ownerRole])
            .modifyLiquidities(fullBBurnPlan, await latestDeadline(), { gasLimit: 500_000n }),
        [coreInterface, tokenInterface, erc20Interface, erc721Interface]
    );
    const fullBBurnEvent = findEvent(fullBBurnReceipt, erc721Interface.interface, "Transfer");
    await checkExact(
        "fullB NFT burn recipient",
        fullBBurnEvent.args.to,
        "0x0000000000000000000000000000000000000000"
    );
    fullB.exited = true;

    const activeLiquidityBeforeSecondIncomeTrade = await stateView.getLiquidity(poolId);
    const secondWindowIncomeTrade = await executeSwap({
        label: "second-window income trade",
        roleName: "traderA",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(3n),
        decoders
    });
    marketATradeFees += secondWindowIncomeTrade.preview.cookFee;
    const secondIncomeDonation = findEvents(
        secondWindowIncomeTrade.receipt,
        core.interface,
        "LpRewardsDonated"
    ).reduce((sum, item) => sum + item.args.amount, 0n);
    const tradeEntitlementsBeforeSecondTrigger = tradeEntitlements(marketATradeFees, {
        holderWeight: 30,
        buybackWeight: 20,
        devWeight: 10
    });
    const secondWindowHolderBudget =
        tradeEntitlementsBeforeSecondTrigger.holder - expectedTradeA.holder;
    const secondWindowIndexBeforeRelease = await token.dividendIndex();
    const secondWindowRemainderBeforeRelease = await token.holderNumeratorRemainder();
    const secondWindowSupplyBeforeRelease = await token.eligibleSupply();
    const { before: secondWindowBefore } = await advanceTimeAndMine(7_201);
    const activeLiquidityBeforeSecondDonation = await stateView.getLiquidity(poolId);
    const secondWindowTrigger = await executeSwap({
        label: "second-window release trigger trade",
        roleName: "traderB",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(1n),
        decoders
    });
    marketATradeFees += secondWindowTrigger.preview.cookFee;
    const expectedSecondWindowIndexDelta =
        (
            secondWindowHolderBudget * HOLDER_INDEX_SCALE
            + secondWindowRemainderBeforeRelease
        ) / secondWindowSupplyBeforeRelease;
    await checkExact(
        "second holder window full-release index advancement",
        await token.dividendIndex(),
        secondWindowIndexBeforeRelease + expectedSecondWindowIndexDelta,
        {
            secondWindowHolderBudget,
            secondWindowRemainderBeforeRelease,
            secondWindowSupplyBeforeRelease
        }
    );
    const secondTriggerDonation = findEvents(
        secondWindowTrigger.receipt,
        core.interface,
        "LpRewardsDonated"
    ).reduce((sum, item) => sum + item.args.amount, 0n);
    await checkExact(
        "active liquidity unchanged between second-window trades",
        activeLiquidityBeforeSecondDonation,
        activeLiquidityBeforeSecondIncomeTrade
    );
    const secondFeeGrowthDelta =
        (secondIncomeDonation * Q128) / activeLiquidityBeforeSecondIncomeTrade
        + (secondTriggerDonation * Q128) / activeLiquidityBeforeSecondDonation;
    const secondWindowAfter = await provider.getBlock("latest");
    evidence.steps.at(-1).details = {
        timestampBefore: secondWindowBefore.timestamp,
        timestampAfter: secondWindowAfter.timestamp,
        elapsed: secondWindowAfter.timestamp - secondWindowBefore.timestamp,
        exitedLp: fullB.tokenId
    };
    await checkpoint();

    const secondHolderClaims = await claimAllHolders({
        label: "second release window",
        holderRoleNames: marketAEligibleHolderRoles,
        token,
        core,
        paired,
        tokenAddress: predictedToken,
        decoders
    });
    await checkCondition("multiple holders received second-window dividends", secondHolderClaims.results.filter((item) => item.actual > 0n).length >= 5, {
        positiveClaimants: secondHolderClaims.results.filter((item) => item.actual > 0n).map((item) => item.roleName)
    });
    await checkCondition(
        "second holder window aggregate matches independent budget within per-holder dust",
        absoluteDifference(secondHolderClaims.totalActual, secondWindowHolderBudget)
            <= BigInt(marketAEligibleHolderRoles.length),
        {
            actual: secondHolderClaims.totalActual,
            independentBudget: secondWindowHolderBudget,
            dust: absoluteDifference(secondHolderClaims.totalActual, secondWindowHolderBudget)
        }
    );

    const tickBeforeSecondLpClaims = Number((await stateView.getSlot0(market.poolId)).tick);
    await checkCondition(
        "active narrow position remains in range for second LP window",
        tickBeforeSecondLpClaims >= lpPositions[2].lower
            && tickBeforeSecondLpClaims < lpPositions[2].upper,
        { tickBeforeSecondLpClaims, lower: lpPositions[2].lower, upper: lpPositions[2].upper }
    );
    await checkCondition(
        "inactive position remains below price for second LP window",
        tickBeforeSecondLpClaims > lpPositions[3].upper,
        { tickBeforeSecondLpClaims, upper: lpPositions[3].upper }
    );
    const exitedLpBalanceBeforeOtherClaims = await paired.balanceOf(roles[fullB.ownerRole].address);
    const secondLpClaims = [];
    for (const position of lpPositions.filter((item) => !item.exited)) {
        secondLpClaims.push(
            await collectLpPosition({
                label: `${position.name}: second reward-window collect`,
                roleName: position.ownerRole,
                tokenId: position.tokenId,
                positionManager,
                paired,
                token,
                token0,
                token1,
                decoders: [coreInterface, tokenInterface, erc20Interface]
            })
        );
    }
    await checkExact(
        "exited fullB receives no second-window LP reward",
        await paired.balanceOf(roles[fullB.ownerRole].address),
        exitedLpBalanceBeforeOtherClaims
    );
    await checkCondition(
        "remaining active LPs receive second-window rewards",
        secondLpClaims.slice(0, 2).every((item) => item.pairedDelta + item.memeDelta > 0n),
        { secondLpClaims }
    );
    await checkExact("inactive LP second-window paired reward", secondLpClaims[2].pairedDelta, 0n);
    await checkExact("inactive LP second-window MEME reward", secondLpClaims[2].memeDelta, 0n);
    for (const [position, claim] of lpPositions
        .filter((item) => !item.exited)
        .slice(0, 2)
        .map((position, index) => [position, secondLpClaims[index]])) {
        const expectedPairedReward = (secondFeeGrowthDelta * position.liquidity) / Q128;
        await checkExact(
            `${position.name} second-window absolute LP reward`,
            claim.pairedDelta,
            expectedPairedReward,
            { secondIncomeDonation, secondTriggerDonation, activeLiquidityBeforeSecondDonation, secondFeeGrowthDelta }
        );
    }

    await step(13, "Settle locked launch-position fees to the fixed Creator");
    const coreCaller = core.connect(roles.buybackCaller);
    const accountingBeforeSettlement = await core.accounting(predictedToken);
    const creatorBeforeSettlement = await core.creatorClaimable(predictedToken);
    const liabilityBeforeSettlement = await core.pairedAssetLiability(paired.target);
    const supplyBeforeSettlement = await token.totalSupply();
    const settlementPreview = await coreCaller.settleLaunchPosition.staticCall(predictedToken);
    line(`LAUNCH SETTLEMENT preview=${jsonValue(serializeResult(settlementPreview))}`);
    const settlementReceipt = await recordTransaction(
        "settle launch position",
        "buybackCaller",
        coreCaller.settleLaunchPosition(predictedToken, { gasLimit: 1_000_000n }),
        decoders
    );
    const settlementEvent = findEvent(settlementReceipt, core.interface, "CreatorRewardsAccrued");
    await checkExact("launch paired preview matches event", settlementPreview.pairedRevenue, settlementEvent.args.pairedAmount);
    await checkExact("launch MEME preview matches event", settlementPreview.memeRevenue, settlementEvent.args.memeAmount);
    await checkCondition("launch position accrued Creator income", settlementPreview.pairedRevenue + settlementPreview.memeRevenue > 0n);
    const accountingAfterSettlement = await core.accounting(predictedToken);
    await checkExact(
        "launch cumulative paired revenue delta",
        accountingAfterSettlement.cumulativeLaunchRevenue - accountingBeforeSettlement.cumulativeLaunchRevenue,
        settlementPreview.pairedRevenue
    );
    await checkExact(
        "launch settlement leaves Dev entitlement unchanged",
        accountingAfterSettlement.devClaimable - accountingBeforeSettlement.devClaimable,
        0n
    );
    await checkExact(
        "launch settlement leaves buyback budget unchanged",
        accountingAfterSettlement.buybackBudget - accountingBeforeSettlement.buybackBudget,
        0n
    );
    await checkExact(
        "launch settlement leaves holder allocation unchanged",
        accountingAfterSettlement.holderCollecting - accountingBeforeSettlement.holderCollecting,
        0n
    );
    await checkExact(
        "launch settlement adds only paired revenue to Core liability",
        (await core.pairedAssetLiability(paired.target)) - liabilityBeforeSettlement,
        settlementPreview.pairedRevenue
    );
    await checkExact("launch settlement does not burn MEME", await token.totalSupply(), supplyBeforeSettlement);
    const creatorAfterSettlement = await core.creatorClaimable(predictedToken);
    await checkExact(
        "Creator paired claimable delta",
        creatorAfterSettlement.pairedAmount - creatorBeforeSettlement.pairedAmount,
        settlementPreview.pairedRevenue
    );
    await checkExact(
        "Creator MEME claimable delta",
        creatorAfterSettlement.memeAmount - creatorBeforeSettlement.memeAmount,
        settlementPreview.memeRevenue
    );
    await expectFailure(
        "non-Creator cannot claim launch-position income",
        "observer",
        "UnauthorizedCallback",
        () => core.connect(roles.observer).claimCreatorIncome.staticCall(predictedToken),
        core.interface
    );

    // Local fault injection tests insolvency handling without a mock issuer or storage edits.
    // This is not a claim that a public caller can transfer the Core's backing.
    const holderBClaimable = await core.pendingHolderDividends(predictedTokenB, roles.firstBuyerB.address);
    const payoutAmounts = [
        holderBClaimable,
        accountingAfterSettlement.devClaimable,
        accountingAfterSettlement.platformClaimable,
        creatorAfterSettlement.pairedAmount
    ];
    const backingBeforeLoss = await paired.balanceOf(core.target);
    const stockSupplyBeforeLoss = await paired.totalSupply();
    const sharedLiability = await core.pairedAssetLiability(paired.target);
    const impairedBalance = sharedLiability - 1n;
    await checkCondition("all four payout paths have positive claims below remaining cash", payoutAmounts.every((amount) => amount > 0n && amount <= impairedBalance), { payoutAmounts, impairedBalance });
    await checkCondition("Core is fully backed before local deficit injection", backingBeforeLoss >= sharedLiability);
    const issuerLoss = backingBeforeLoss - impairedBalance;
    const coreNativeBeforeFault = await provider.getBalance(core.target);
    await provider.send("anvil_impersonateAccount", [core.target]);
    await provider.send("anvil_setBalance", [core.target, `0x${ROLE_NATIVE_FUNDING.toString(16)}`]);
    try {
        const coreSigner = await provider.getSigner(core.target);
        await recordTransaction(
            "local fault injection: withdraw shared backing without changing Cook ledgers",
            "impersonated-Core",
            paired.connect(coreSigner).transfer(deployer.address, issuerLoss, { gasLimit: 300_000n }),
            decoders
        );
    } finally {
        await provider.send("anvil_stopImpersonatingAccount", [core.target]);
        await provider.send("anvil_setBalance", [core.target, `0x${coreNativeBeforeFault.toString(16)}`]);
    }
    evidence.backingFaultInjection = { localOnly: true, method: "impersonated-Core-transfer", amount: issuerLoss };
    await checkExact("shared backing is one raw below total liability", await paired.balanceOf(core.target), impairedBalance);

    async function payoutFailureState() {
        return jsonValue({
            marketA: serializeResult(await core.accounting(predictedToken)),
            marketB: serializeResult(await core.accounting(predictedTokenB)),
            creator: serializeResult(await core.creatorClaimable(predictedToken)),
            liability: await core.pairedAssetLiability(paired.target),
            holderState: serializeResult(await tokenB.holderState(roles.firstBuyerB.address)),
            holderIndex: await tokenB.dividendIndex(),
            holderRemainder: await tokenB.holderNumeratorRemainder(),
            holderReserve: await tokenB.holderScaledReserve(),
            pendingHolder: await core.pendingHolderDividends(predictedTokenB, roles.firstBuyerB.address),
            pairedBalances: await Promise.all([core.target, roles.firstBuyerB.address, roles.dev.address, roles.newTradeRecipient.address, roles.creator.address].map((account) => paired.balanceOf(account))),
            coreMeme: await token.balanceOf(core.target),
            creatorMeme: await token.balanceOf(roles.creator.address),
            marketASupply: await token.totalSupply(),
            marketBSupply: await tokenB.totalSupply()
        });
    }
    const impairedState = await payoutFailureState();
    for (const [label, role, action] of [
        ["market B holder claim during shared deficit", "firstBuyerB", () => tokenB.connect(roles.firstBuyerB).claimDividends.staticCall()],
        ["market A Dev claim during shared deficit", "observer", () => core.connect(roles.observer).claimDevIncome.staticCall(predictedToken)],
        ["market A platform claim during shared deficit", "observer", () => core.connect(roles.observer).claimPlatformTradeFees.staticCall(predictedToken)],
        ["market A Creator claim during shared deficit", "creator", () => core.connect(roles.creator).claimCreatorIncome.staticCall(predictedToken)]
    ]) {
        await expectFailure(label, role, "InsufficientAssetBacking", action, core.interface);
        await checkExact(`${label}: state unchanged`, await payoutFailureState(), impairedState);
    }
    await recordTransaction(
        "restore transferred Stove stock backing",
        "deployer",
        pairedFromDeployer.transfer(core.target, issuerLoss),
        decoders
    );
    await checkExact("Core backing restored before normal claims", await paired.balanceOf(core.target), backingBeforeLoss);
    await checkExact("Stove stock supply unchanged by local deficit injection", await paired.totalSupply(), stockSupplyBeforeLoss);
    const creatorPairedBeforeClaim = await paired.balanceOf(roles.creator.address);
    const creatorMemeBeforeClaim = await token.balanceOf(roles.creator.address);
    const creatorClaimReceipt = await recordTransaction(
        "Creator claims launch-position income",
        "creator",
        core.connect(roles.creator).claimCreatorIncome(predictedToken, { gasLimit: 500_000n }),
        decoders
    );
    const creatorClaimEvent = findEvent(creatorClaimReceipt, core.interface, "CreatorIncomeClaimed");
    await checkExact("Creator claim paired event", creatorClaimEvent.args.pairedAmount, creatorAfterSettlement.pairedAmount);
    await checkExact("Creator claim MEME event", creatorClaimEvent.args.memeAmount, creatorAfterSettlement.memeAmount);
    await checkExact(
        "Creator paired balance delta",
        (await paired.balanceOf(roles.creator.address)) - creatorPairedBeforeClaim,
        creatorAfterSettlement.pairedAmount
    );
    await checkExact(
        "Creator MEME balance delta",
        (await token.balanceOf(roles.creator.address)) - creatorMemeBeforeClaim,
        creatorAfterSettlement.memeAmount
    );
    const creatorAfterClaim = await core.creatorClaimable(predictedToken);
    await checkExact("Creator paired claim cleared", creatorAfterClaim.pairedAmount, 0n);
    await checkExact("Creator MEME claim cleared", creatorAfterClaim.memeAmount, 0n);
    await checkExact(
        "Creator claim releases paired liability",
        (await core.pairedAssetLiability(paired.target)) - liabilityBeforeSettlement,
        0n
    );

    await step(14, "Execute repeated buybacks and enforce trade-income refresh");
    const { before: stabilizationBefore, after: stabilizationAfter } =
        await advanceTimeAndMine(1_801);
    evidence.steps.at(-1).details = {
        reason: "establish a valid 30-minute stable-price observation before buyback",
        timestampBefore: stabilizationBefore.timestamp,
        timestampAfter: stabilizationAfter.timestamp,
        elapsed: stabilizationAfter.timestamp - stabilizationBefore.timestamp,
        minedBlock: stabilizationAfter.number,
        minedBlockHash: stabilizationAfter.hash
    };
    line(`BUYBACK STABILIZATION ${jsonValue(evidence.steps.at(-1).details)}`);
    await checkpoint();
    await recordTransaction(
        "LP zero-liquidity collect refreshes stable observation",
        "observer",
        positionManager
            .connect(roles.observer)
            .modifyLiquidities(collectPlan, await latestDeadline(), { gasLimit: 1_000_000n }),
        [coreInterface, tokenInterface, erc20Interface]
    );
    const supplyBeforeBuybacks = await token.totalSupply();
    const buybacks = [];
    buybacks.push(
        await executeCheckedBuyback({
            label: "first buyback from original income snapshot",
            roleName: "buybackCaller",
            core,
            token,
            paired,
            tokenAddress: predictedToken,
            executor,
            decoders
        })
    );

    async function stabilizeBuyback(label, roleName = "observer") {
        const { before } = await advanceTimeAndMine(1_801);
        const position = lpPositions.find((item) => !item.exited && item.name === "fullA");
        const refreshPlan = decreasePositionPlan({
            tokenId: position.tokenId,
            liquidity: 0n,
            currency0: token0,
            currency1: token1
        });
        await recordTransaction(
            label,
            roleName,
            positionManager
                .connect(roles[roleName])
                .modifyLiquidities(refreshPlan, await latestDeadline(), { gasLimit: 1_000_000n }),
            [coreInterface, tokenInterface, erc20Interface]
        );
        const after = await provider.getBlock("latest");
        return { timestampBefore: before.timestamp, timestampAfter: after.timestamp };
    }

    await stabilizeBuyback("stabilize observation before second buyback");
    buybacks.push(
        await executeCheckedBuyback({
            label: "second buyback from original income snapshot",
            roleName: "buybackCallerB",
            core,
            token,
            paired,
            tokenAddress: predictedToken,
            executor,
            decoders
        })
    );
    const originalGenerationMinimum = buybacks[0].preview.spent >= buybacks[1].preview.spent
        ? buybacks[0].preview.spent
        : buybacks[1].preview.spent;
    await checkExact(
        "two successful buybacks retain the generation maximum actual spend",
        (await core.market(predictedToken)).buybackIncomeRefreshMinimum,
        originalGenerationMinimum
    );
    if (buybacks[1].preview.spent < buybacks[0].preview.spent) {
        await checkExact(
            "smaller second buyback cannot lower the original generation minimum",
            buybacks[1].generation.refreshMinimum,
            buybacks[0].preview.spent
        );
    }

    await advanceTimeAndMine(301);
    const failedBuybackStateBefore = {
        market: serializeResult(await core.market(predictedToken)),
        accounting: serializeResult(await core.accounting(predictedToken)),
        observation: serializeResult(await core.observation(predictedToken)),
        liability: await core.pairedAssetLiability(paired.target),
        supply: await token.totalSupply(),
        slot0: serializeResult(await stateView.getSlot0(poolId)),
        corePaired: await paired.balanceOf(core.target),
        coreMeme: await token.balanceOf(core.target),
        executorPaired: await paired.balanceOf(executor),
        executorMeme: await token.balanceOf(executor)
    };
    await expectFailure(
        "third buyback without new income",
        "buybackCallerC",
        "BuybackIncomeRefreshRequired",
        () => core.connect(roles.buybackCallerC).executeBuyback.staticCall(predictedToken),
        core.interface
    );
    const failedBuybackError = evidence.failures.at(-1).parsed;
    await checkExact(
        "third buyback requires the generation maximum income",
        BigInt(failedBuybackError.args[0].value),
        originalGenerationMinimum
    );
    await checkExact("third buyback has no fresh trade income", BigInt(failedBuybackError.args[1].value), 0n);
    const failedBuybackStateAfter = {
        market: serializeResult(await core.market(predictedToken)),
        accounting: serializeResult(await core.accounting(predictedToken)),
        observation: serializeResult(await core.observation(predictedToken)),
        liability: await core.pairedAssetLiability(paired.target),
        supply: await token.totalSupply(),
        slot0: serializeResult(await stateView.getSlot0(poolId)),
        corePaired: await paired.balanceOf(core.target),
        coreMeme: await token.balanceOf(core.target),
        executorPaired: await paired.balanceOf(executor),
        executorMeme: await token.balanceOf(executor)
    };
    await checkExact(
        "failed third buyback leaves state unchanged",
        jsonValue(failedBuybackStateAfter),
        jsonValue(failedBuybackStateBefore)
    );

    const incomeBeforeRefreshTrade = (await core.accounting(predictedToken)).cumulativeTradeFees;
    const refreshTrade = await executeSwap({
        label: "new real income refreshes buyback generation",
        roleName: "traderA",
        core,
        tokenAddress: predictedToken,
        buyMeme: true,
        amount: pairedTradeAmount(5n),
        decoders
    });
    marketATradeFees += refreshTrade.preview.cookFee;
    const marketBeforeRefresh = await core.market(predictedToken);
    const incomeAfterRefreshTrade = (await core.accounting(predictedToken)).cumulativeTradeFees;
    const refreshMinimum = marketBeforeRefresh.buybackIncomeRefreshMinimum;
    const refreshIncome = incomeAfterRefreshTrade - marketBeforeRefresh.buybackIncomeCheckpoint;
    await checkExact("refresh trade allocates its actual fee", incomeAfterRefreshTrade - incomeBeforeRefreshTrade, refreshTrade.preview.cookFee);
    await checkExact("trade alone leaves the previous generation count saturated", marketBeforeRefresh.consecutiveBuybacks, 2n);
    await checkExact("trade alone preserves the previous generation maximum", refreshMinimum, originalGenerationMinimum);
    await checkCondition("new trade income meets buyback refresh minimum", refreshIncome >= refreshMinimum, {
        newIncome: refreshIncome,
        refreshMinimum
    });
    await stabilizeBuyback("stabilize observation after new income");
    buybacks.push(
        await executeCheckedBuyback({
            label: "buyback succeeds after real income refresh",
            roleName: "buybackCallerC",
            core,
            token,
            paired,
            tokenAddress: predictedToken,
            executor,
            decoders
        })
    );
    await checkExact("real income refresh resets the generation count", buybacks.at(-1).generation.count, 1n);
    await checkExact("real income refresh resets the minimum to its own spend", buybacks.at(-1).generation.refreshMinimum, buybacks.at(-1).preview.spent);
    await checkExact("real income refresh checkpoints cumulative trade fees", buybacks.at(-1).generation.incomeCheckpoint, incomeAfterRefreshTrade);
    const supplyAfterBuybacks = await token.totalSupply();
    const totalBurned = buybacks.reduce((sum, item) => sum + item.preview.burned, 0n);
    await checkExact("aggregate supply decrease across buybacks", supplyBeforeBuybacks - supplyAfterBuybacks, totalBurned);

    await step(15, "Release remaining holder income and validate Dev/platform recipients across markets");
    await advanceTimeAndMine(7_201);

    const finalExpectedTradeA = tradeEntitlements(marketATradeFees, {
        holderWeight: 30,
        buybackWeight: 20,
        devWeight: 10
    });
    const accountingBeforeDevA = await core.accounting(predictedToken);
    const accountingBeforeDevB = await core.accounting(predictedTokenB);
    await checkExact(
        "all market A Holder/LP/settlement/buyback activity leaves market B accounting untouched",
        jsonValue(serializeResult(accountingBeforeDevB)),
        jsonValue(serializeResult(accountingAfterTradesB))
    );
    await checkExact("market A final cumulative trade fees", accountingBeforeDevA.cumulativeTradeFees, marketATradeFees);
    await checkExact("market A total dev entitlement", accountingBeforeDevA.devClaimable, finalExpectedTradeA.dev);
    await checkExact("market B total dev entitlement", accountingBeforeDevB.devClaimable, expectedTradeB.dev);

    const devABefore = await paired.balanceOf(roles.dev.address);
    const unrelatedCallerBefore = await paired.balanceOf(roles.observer.address);
    const devAReceipt = await recordTransaction(
        "unrelated observer triggers market A dev claim",
        "observer",
        core.connect(roles.observer).claimDevIncome(predictedToken, { gasLimit: 500_000n }),
        decoders
    );
    const devAEvent = findEvent(devAReceipt, core.interface, "PairedIncomeClaimed");
    await checkExact("market A dev recipient balance delta", (await paired.balanceOf(roles.dev.address)) - devABefore, accountingBeforeDevA.devClaimable);
    await checkExact("market A dev claim event amount", devAEvent.args.amount, accountingBeforeDevA.devClaimable);
    await checkExact("unrelated dev-claim caller receives no paired asset", await paired.balanceOf(roles.observer.address), unrelatedCallerBefore);
    await checkExact("market B dev ledger unchanged by market A claim", (await core.accounting(predictedTokenB)).devClaimable, accountingBeforeDevB.devClaimable);

    const devBBefore = await paired.balanceOf(roles.devB.address);
    const marketAAccountingBeforeMarketBDevClaim = serializeResult(
        await core.accounting(predictedToken)
    );
    await recordTransaction(
        "unrelated keeper triggers market B dev claim",
        "buybackCallerB",
        core.connect(roles.buybackCallerB).claimDevIncome(predictedTokenB, { gasLimit: 500_000n }),
        decoders
    );
    await checkExact(
        "market B dev claim leaves complete market A accounting untouched",
        jsonValue(serializeResult(await core.accounting(predictedToken))),
        jsonValue(marketAAccountingBeforeMarketBDevClaim)
    );
    await checkExact("market B dev recipient balance delta", (await paired.balanceOf(roles.devB.address)) - devBBefore, accountingBeforeDevB.devClaimable);
    await checkExact("market A dev ledger cleared", (await core.accounting(predictedToken)).devClaimable, 0n);
    await checkExact("market B dev ledger cleared", (await core.accounting(predictedTokenB)).devClaimable, 0n);
    await expectFailure(
        "second market A dev claim has nothing to claim",
        "observer",
        "NothingToClaim",
        () => core.connect(roles.observer).claimDevIncome.staticCall(predictedToken),
        core.interface
    );

    const platformAExpected = (await core.accounting(predictedToken)).platformClaimable;
    const platformBExpected = (await core.accounting(predictedTokenB)).platformClaimable;
    await checkExact("market A platform entitlement follows cumulative trade fees", platformAExpected, finalExpectedTradeA.platform);
    await checkExact("market B platform entitlement follows cumulative trade fees", platformBExpected, expectedTradeB.platform);
    const platformPairedBefore = await paired.balanceOf(roles.newTradeRecipient.address);
    const oldTradePairedBefore = await paired.balanceOf(roles.tradeRecipient.address);
    const issuancePairedBefore = await paired.balanceOf(roles.newIssuanceRecipient.address);
    await checkCondition("post-transfer trading adds new platform fees to market A", platformAExpected > historicalPlatformA, { platformAExpected, historicalPlatformA });
    await checkCondition("post-transfer trading adds new platform fees to market B", platformBExpected > historicalPlatformB, { platformBExpected, historicalPlatformB });
    const platformAClaimReceipt = await recordTransaction(
        "keeper triggers market A platform claim",
        "buybackCaller",
        core.connect(roles.buybackCaller).claimPlatformTradeFees(predictedToken, { gasLimit: 500_000n }),
        decoders
    );
    const platformBClaimReceipt = await recordTransaction(
        "keeper triggers market B platform claim",
        "buybackCallerB",
        core.connect(roles.buybackCallerB).claimPlatformTradeFees(predictedTokenB, { gasLimit: 500_000n }),
        decoders
    );
    for (const [label, receipt, expectedAmount] of [
        ["market A", platformAClaimReceipt, platformAExpected],
        ["market B", platformBClaimReceipt, platformBExpected]
    ]) {
        const event = findEvent(receipt, core.interface, "PairedIncomeClaimed");
        await checkExact(`${label} platform claim event records new trade recipient`, event.args.beneficiary, roles.newTradeRecipient.address);
        await checkExact(`${label} platform claim event amount`, event.args.amount, expectedAmount);
    }
    await checkExact(
        "new trade recipient receives historical and subsequent fees from both markets exactly",
        (await paired.balanceOf(roles.newTradeRecipient.address)) - platformPairedBefore,
        platformAExpected + platformBExpected
    );
    await checkExact("old trade recipient receives none of either market fees", await paired.balanceOf(roles.tradeRecipient.address), oldTradePairedBefore);
    await checkExact("issuance recipient receives no platform trade fees", await paired.balanceOf(roles.newIssuanceRecipient.address), issuancePairedBefore);
    const nativeAccruedBefore = await factory.nativeIssuanceFeesAccrued();
    await checkExact(
        "two market creations accrue exactly two native issuance fees",
        nativeAccruedBefore,
        ISSUANCE_FEE * 2n
    );
    await expectFailure(
        "unrelated observer cannot claim issuance fees",
        "observer",
        "Unauthorized",
        () => factory.connect(roles.observer).claimIssuanceFees.staticCall(),
        factory.interface
    );
    const issuanceNativeBefore = await provider.getBalance(roles.newIssuanceRecipient.address);
    const tradeNativeBefore = await provider.getBalance(roles.newTradeRecipient.address);
    const oldIssuanceNativeBefore = await provider.getBalance(roles.issuanceRecipient.address);
    const nativeClaimReceipt = await recordTransaction(
        "new issuance recipient claims historical and subsequent issuance fees",
        "newIssuanceRecipient",
        factory.connect(roles.newIssuanceRecipient).claimIssuanceFees({ gasLimit: 300_000n }),
        decoders
    );
    await checkExact(
        "new issuance recipient balance delta plus gas equals historical and subsequent fees",
        (await provider.getBalance(roles.newIssuanceRecipient.address)) - issuanceNativeBefore
            + nativeClaimReceipt.gasUsed * nativeClaimReceipt.gasPrice,
        nativeAccruedBefore
    );
    const issuanceClaimEvent = findEvent(nativeClaimReceipt, factory.interface, "IssuanceFeesClaimed");
    await checkExact("issuance claim event records actual new recipient", issuanceClaimEvent.args.beneficiary, roles.newIssuanceRecipient.address);
    await checkExact("issuance claim event amount", issuanceClaimEvent.args.amount, nativeAccruedBefore);
    await checkExact("old issuance recipient receives none of historical or subsequent fees", await provider.getBalance(roles.issuanceRecipient.address), oldIssuanceNativeBefore);
    await checkExact("trade recipient receives no native issuance fees", await provider.getBalance(roles.newTradeRecipient.address), tradeNativeBefore);
    await checkExact("native issuance fees cleared", await factory.nativeIssuanceFeesAccrued(), 0n);

    const finalHolderClaims = await claimAllHolders({
        label: "final trade-income release window",
        holderRoleNames: marketAEligibleHolderRoles,
        token,
        core,
        paired,
        tokenAddress: predictedToken,
        decoders
    });
    await checkCondition("multiple holders receive final release", finalHolderClaims.results.filter((item) => item.actual > 0n).length >= 5, {
        positiveClaimants: finalHolderClaims.results.filter((item) => item.actual > 0n).map((item) => item.roleName)
    });
    const finalIndependentHolderBudget =
        finalExpectedTradeA.holder - tradeEntitlementsBeforeSecondTrigger.holder;
    await checkCondition(
        "final holder window aggregate matches independent trade budget within per-holder dust",
        absoluteDifference(finalHolderClaims.totalActual, finalIndependentHolderBudget)
            <= BigInt(marketAEligibleHolderRoles.length),
        {
            actual: finalHolderClaims.totalActual,
            independentBudget: finalIndependentHolderBudget,
            dust: absoluteDifference(finalHolderClaims.totalActual, finalIndependentHolderBudget)
        }
    );

    await step(16, "Remove all remaining external liquidity and burn every LP NFT");
    for (const position of lpPositions.filter((item) => !item.exited)) {
        const decreasePlan = decreasePositionPlan({
            tokenId: position.tokenId,
            liquidity: position.liquidity,
            currency0: token0,
            currency1: token1
        });
        await recordTransaction(
            `remove all ${position.name} liquidity`,
            position.ownerRole,
            positionManager
                .connect(roles[position.ownerRole])
                .modifyLiquidities(decreasePlan, await latestDeadline(), { gasLimit: 1_000_000n }),
            [coreInterface, tokenInterface, erc20Interface]
        );
        await checkExact(`${position.name} liquidity after removal`, await positionManager.getPositionLiquidity(position.tokenId), 0n);
        const burnPlan = burnPositionPlan({
            tokenId: position.tokenId,
            currency0: token0,
            currency1: token1
        });
        const burnReceipt = await recordTransaction(
            `burn empty ${position.name} LP NFT`,
            position.ownerRole,
            positionManager
                .connect(roles[position.ownerRole])
                .modifyLiquidities(burnPlan, await latestDeadline(), { gasLimit: 500_000n }),
            [coreInterface, tokenInterface, erc20Interface, erc721Interface]
        );
        const burnEvent = findEvent(burnReceipt, erc721Interface.interface, "Transfer");
        await checkExact(
            `${position.name} NFT burn recipient`,
            burnEvent.args.to,
            "0x0000000000000000000000000000000000000000"
        );
        position.exited = true;
    }

    await step(17, "Verify aggregate multi-market balances and final invariants");
    const finalState = await snapshot("final", {
        paired,
        token,
        core,
        factory,
        executor,
        positionManager
    });
    if (!(await factory.isCookToken(predictedToken))) {
        throw new Error("Factory no longer recognizes the market token");
    }
    await checkCondition("Factory recognizes market B", await factory.isCookToken(predictedTokenB));
    await checkExact("Core paired-asset balance equals aggregate liability", finalState.corePairedBalance, finalState.pairedAssetLiability);
    if (finalState.executorPairedBalance !== 0n || finalState.executorMemeBalance !== 0n) {
        throw new Error("swap executor retained assets");
    }
    await checkExact("swap executor retains no market B MEME", await tokenB.balanceOf(executor), 0n);
    if (finalState.nativeIssuanceFeesAccrued !== 0n) {
        throw new Error("native issuance fees were not fully claimed");
    }
    await checkExact("market A platform ledger cleared", (await core.accounting(predictedToken)).platformClaimable, 0n);
    await checkExact("market B platform ledger cleared", (await core.accounting(predictedTokenB)).platformClaimable, 0n);
    await checkExact("market B cumulative trade fees remain isolated", (await core.accounting(predictedTokenB)).cumulativeTradeFees, marketBTradeFees);
    await checkCondition("all external LP positions exited", lpPositions.every((position) => position.exited), { lpPositions });
    evidence.result = {
        status: "passed",
        completedAt: new Date().toISOString(),
        markets: {
            marketA: {
                token: predictedToken,
                poolId,
                createTransaction: createReceipt.hash,
                firstBuyTransaction: firstBuy.receipt.hash,
                cumulativeTradeFees: marketATradeFees
            },
            marketB: {
                token: predictedTokenB,
                poolId: poolIdB,
                createTransaction: createReceiptB.hash,
                firstBuyTransaction: marketBFirstBuy.receipt.hash,
                cumulativeTradeFees: marketBTradeFees
            }
        },
        lpPositions,
        holderClaimWindows: {
            first: firstHolderClaims,
            second: secondHolderClaims,
            final: finalHolderClaims
        },
        buybacks,
        feeRecipients: {
            issuance: await factory.issuanceFeeRecipient(),
            trade: await factory.tradeFeeRecipient(),
            historicalPlatformA,
            historicalPlatformB,
            oldRecipientPermissionsRevoked: true,
            independentTransferAndClaimsVerified: true
        },
        supplyBeforeBuybacks,
        supplyAfterBuybacks,
        totalBurned,
        deploymentTransactionCount: evidence.deploymentReceipts.length,
        lifecycleTransactionCount: evidence.transactions.length,
        expectedFailureCount: evidence.failures.length,
        numericalCheckCount: evidence.checks.length
    };
    line(`RESULT ${jsonValue(evidence.result)}`);
    await checkpoint();
}

await main().catch(async (error) => {
    const failure = deploymentErrorSummary(error);
    evidence.result = {
        status: "failed",
        completedAt: new Date().toISOString(),
        ...failure
    };
    await checkpoint();
    console.error(`Fork-test failed: ${failure.message}`);
    process.exitCode = 1;
}).finally(() => provider.destroy());
