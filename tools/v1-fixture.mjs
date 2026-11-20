import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { AbiCoder, Contract, getAddress, keccak256, toQuantity } from "ethers";
import { parse } from "yaml";
import { createRpcProvider } from "./rpc-provider.mjs";

export const KEY = "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
export const abi = AbiCoder.defaultAbiCoder();
export const ZERO = "0x0000000000000000000000000000000000000000";
export const ERC20 = [
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function allowance(address,address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
    "function transfer(address,uint256) returns (bool)"
];
export const slotAbi = [
    "function getSlot0(bytes32) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)",
    "function getLiquidity(bytes32) view returns (uint128)"
];

const TEMPLATE_FIELDS = ["minInventory", "minLiquidity", "maxDust"];

export function readConfig(source) {
    return parse(readFileSync(source, "utf8"), (name, value) => {
        // YAML integers arrive as BigInt. A Number here is a float, even if it rounded to an integer.
        assert.ok(typeof value !== "number", `${name} must be an integer YAML scalar`);
        return typeof value === "bigint" && value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
            ? Number(value) : value;
    }, { intAsBigInt: true });
}

export function unsigned(value, label, max = (1n << 256n) - 1n) {
    if (typeof value === "number") {
        assert.ok(Number.isSafeInteger(value), `${label} is an unsafe Number; quote the exact integer`);
    }
    assert.ok(["number", "string", "bigint"].includes(typeof value)
        && /^\d+$/.test(String(value)), `${label} must be an explicit unsigned integer`);
    const parsed = BigInt(value);
    assert.ok(parsed <= max, `${label} out of range`);
    return parsed;
}

export function nativeIssuanceFee(input) {
    assert.ok(!Object.hasOwn(input ?? {}, "issuanceFee"), "replace issuanceFee with nativeIssuanceFee");
    return unsigned(input?.nativeIssuanceFee, "nativeIssuanceFee");
}

export function integer(value, label, min, max) {
    assert.ok(Number.isSafeInteger(value) && value >= min && value <= max, `${label} out of range`);
    return value;
}

export function launchTemplate(input) {
    const t = { ...input };
    for (const name of TEMPLATE_FIELDS) t[name] = unsigned(t[name], name);
    integer(t.tickSpacing, "tickSpacing", 1, 32767);
    integer(t.widthTicks, "widthTicks", 1, 1774542);
    integer(t.minStartTick, "minStartTick", -887271, 887271);
    integer(t.maxStartTick, "maxStartTick", t.minStartTick, 887271 - t.widthTicks);
    integer(t.maxPriceDeviationBps, "maxPriceDeviationBps", 1, 9999);
    assert.ok([t.widthTicks, t.minStartTick, t.maxStartTick].every((value) => value % t.tickSpacing === 0),
        "launch ticks and width must align to tickSpacing");
    assert.ok(t.minInventory > t.maxDust && t.minInventory <= 21_000_000n * 10n ** 18n, "invalid inventory or dust bound");
    // Locked v4-core rounds the compressed negative minimum toward -infinity.
    const tickCount = Math.floor(887272 / t.tickSpacing) - Math.floor(-887272 / t.tickSpacing) + 1;
    const capacity = ((1n << 128n) - 1n) / BigInt(tickCount);
    assert.ok(t.minLiquidity > 0n && t.minLiquidity <= capacity, "minLiquidity exceeds tick capacity or is zero");
    return t;
}

export function loadFixture(source = new URL("../config.yaml", import.meta.url)) {
    const settings = readConfig(source);
    const { fork, contracts, assets, upstreamPools, candidate } = settings;
    assert.equal(fork.upstreamChainId, 56);
    assert.equal(fork.chainId, 31337);
    assert.equal(fork.blockNumber, 134631242);
    assert.equal(fork.blockHash, "0xaebfa60ac4db309349e1f54c609d7873eaaa489ddcdc4e5f423d9ff069673b9a");
    assert.equal(fork.hardfork, "cancun");
    assert.equal(fork.graphNetwork, "bsc");
    integer(fork.rpcTimeoutMs, "RPC timeout", 1000, 60000);
    integer(fork.retries, "RPC retries", 0, 4);
    fork.fundingHolder = getAddress(fork.fundingHolder);
    fork.usdtFundingFallback = getAddress(fork.usdtFundingFallback);
    for (const contract of Object.values(contracts)) {
        contract.address = getAddress(contract.address);
        assert.notEqual(contract.address, ZERO);
        assert.match(contract.runtimeHash, /^0x[0-9a-f]{64}$/);
    }
    for (const name of Object.keys(assets)) assets[name] = getAddress(assets[name]);
    assert.equal(new Set(Object.values(assets)).size, 3);
    assert.notEqual(assets.usdt, ZERO);
    assert.notEqual(assets.spcxb, ZERO);
    assert.notEqual(assets.tslab, ZERO);
    candidate.nativeIssuanceFee = nativeIssuanceFee(candidate);
    candidate.launchFdvUsdt = unsigned(candidate.launchFdvUsdt, "launchFdvUsdt");
    assert.ok(candidate.launchFdvUsdt > 0n);
    integer(candidate.maxHarvestBatch, "maxHarvestBatch", 1, 64);
    integer(candidate.priceProtectionBps, "priceProtectionBps", 1, 10000);
    integer(candidate.quoteTtlSeconds, "quoteTtlSeconds", 1, 3600);
    candidate.launchTemplate = launchTemplate(candidate.launchTemplate);
    for (const reference of Object.values(upstreamPools)) {
        reference.v3Address = getAddress(reference.v3Address);
        assert.match(reference.v4Id, /^0x[0-9a-f]{64}$/);
        reference.candidateStockPerUsdtRaw = unsigned(reference.candidateStockPerUsdtRaw, "stock quote");
        assert.ok(reference.candidateStockPerUsdtRaw > 0n);
        assert.equal(reference.fixedQuotesRaw.length, 4);
        reference.fixedQuotesRaw = reference.fixedQuotesRaw.map((quote) => unsigned(quote, "fixed upstream quote"));
    }
    return settings;
}

export function localProvider() {
    const port = process.env.COOK_V1_RPC_PORT ?? "18545";
    integer(Number(port), "local Anvil port", 1, 65535);
    return createRpcProvider({ rpcUrl: `http://127.0.0.1:${port}`, rpcUrlEnv: "local Anvil RPC",
        rpcTimeoutMs: 30_000, loopbackOnly: true }, { cacheTimeout: -1, batchMaxCount: 1 });
}

async function retry(operation, attempts) {
    for (let i = 0; ; ++i) {
        try { return await operation(); } catch (error) {
            if (i >= attempts) throw error;
        }
    }
}

async function verifyCode(provider, addresses, block, retries) {
    const hashes = {};
    for (const [name, expected] of Object.entries(addresses)) {
        const code = await retry(() => provider.send("eth_getCode", [expected.address, toQuantity(block)]), retries);
        assert.notEqual(code, "0x", `${name} bytecode is empty`);
        hashes[name] = keccak256(code);
        assert.equal(hashes[name], expected.runtimeHash, `${name} runtime hash`);
    }
    return hashes;
}

export async function preflight(provider, fixture, { upstream = true } = {}) {
    const { fork, contracts, assets, upstreamPools } = fixture;
    const tag = toQuantity(fork.blockNumber);
    const block = async (rpc) => retry(() => rpc.send("eth_getBlockByNumber", [tag, false]), fork.retries);
    assert.equal(BigInt(await provider.send("eth_chainId", [])), BigInt(fork.chainId));
    const metadata = await provider.send("anvil_metadata", []);
    assert.equal(metadata.forkedNetwork?.chainId, fork.upstreamChainId);
    assert.equal(metadata.forkedNetwork.forkBlockNumber, fork.blockNumber);
    assert.equal(metadata.forkedNetwork.forkBlockHash, fork.blockHash);
    assert.equal((await block(provider)).hash, fork.blockHash);
    let upstreamHashes;
    if (upstream) {
        const rpc = createRpcProvider({
            rpcUrl: process.env.BSC_RPC_URL, rpcUrlEnv: "BSC_RPC_URL", rpcTimeoutMs: fork.rpcTimeoutMs
        }, { batchMaxCount: 1 });
        try {
            assert.equal(BigInt(await retry(() => rpc.send("eth_chainId", []), fork.retries)), BigInt(fork.upstreamChainId));
            assert.equal((await block(rpc)).hash, fork.blockHash);
            upstreamHashes = await verifyCode(rpc, contracts, fork.blockNumber, fork.retries);
        } finally {
            await rpc.destroy();
        }
    }
    const hashes = await verifyCode(provider, contracts, fork.blockNumber, fork.retries);
    const contract = (name, methods) => new Contract(contracts[name].address, methods, provider);
    const getters = ["function poolManager() view returns (address)", "function permit2() view returns (address)"];
    for (const name of ["positionManager", "stateView", "quoter", "universalRouter"]) {
        assert.equal(await contract(name, getters).poolManager({ blockTag: fork.blockNumber }), contracts.poolManager.address,
            `${name} PoolManager getter`);
    }
    assert.equal(await contract("positionManager", getters).permit2({ blockTag: fork.blockNumber }), contracts.permit2.address);
    const decimals = {};
    for (const [name, address] of Object.entries(assets)) {
        decimals[name] = await new Contract(address, ERC20, provider).decimals({ blockTag: fork.blockNumber });
        assert.equal(decimals[name], 18n, `${name} decimals`);
    }
    const pools = {};
    const v3 = contract("v3Factory", ["function getPool(address,address,uint24) view returns (address)"]);
    const state = contract("stateView", slotAbi);
    for (const [name, expected] of Object.entries(upstreamPools)) {
        assert.equal(await v3.getPool(assets.usdt, assets[name], expected.v3Fee, { blockTag: fork.blockNumber }), expected.v3Address);
        const v3Pool = new Contract(expected.v3Address, ["function liquidity() view returns (uint128)"], provider);
        const [currency0, currency1] = [assets.usdt, assets[name]].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        const key = { currency0, currency1, fee: expected.v4Fee, tickSpacing: expected.v4TickSpacing, hooks: ZERO };
        assert.equal(keccak256(abi.encode([KEY], [key])), expected.v4Id);
        const v3Liquidity = await v3Pool.liquidity({ blockTag: fork.blockNumber });
        const v4Liquidity = await state.getLiquidity(expected.v4Id, { blockTag: fork.blockNumber });
        assert.ok(v3Liquidity > 0n && v4Liquidity > 0n);
        pools[name] = { key, v4Liquidity, v3Liquidity, ...expected };
    }
    return { upstreamChainId: fork.upstreamChainId, chainId: fork.chainId, blockNumber: fork.blockNumber,
        blockHash: fork.blockHash, hashes, upstreamHashes, decimals, pools,
        nodeVersion: await provider.send("web3_clientVersion", []) };
}

export function integerSqrt(x) {
    assert.ok(x >= 0n);
    if (x < 2n) return x;
    let a = 1n << BigInt(Math.ceil(x.toString(2).length / 2));
    for (;;) {
        const b = (a + x / a) / 2n;
        if (b >= a) return a;
        a = b;
    }
}

export async function waitLocalReceipt(provider, hash) {
    const until = Date.now() + 45_000;
    while (Date.now() < until) {
        const receipt = await provider.getTransactionReceipt(hash);
        if (receipt) return receipt;
        await setTimeout(250);
    }
    throw Object.assign(new Error("waiting for local receipt timed out"), { code: "TIMEOUT", txHash: hash });
}
