import assert from "node:assert/strict";
import { Contract, getAddress, Interface, solidityPacked } from "ethers";
import { abi, KEY, ERC20 } from "./v1-fixture.mjs";

const EXACT_SINGLE = `tuple(${KEY} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,uint256 minHopPriceX36,bytes hookData)`;
const PATH_KEY = "tuple(address intermediateCurrency,uint24 fee,int24 tickSpacing,address hooks,bytes hookData)";
const EXACT_PATH = `tuple(address currencyIn,${PATH_KEY}[] path,uint256[] minHopPriceX36,uint128 amountIn,uint128 amountOutMinimum)`;
const CONTRACT_BALANCE = 1n << 255n;
const ROUTER = "0x0000000000000000000000000000000000000002";
const SENDER = "0x0000000000000000000000000000000000000001";
export const v3SwapInterface = new Interface([
    "event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)"
]);
export const v3PoolStateAbi = [
    "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
    "function liquidity() view returns (uint128)"
];

const v4 = (actions, parameters) => abi.encode(["bytes", "bytes[]"], [actions, parameters]);
const settleAll = (input, maxIn) => abi.encode(["address", "uint256"], [input, maxIn]);
const takeAll = (output, minOut) => abi.encode(["address", "uint256"], [output, minOut]);
function currency(value, label) {
    assert.match(value ?? "", /^0x[0-9a-fA-F]{40}$/, `invalid ${label} address`);
    return getAddress(value);
}

function tradePair(input, output) {
    const pair = [currency(input, "input"), currency(output, "output")];
    assert.notEqual(pair[0], pair[1], "input and output must be distinct currencies");
    return pair;
}

function poolDirection(key, input, output) {
    const [from, to] = tradePair(input, output);
    const pool = { currency0: currency(key.currency0, "PoolKey currency0"),
        currency1: currency(key.currency1, "PoolKey currency1"), fee: key.fee, tickSpacing: key.tickSpacing,
        hooks: currency(key.hooks, "PoolKey hooks") };
    assert.ok(BigInt(pool.currency0) < BigInt(pool.currency1), "PoolKey currencies must be distinct and ordered");
    assert.ok([from, to].every((asset) => asset === pool.currency0 || asset === pool.currency1),
        "input and output must match PoolKey currencies");
    return { key: pool, input: from, output: to, zeroForOne: from === pool.currency0 };
}

const single = ({ key, zeroForOne }, amount, minOut) =>
    abi.encode([EXACT_SINGLE], [[key, zeroForOne, amount, minOut, 0, "0x"]]);
const v3 = (input, output, fee, recipient, amount, minOut, payer) => abi.encode(
    ["address", "uint256", "uint256", "bytes", "bool", "uint256[]"],
    [recipient, amount, minOut, solidityPacked(["address", "uint24", "address"], [input, fee, output]), payer, []]
);

export function oneHop(key, input, output, amount, minOut) {
    const route = poolDirection(key, input, output);
    return ["0x10", [v4("0x060c0f", [single(route, amount, minOut),
        settleAll(route.input, amount), takeAll(route.output, minOut)])]];
}

// ponytail: the isolated, single-writer fork checks the starting Router balance twice.
// A production route needs transaction-level attribution and residual handling.
export async function requireEmptyForkIntermediate(readBalance, asset) {
    const balance = await readBalance(currency(asset, "fork intermediate"));
    assert.equal(balance, 0n, "mixed-route fixture requires zero starting Router stock balance");
}

export async function forkV3ThenV4(usdt, stock, meme, fee, launchKey, amount, minOut, readBalance) {
    const route = poolDirection(launchKey, stock, meme);
    const [first] = tradePair(usdt, route.input);
    assert.notEqual(first, route.output, "mixed-route endpoints must be distinct");
    await requireEmptyForkIntermediate(readBalance, route.input);
    const v4Settle = abi.encode(["address", "uint256", "bool"], [route.input, CONTRACT_BALANCE, false]);
    return ["0x0010", [
        v3(first, route.input, fee, ROUTER, amount, 1, true),
        v4("0x0b060f", [v4Settle, single(route, 0, minOut), takeAll(route.output, minOut)])
    ]];
}

export async function forkV4ThenV3(meme, stock, usdt, fee, launchKey, amount, minOut, readBalance) {
    const route = poolDirection(launchKey, meme, stock);
    const [, last] = tradePair(route.output, usdt);
    assert.notEqual(route.input, last, "mixed-route endpoints must be distinct");
    await requireEmptyForkIntermediate(readBalance, route.output);
    const takeToRouter = abi.encode(["address", "address", "uint256"], [route.output, ROUTER, 0]);
    return ["0x1000", [
        v4("0x060c0e", [single(route, amount, 1), settleAll(route.input, amount), takeToRouter]),
        v3(route.output, last, fee, SENDER, CONTRACT_BALANCE, minOut, false)
    ]];
}

export function twoV4Hops(input, middle, output, first, second, amount, minOut) {
    const a = poolDirection(first, input, middle);
    const b = poolDirection(second, middle, output);
    const path = [[a.output, a.key.fee, a.key.tickSpacing, a.key.hooks, "0x"],
        [b.output, b.key.fee, b.key.tickSpacing, b.key.hooks, "0x"]];
    return ["0x10", [v4("0x070c0f", [
        abi.encode([EXACT_PATH], [[a.input, path, [], amount, minOut]]),
        settleAll(a.input, amount), takeAll(b.output, minOut)
    ])]];
}

export function routerClients(provider, fixture) {
    const { contracts } = fixture;
    const router = new Contract(contracts.universalRouter.address,
        ["function execute(bytes,bytes[],uint256) payable"], provider);
    const permit2 = new Contract(contracts.permit2.address, [
        "function approve(address,address,uint160,uint48)",
        "function allowance(address,address,address) view returns (uint160,uint48,uint48)"
    ], provider);
    const v3Quoter = new Contract(contracts.v3Quoter.address, [
        "function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)"
    ], provider);
    const v4Quoter = new Contract(contracts.quoter.address, [
        `function quoteExactInputSingle((${KEY} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)) returns (uint256 amountOut,uint256)`
    ], provider);
    return {
        router, permit2,
        quoteV4: async (key, input, output, amount, blockTag = "latest") => {
            const route = poolDirection(key, input, output);
            return (await v4Quoter.quoteExactInputSingle.staticCall([route.key, route.zeroForOne, amount, "0x"], { blockTag }))[0];
        },
        quoteV3: async (input, output, fee, amount, blockTag = "latest") => {
            const [from, to] = tradePair(input, output);
            return (await v3Quoter.quoteExactInputSingle.staticCall([from, to, amount, fee, 0], { blockTag }))[0];
        }
    };
}

export async function verifyUpstreamQuotes(provider, fixture, baseline, clients) {
    const posm = new Contract(fixture.contracts.positionManager.address, [
        "function poolKeys(bytes25) view returns (address,address,uint24,int24,address)"
    ], provider);
    const results = {};
    const tag = baseline.blockNumber;
    const { usdt } = fixture.assets;
    for (const [name, p] of Object.entries(baseline.pools)) {
        const stock = fixture.assets[name];
        assert.deepEqual([...(await posm.poolKeys(p.v4Id.slice(0, 52), { blockTag: tag }))],
            [p.key.currency0, p.key.currency1, BigInt(p.key.fee), BigInt(p.key.tickSpacing), p.key.hooks]);
        const quotes = [await clients.quoteV3(usdt, stock, p.v3Fee, 10n ** 18n, tag),
            await clients.quoteV3(stock, usdt, p.v3Fee, 10n ** 15n, tag),
            await clients.quoteV4(p.key, usdt, stock, 10n ** 18n, tag),
            await clients.quoteV4(p.key, stock, usdt, 10n ** 15n, tag)];
        assert.deepEqual(quotes, p.fixedQuotesRaw, `fixed ${name} upstream quotes`);
        results[name] = { v3UsdtToStock: quotes[0], v3StockToUsdt: quotes[1], v4UsdtToStock: quotes[2], v4StockToUsdt: quotes[3] };
    }
    return results;
}

export async function authorizeRouter(context, wallet, asset, amount, deadline) {
    const { provider, clients, submit } = context;
    const token = new Contract(asset, ERC20, provider);
    const owner = await wallet.getAddress();
    const available = await token.balanceOf(owner);
    assert.ok(available >= amount, "router input balance");
    const permit2Address = await clients.permit2.getAddress();
    const routerAddress = await clients.router.getAddress();
    if (await token.allowance(owner, permit2Address) < amount) {
        await submit("ApproveERC20", () => token.connect(wallet).approve(permit2Address, available));
    }
    const [approved, expiry] = await clients.permit2.allowance(owner, asset, routerAddress);
    if (approved < amount || expiry < deadline) {
        const permitValue = available < (1n << 160n) ? available : (1n << 160n) - 1n;
        await submit("ApprovePermit2", () => clients.permit2.connect(wallet).approve(asset, routerAddress, permitValue, deadline));
    }
}
