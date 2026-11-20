import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getAddress, Interface, toBeHex } from "ethers";
import { verifyBusiness } from "./v1-business.mjs";
import { loadFixture } from "./v1-fixture.mjs";
import { v3SwapInterface } from "./v1-router.mjs";

const fixture = loadFixture();
const router = fixture.contracts.universalRouter.address;
const manager = new Interface(JSON.parse(readFileSync(new URL("../subgraph/abis/PoolManager.json", import.meta.url))));
const transfer = new Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
const address = (n) => getAddress(toBeHex(n, 20));
const hash = (n) => toBeHex(n, 32);
const offer = (asset, from, to, amount) =>
    ({ address: asset, ...transfer.encodeEventLog("Transfer", [from, to, amount]) });

function scenario({ omitBuy = false, duplicateInput = false } = {}) {
    const [payer, dev, platform, vault, factory, poolManager, m1, m2] = [1, 2, 3, 4, 5, 6, 7, 8].map(address);
    const { usdt, spcxb, tslab } = fixture.assets;
    const deployment = { vault, factory, poolManager };
    const rows = [], trades = [], ordinary = [];
    const ledgerEvents = [], burns = [];
    const add = (kind, to, from, logs = []) => {
        const n = rows.length + 1;
        const row = { kind, txHash: hash(n), blockHash: hash(n + 1000), blockNumber: n, status: 1, from, to,
            gas: 100n, timestamp: 31 * 86400, logs: logs.map((log, index) => ({ ...log, index })) };
        rows.push(row);
        return row;
    };
    const launch = (meme, stocks, symbol) => ({
        address: meme, stocks, creation: { creationTx: add("Create", factory, payer).txHash, symbol, dev }
    });
    const projects = new Map([[m1, launch(m1, [spcxb], "A")], [m2, launch(m2, [spcxb, tslab], "B")]]);
    const pool = (n, meme, stock) => ({
        id: hash(n), meme, stock, key: BigInt(meme) < BigInt(stock)
            ? { currency0: meme, currency1: stock } : { currency0: stock, currency1: meme },
        registration: {}, tokenId: BigInt(n)
    });
    const markets = [pool(101, m1, spcxb), pool(102, m2, spcxb), pool(103, m2, tslab)];
    const pools = new Map(markets.map((p) => [p.id, p]));
    const rollLeg = (poolId, currency0, input, amountIn, amountOut, sender = router) => ({
        poolId, sender, amount0: currency0 === input ? -amountIn : amountOut,
        amount1: currency0 === input ? amountOut : -amountIn, sqrtPrice: 1000n, tick: 1n, activeLiquidity: 1000n, fee: 10000n
    });
    const marketLog = (s) => ({ address: poolManager, ...manager.encodeEventLog("Swap", [
        s.poolId, s.sender, s.amount0, s.amount1, s.sqrtPrice, s.activeLiquidity, s.tick, s.fee
    ]) });
    const order = (a, b) => BigInt(a) < BigInt(b) ? a : b;
    function recordTrade(kind, input, output, amountIn, amountOut, swaps, v3Swap) {
        const v3Logs = v3Swap ? [{ address: v3Swap.pool, ...v3SwapInterface.encodeEventLog("Swap",
            ["sender", "recipient", "amount0", "amount1", "sqrtPriceX96", "liquidity", "tick"].map((k) => v3Swap[k])) }] : [];
        const r = add(kind, router, payer, [...swaps.map(marketLog), ...v3Logs,
            offer(input, payer, poolManager, amountIn), offer(output, poolManager, payer, amountOut)]);
        const { txHash, blockHash, blockNumber, gas } = r;
        trades.push({ kind, txHash, blockHash, blockNumber, gas, account: payer, input, output, amountIn, amountOut, minOut: 1n,
            quote: amountOut, ...(v3Swap && { v3Swap }), swaps });
    }
    for (const [i, p] of markets.entries()) {
        const summary = { poolId: p.id, symbol: projects.get(p.meme).creation.symbol, stock: p.stock,
            buyCount: 0, sellCount: 0, stockVolume: 0n, memeVolume: 0n, gas: [] };
        for (const buy of [true, false]) {
            for (let j = 0; j < 12; ++j) {
                if (omitBuy && i === 0 && buy && j === 11) continue;
                const amountIn = BigInt(1 + (duplicateInput && i === 0 && buy && j === 11 ? 10 : j));
                const amountOut = 100n;
                const [input, output] = buy ? [p.stock, p.meme] : [p.meme, p.stock];
                recordTrade(buy ? "OrdinaryBuy" : "OrdinarySell", input, output, amountIn, amountOut,
                    [rollLeg(p.id, p.key.currency0, input, amountIn, amountOut)]);
                buy ? ++summary.buyCount : ++summary.sellCount;
                summary.stockVolume += buy ? amountIn : amountOut;
                summary.memeVolume += buy ? amountOut : amountIn;
                summary.gas.push(100n);
            }
        }
        ordinary.push(summary);
    }
    for (const buy of [true, false]) {
        for (const version of [3, 4]) {
            const p = markets[version === 3 ? 0 : 2];
            const ref = fixture.upstreamPools[version === 3 ? "spcxb" : "tslab"];
            const launchLeg = rollLeg(p.id, p.key.currency0, buy ? p.stock : p.meme, buy ? 20n : 10n, buy ? 30n : 20n);
            const upper = rollLeg(ref.v4Id, order(usdt, p.stock), buy ? usdt : p.stock, buy ? 10n : 20n, buy ? 20n : 30n);
            const v3Swap = version === 3 ? { pool: ref.v3Address, sender: router, recipient: buy ? router : payer,
                amount0: -upper.amount0, amount1: -upper.amount1, sqrtPriceX96: 1000n, liquidity: 1000n, tick: 1n } : undefined;
            const swaps = version === 3 ? [launchLeg] : buy ? [upper, launchLeg] : [launchLeg, upper];
            const kind = buy ? `USDT-V${version}-V4` : `MEME-V4-V${version}-USDT`;
            recordTrade(kind, buy ? usdt : p.meme, buy ? p.meme : usdt, 10n, 30n, swaps, v3Swap);
        }
    }
    const entry = (kind, row, fields) => ledgerEvents.push({ kind, txHash: row.txHash, ...fields });
    for (const p of markets) {
        const boughtBack = add("Buyback", vault, payer, [marketLog(rollLeg(p.id, p.key.currency0, p.stock, 1n, 5n, vault))]);
        entry("BuybackExecuted", boughtBack, { pool: p.id, launch: p.meme, amount0: 1n, amount1: 5n });
        burns.push({ txHash: boughtBack.txHash, source: 3n, pool: p.id, meme: p.meme, amount: 5n });
        entry("CompoundExecuted", add("Compound", vault, payer), { pool: p.id, amount0: 1n, amount1: 1n, liquidity: 1n, tokenId: p.tokenId });
    }
    const claim = add("Claim", vault, payer, [offer(spcxb, vault, payer, 30n), offer(tslab, vault, payer, 30n)]);
    for (const asset of [spcxb, tslab]) {
        for (let epoch = 1n; epoch <= 30n; ++epoch) {
            entry("DividendClaimed", claim, { account: payer, asset, launch: m2, epoch, amount: 1n });
        }
    }
    entry("TradeFeeRecipientChanged", add("TradeRole", factory, platform), { account: platform });
    entry("IssuanceFeeRecipientChanged", add("IssuanceRole", factory, dev), { account: dev });
    entry("CreationFeePaid", rows[0], { amount: 9n });
    entry("IssuanceFeesClaimed", add("Issuance", factory, dev), { account: dev, amount: 9n });
    for (const [account, launch] of [[platform, null], [dev, m1], [dev, m2]]) {
        entry("RevenueClaimed", add("Revenue", vault, account, [offer(spcxb, vault, account, 1n)]),
            { account, asset: spcxb, launch, amount: 1n });
    }
    return { rows, trades, ordinary, burns, ledgerEvents, claim, verify: () =>
        verifyBusiness(rows, { projects, pools, ledgerEvents, burns }, deployment, fixture, trades, ordinary) };
}

test("full business acceptance reconstructs all 72 ordinary trades, four routes and positive settlements", () => {
    const data = scenario();
    const checked = data.verify();
    assert.equal(checked.launches, 2);
    assert.equal(checked.ordinaryCount, 72);
    assert.ok(checked.ordinary.every((p) => p.buyCount === 12 && p.sellCount === 12));
    assert.equal(Object.keys(checked.multihop).length, 4);
    assert.equal(checked.buybackCount, 3);
    assert.equal(checked.compoundedPools, 3);
    assert.equal(checked.dividendPayments, 60);
    assert.equal(checked.devPaidProjects, 2);
});

test("business acceptance rejects missing, duplicate or misclassified trade and settlement evidence", async (t) => {
    const cases = [
        ["one valid-looking buy missing", { omitBuy: true }, () => {}, /12 distinct buy inputs/],
        ["12 buys but a repeated input", { duplicateInput: true }, () => {}, /12 distinct buy inputs/],
        ["wrong pool in journal", {}, (f) => { f.trades[0].swaps[0].poolId = f.ordinary[1].poolId; }, /trade journal differs/],
        ["buyback masquerading as buy", {}, (f) => { f.trades[0].txHash = f.burns[0].txHash; }, /missing trade journal|buyback cannot/],
        ["extra ordinary copy of buyback", {}, (f) => f.trades.push({ ...f.trades[0], txHash: f.burns[0].txHash }), /buyback cannot/],
        ["duplicate ordinary hash", {}, (f) => f.trades.push(f.trades[0]), /duplicate trade journal hash/],
        ["edited per-pool summary", {}, (f) => { f.ordinary[0].buyCount++; }, /ordinary-summary differs/],
        ["immature dividend", {}, (f) => { f.claim.timestamp = 30 * 86400; }, /mature dividend/],
        ["dividend log but missing actual payment", {}, (f) => { f.claim.logs.pop(); }, /actual beneficiary token payment/],
        ["buyback lacks a real burn event", {}, (f) => f.burns.pop(), /buyback matched MEME burn/],
        ["compound with zero added liquidity", {}, (f) => { f.ledgerEvents.find((e) => e.kind === "CompoundExecuted").liquidity = 0n; },
            /positive compound/]
    ];
    for (const [name, args, edit, error] of cases) {
        await t.test(name, () => {
            const data = scenario(args);
            edit(data);
            assert.throws(data.verify, error);
        });
    }
});
