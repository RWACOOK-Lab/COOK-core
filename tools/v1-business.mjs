import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Interface } from "ethers";
import { ZERO } from "./v1-fixture.mjs";
import { v3SwapInterface } from "./v1-router.mjs";

const manager = new Interface(JSON.parse(readFileSync(new URL("../subgraph/abis/PoolManager.json", import.meta.url))));
const transfer = new Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
const multihops = ["USDT-V3-V4", "MEME-V4-V3-USDT", "USDT-V4-V4", "MEME-V4-V4-USDT"];
const sum = (values) => values.reduce((a, b) => a + b, 0n);
const byTx = (rows) => new Map(rows.map((r) => [r.txHash, r]));

function events(row, address, iface, name) {
    const topic = iface.getEvent(name).topicHash;
    return row.logs.filter((l) => l.address === address && l.topics[0] === topic)
        .sort((a, b) => a.index - b.index).map((l) => iface.parseLog(l).args);
}

function assetDelta(row, asset, account, payer) {
    return sum(events(row, asset, transfer, "Transfer").map(({ from, to, value }) =>
        (to === account && (!payer || from === payer) ? value : 0n) - (from === account && !payer ? value : 0n)));
}

function swapLeg(currency0, currency1, amount0, amount1) {
    assert.ok((amount0 < 0n && amount1 > 0n) || (amount1 < 0n && amount0 > 0n), "swap has positive input and output");
    return amount0 < 0n
        ? { input: currency0, output: currency1, amountIn: -amount0, amountOut: amount1 }
        : { input: currency1, output: currency0, amountIn: -amount1, amountOut: amount0 };
}

export function verifyBusiness(rows, model, deployment, fixture, trades, ordinarySummary) {
    const { usdt } = fixture.assets;
    const router = fixture.contracts.universalRouter.address;
    const { projects, pools, ledgerEvents, burns } = model;
    const receipts = byTx(rows);
    assert.equal(receipts.size, rows.length, "duplicate business receipt");
    assert.equal(projects.size, 2, "business requires two successful launches");
    assert.deepEqual([...projects.values()].map((p) => p.stocks?.length).sort(), [1, 2], "single- and dual-stock launch");
    assert.equal(new Set([...projects.values()].map((p) => p.creation?.creationTx)).size, 2, "distinct creation transactions");
    assert.equal(pools.size, 3, "three registered launch pools");
    for (const project of projects.values()) {
        const creation = receipts.get(project.creation?.creationTx);
        assert.ok(creation?.status === 1 && creation.to === deployment.factory, "successful factory launch receipt");
        const registered = [...pools.values()].filter((p) => p.meme === project.address);
        assert.deepEqual(registered.map((p) => p.stock), project.stocks, "registered stock order");
        assert.equal(new Set(project.stocks).size, project.stocks.length, "distinct registered stocks");
        assert.ok(registered.every((p) => p.registration), "launch pool registration");
    }

    const upstream = Object.entries(fixture.upstreamPools).map(([name, ref]) => {
        const stock = fixture.assets[name];
        const [currency0, currency1] = BigInt(usdt) < BigInt(stock) ? [usdt, stock] : [stock, usdt];
        return { ...ref, stock, currency0, currency1 };
    });
    const detailed = byTx(trades);
    assert.equal(detailed.size, trades.length, "duplicate trade journal hash");
    const ordinary = new Map([...pools.keys()].map((id) => [id, { buy: [], sell: [] }]));
    const routed = new Map();
    const buybacks = new Map();
    for (const r of rows) {
        if (r.status !== 1) continue;
        const native = events(r, deployment.poolManager, manager, "Swap");
        const registered = native.filter((swap) => pools.has(swap.id));
        if (registered.length === 0) continue;
        const [swap] = registered;
        const p = pools.get(swap.id);
        assert.equal(registered.length, 1, "business route must have one registered launch-pool swap");
        const launch = swapLeg(p.key.currency0, p.key.currency1, swap.amount0, swap.amount1);
        const buy = launch.input === p.stock;
        if (swap.sender === deployment.vault) {
            assert.ok(buy && native.length === 1 && !detailed.has(r.txHash), "buyback cannot appear in trade journal");
            buybacks.set(r.txHash, { pool: p.id, amountIn: launch.amountIn, burned: launch.amountOut });
            continue;
        }
        assert.ok(r.to === router && native.every((s) => s.sender === router), "business trade must use official Router");
        const ref = upstream.find((item) => item.stock === p.stock);
        const v3Events = upstream.flatMap((pool) => events(r, pool.v3Address, v3SwapInterface, "Swap")
            .map((event) => ({ pool, event })));
        const [{ pool: v3Pool, event: v3 } = {}] = v3Events;
        let kind = buy ? "OrdinaryBuy" : "OrdinarySell";
        let amounts = launch;
        let v3Swap;
        if (native.length !== 1 || v3) {
            assert.ok(ref && ((native.length === 1 && v3Events.length === 1 && v3Pool === ref)
                || (native.length === 2 && v3Events.length === 0)), "multihop has exactly two official legs");
            let upper;
            if (v3) {
                assert.deepEqual([v3.sender, v3.recipient], [router, buy ? router : r.from], "official V3 route recipient");
                upper = swapLeg(ref.currency0, ref.currency1, -v3.amount0, -v3.amount1);
                v3Swap = { pool: ref.v3Address, ...v3.toObject() };
                kind = buy ? "USDT-V3-V4" : "MEME-V4-V3-USDT";
            } else {
                const extra = native[buy ? 0 : 1];
                assert.equal(extra.id, ref.v4Id, "official V4 upstream pool and hop order");
                upper = swapLeg(ref.currency0, ref.currency1, extra.amount0, extra.amount1);
                kind = buy ? "USDT-V4-V4" : "MEME-V4-V4-USDT";
            }
            const [first, last] = buy ? [upper, launch] : [launch, upper];
            assert.deepEqual([first.output, first.amountOut], [last.input, last.amountIn], "same transaction intermediate delta");
            amounts = { input: first.input, amountIn: first.amountIn, output: last.output, amountOut: last.amountOut };
            assert.deepEqual([amounts.input, amounts.output], buy ? [usdt, p.meme] : [p.meme, usdt]);
            assert.ok(!routed.has(kind), `duplicate successful ${kind}`);
            routed.set(kind, r.txHash);
            assert.equal(assetDelta(r, p.stock, r.from), 0n, "no wallet intermediate stock movement");
        } else {
            ordinary.get(p.id)[buy ? "buy" : "sell"].push({ ...amounts, gas: BigInt(r.gas) });
        }
        assert.deepEqual([r.kind, assetDelta(r, amounts.input, r.from), assetDelta(r, amounts.output, r.from)],
            [kind, -amounts.amountIn, amounts.amountOut], "receipt trade classification and wallet deltas");
        const row = detailed.get(r.txHash);
        assert.ok(row, `missing trade journal entry ${r.txHash}`);
        detailed.delete(r.txHash);
        const { minOut, quote, ...record } = row;
        assert.ok(typeof minOut === "bigint" && minOut > 0n && minOut <= amounts.amountOut && quote === amounts.amountOut,
            "trade quote and final minimum");
        assert.deepEqual(record, {
            kind, txHash: r.txHash, blockNumber: r.blockNumber, blockHash: r.blockHash, gas: BigInt(r.gas), account: r.from,
            ...amounts, ...(v3Swap && { v3Swap }),
            swaps: native.map((s) => ({ poolId: s.id, sender: s.sender, amount0: s.amount0, amount1: s.amount1,
                sqrtPrice: s.sqrtPriceX96, tick: s.tick, activeLiquidity: s.liquidity, fee: s.fee }))
        }, `trade journal differs from receipt ${r.txHash}`);
    }
    assert.equal(detailed.size, 0, "trade journal has non-swap or failed receipts");
    for (const kind of multihops) assert.ok(routed.has(kind), `missing successful ${kind}`);
    const verifiedSummary = [...ordinary].map(([poolId, { buy, sell }]) => {
        for (const [direction, list] of [["buy", buy], ["sell", sell]]) {
            assert.ok(list.length >= 12 && new Set(list.map((t) => t.amountIn)).size >= 12,
                `${poolId} needs 12 distinct ${direction} inputs`);
        }
        const p = pools.get(poolId);
        return { poolId, symbol: projects.get(p.meme).creation.symbol, stock: p.stock, buyCount: buy.length, sellCount: sell.length,
            stockVolume: sum(buy.map((t) => t.amountIn)) + sum(sell.map((t) => t.amountOut)),
            memeVolume: sum(buy.map((t) => t.amountOut)) + sum(sell.map((t) => t.amountIn)),
            gas: [...buy, ...sell].map((t) => t.gas) };
    });
    const ordinaryCount = verifiedSummary.reduce((total, p) => total + p.buyCount + p.sellCount, 0);
    assert.ok(ordinaryCount >= 72, "at least 72 distinct ordinary transaction hashes");
    assert.deepEqual(ordinarySummary, verifiedSummary, "ordinary-summary differs from receipt reconstruction");
    return { launches: projects.size, ordinaryCount, ordinary: verifiedSummary, multihop: Object.fromEntries(routed),
        ...verifyFunding(ledgerEvents, burns, receipts, pools, projects, deployment, buybacks) };
}

function verifyFunding(entries, burns, receipts, pools, projects, deployment, buybacks) {
    const compounded = new Set();
    const boughtBack = new Set();
    const dividends = new Map();
    const dev = new Set();
    const platform = new Set();
    const payments = new Map();
    let tradeRecipient, issuanceRecipient, issuanceClaims = 0, issuanceFees = 0n;
    const pay = (e) => {
        assert.ok(e.amount > 0n, `positive ${e.kind}`);
        const key = [e.txHash, e.asset, e.account].join(":");
        const total = (payments.get(key)?.total ?? 0n) + e.amount;
        payments.set(key, { ...e, total });
    };
    for (const e of entries) {
        const row = receipts.get(e.txHash);
        assert.equal(row?.status, 1, "business funding event has a successful receipt");
        switch (e.kind) {
        case "CompoundExecuted":
            assert.ok(e.amount0 > 0n && e.amount1 > 0n && e.liquidity > 0n && e.tokenId === pools.get(e.pool)?.tokenId,
                "positive compound into original NFT");
            compounded.add(e.pool);
            break;
        case "BuybackExecuted": {
            assert.ok(e.amount0 > 0n && e.amount1 > 0n, "positive buyback");
            assert.deepEqual(buybacks.get(e.txHash), { pool: e.pool, amountIn: e.amount0, burned: e.amount1 },
                "buyback matched native swap");
            buybacks.delete(e.txHash);
            const matching = burns.filter((b) => b.txHash === e.txHash && b.source === 3n);
            assert.deepEqual(matching.map((b) => [b.pool, b.meme, b.amount]), [[e.pool, e.launch, e.amount1]], "buyback matched MEME burn");
            boughtBack.add(e.pool);
            break;
        }
        case "DividendClaimed": {
            assert.ok(BigInt(row.timestamp) / 86400n > e.epoch && row.from === e.account && row.to === deployment.vault,
                "mature dividend claimed by holder");
            assert.ok(projects.get(e.launch)?.stocks.includes(e.asset), "registered dividend stock");
            const claim = dividends.get(e.txHash) ?? { counts: new Map(), payouts: 0 };
            assert.ok(!claim.launch || claim.launch === e.launch, "one launch per dividend claim");
            const epochs = claim.counts.get(e.asset) ?? new Set();
            assert.ok(!epochs.has(e.epoch), "duplicate reward asset and epoch");
            epochs.add(e.epoch);
            claim.counts.set(e.asset, epochs);
            claim.launch = e.launch;
            ++claim.payouts;
            dividends.set(e.txHash, claim);
            pay(e);
            break;
        }
        case "CreationFeePaid":
            issuanceFees += e.amount;
            break;
        case "TradeFeeRecipientChanged":
            tradeRecipient = e.account;
            break;
        case "IssuanceFeeRecipientChanged":
            issuanceRecipient = e.account;
            break;
        case "IssuanceFeesClaimed":
            assert.ok(e.amount > 0n && row.to === deployment.factory && row.from === e.account && e.account === issuanceRecipient,
                "issuance fees claimed by active beneficiary");
            ++issuanceClaims;
            break;
        case "RevenueClaimed":
            assert.ok(row.from === e.account && row.to === deployment.vault, "revenue claimed by beneficiary");
            if (e.launch) {
                assert.equal(e.account, projects.get(e.launch)?.creation.dev, "immutable Dev beneficiary");
                dev.add(e.launch);
            } else {
                assert.equal(e.account, tradeRecipient, "active platform trade beneficiary");
                platform.add(e.asset);
            }
            pay(e);
            break;
        }
    }
    assert.equal(compounded.size, pools.size, "each pool compounded into its original NFT");
    assert.equal(boughtBack.size, pools.size, "each pool has an actual buyback burn");
    assert.equal(buybacks.size, 0, "unexplained Vault swap");
    for (const { txHash, asset, account, total } of payments.values()) {
        assert.equal(assetDelta(receipts.get(txHash), asset, account, deployment.vault), total, "actual beneficiary token payment");
    }
    const thirty = [...dividends].filter(([, { launch, counts, payouts }]) => {
        const [stockA, stockB] = projects.get(launch).stocks;
        const first = counts.get(stockA);
        const second = counts.get(stockB);
        return payouts === 60 && first?.size === 30 && second?.size === 30 && [...first].every((epoch) => second.has(epoch));
    });
    assert.equal(thirty.length, 1, "actual thirty matured epochs paid in both dividend assets");
    assert.ok(platform.size > 0 && dev.size === projects.size && (issuanceFees === 0n || issuanceClaims > 0),
        "platform, Dev and configured issuance beneficiaries received payment");
    const [claimTx] = thirty[0];
    return { compoundedPools: compounded.size, buybackPools: boughtBack.size,
        buybackCount: entries.filter((e) => e.kind === "BuybackExecuted").length, dividendPayments: 60, claimTx,
        claimGas: BigInt(receipts.get(claimTx).gas), platformPaidAssets: platform.size, devPaidProjects: dev.size, issuanceClaims };
}
