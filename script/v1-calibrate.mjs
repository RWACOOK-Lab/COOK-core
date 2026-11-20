import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Contract, id } from "ethers";
import { integerSqrt, loadFixture, localProvider, preflight } from "../tools/v1-fixture.mjs";
import { parse, serialize } from "./v1-reconcile.mjs";

const [dir, evidencePath = `${dir}/calibration.json`, ...extra] = process.argv.slice(2);
assert.match(dir ?? "", /^temp\/cook-v1-run-[a-zA-Z0-9]+$/);
assert.equal(extra.length, 0, "pass a run directory and optionally a new evidence file");
const read = (name) => parse(readFileSync(`${dir}/${name}.json`, "utf8"));
const deployment = read("deployment");
const result = read("result");
const fixture = loadFixture();
const provider = localProvider();
const abi = (name) => JSON.parse(readFileSync(`abi/${name}.json`, "utf8"));
const factory = new Contract(deployment.factory, abi("CookV1Factory"), provider);
const policy = new Contract(deployment.policy, abi("CookV1Policy"), provider);
const tag = { blockTag: result.blockNumber };
const creator = deployment.users[0];
const Q96 = 1n << 96n;
const { spcxb, tslab } = fixture.assets;
const base = { name: "Calibration", symbol: "CAL", dev: deployment.users[2],
    lpFee: 30000, dividendBps: 4000, buybackBps: 2000, devBps: 1000 };
const observations = [];
const curves = [];
const rejectedBounds = [];
const salts = new Map();

async function preview(supply, stocks, weights, prices, tokenIs0) {
    const params = { ...base, wholeSupply: supply, pools: stocks.map((stock, i) => ({
        stock, weightBps: weights[i], targetSqrtStockPerMemeX96: prices[i]
    })) };
    const cacheKey = [supply, stocks.join(","), tokenIs0].join(":");
    if (salts.has(cacheKey)) {
        params.salt = salts.get(cacheKey);
        return (await factory.previewLaunch(creator, params, tag))[2];
    }
    for (let i = 0; i < 128; ++i) {
        params.salt = id(`curve calibration ${supply} ${i}`);
        const meme = await factory.predictTokenAddress(creator, params, tag);
        if (stocks.every((stock) => (BigInt(meme) < BigInt(stock)) === tokenIs0)) {
            salts.set(cacheKey, params.salt);
            return (await factory.previewLaunch(creator, params, tag))[2];
        }
    }
    assert.fail("could not find CREATE2 currency order");
}

try {
    await preflight(provider, fixture, { upstream: false });
    assert.equal((await provider.getBlock(tag.blockTag)).hash, result.blockHash);
    const { minStartTick, maxStartTick, tickSpacing } = fixture.candidate.launchTemplate;
    const tickAt = [minStartTick, -180011, maxStartTick];
    const points = [];
    for (const targetTick of tickAt) {
        const start = Math.floor(targetTick / tickSpacing) * tickSpacing;
        const [price, next] = await policy.sqrtBounds(targetTick, start + tickSpacing, tag);
        points.push({ sample: "selectedTick", targetTick, start, price },
            { sample: "nextBoundaryMinusOne", targetTick: start + tickSpacing, start, price: next - 1n });
    }
    const [minSqrt, upperExclusive] = await policy.sqrtBounds(minStartTick, maxStartTick + tickSpacing, tag);
    for (const supply of [21_000_000, 1_000_000_000, 10_000_000_000]) {
        for (const { sample, targetTick, start, price } of points) {
            for (const order of [true, false]) {
                for (const weights of [[10000], [1, 9999], [7000, 3000], [9999, 1]]) {
                    const stocks = [spcxb, tslab].slice(0, weights.length);
                    const quoted = await preview(supply, stocks, weights, weights.map(() => price), order);
                    for (const [i, p] of quoted.entries()) {
                        assert.equal(p.expectedDeposited + p.dust, p.inventory);
                        assert.ok(p.liquidity > 0n && p.dust <= p.dustLimit);
                        assert.equal(order ? p.tickLower : -p.tickUpper, BigInt(start));
                        const dev = (price ** 2n - p.alignedSqrtStockPerMemeX96 ** 2n) * 10000n / price ** 2n;
                        const ratioX96 = p.alignedSqrtStockPerMemeX96 * Q96 / price;
                        const requiredDeviationBps = 10000n - ratioX96 ** 2n * 10000n / Q96 ** 2n;
                        observations.push({ supply, sample, targetTick, alignedStartTick: start,
                            stock: stocks[i], weight: weights[i], memeIs0: order, requiredDeviationBps,
                            targetSqrt: price, effectiveSqrt: p.alignedSqrtStockPerMemeX96, canonicalSqrt: p.sqrtPriceX96,
                            deviationBpsFloor: dev, lower: p.tickLower, upper: p.tickUpper, liquidity: p.liquidity,
                            inventory: p.inventory, deposited: p.expectedDeposited, dust: p.dust, dustLimit: p.dustLimit });
                    }
                }
            }
        }
        for (const order of [true, false]) {
            for (const price of [minSqrt - 1n, upperExclusive]) {
                await assert.rejects(preview(supply, [spcxb], [10000], [price], order),
                    (error) => error.code === "CALL_EXCEPTION" && error.revert?.name === "InvalidTargetPrice");
                rejectedBounds.push({ supply, memeIs0: order, targetSqrt: price, error: "InvalidTargetPrice" });
            }
        }
        for (const fdv of [2500n, 10000n, 40000n]) {
            const stockPerUsdt = fixture.upstreamPools.spcxb.candidateStockPerUsdtRaw;
            const target = integerSqrt((fdv * stockPerUsdt << 192n) / (BigInt(supply) * 10n ** 18n));
            const [p] = await preview(supply, [spcxb], [10000], [target], true);
            const [, end] = await policy.sqrtBounds(p.tickLower, p.tickUpper, tag);
            const estimate = [2500n, 5000n, 9000n].map((soldBps) => {
                const remaining = p.expectedDeposited * (10000n - soldBps) / 10000n;
                const sqrtAt = p.liquidity * end * Q96 / (remaining * end + p.liquidity * Q96);
                const rawStockNeeded = (sqrtAt - p.sqrtPriceX96) * p.liquidity / Q96;
                return { soldBps, sqrtAt, rawStockNeeded, referenceUsdtRaw: rawStockNeeded * 10n ** 18n / stockPerUsdt };
            });
            curves.push({ supply, fdv, target, nativeStartSqrt: p.sqrtPriceX96, deposited: p.expectedDeposited, estimate });
        }
    }
    const extreme = (field, greater) => observations.reduce((winner, x) => greater
        ? x[field] > winner[field] ? x : winner : x[field] < winner[field] ? x : winner)[field];
    const output = { blockHash: result.blockHash, blockNumber: result.blockNumber, observations, curves, rejectedBounds,
        integerTargetRange: { minInclusive: minSqrt, maxInclusive: upperExclusive - 1n, upperExclusive },
        rangeMeasurements: { maxDust: extreme("dust", true), maxDeviationBpsFloor: extreme("deviationBpsFloor", true),
            maxRequiredDeviationBps: extreme("requiredDeviationBps", true),
            minObservedInventory: extreme("inventory", false), minObservedLiquidity: extreme("liquidity", false) } };
    writeFileSync(evidencePath, serialize(output) + "\n", { flag: "wx" });
    console.log(serialize({ blockHash: output.blockHash, observations: observations.length,
        rejectedBounds: rejectedBounds.length, ...output.rangeMeasurements }));
} finally { provider.destroy(); }
