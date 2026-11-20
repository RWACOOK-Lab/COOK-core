import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Contract, Interface, toBeHex } from "ethers";
import { ZERO, ERC20, slotAbi } from "./v1-fixture.mjs";

const readAbi = (name) => JSON.parse(readFileSync(new URL(`../abi/${name}.json`, import.meta.url), "utf8"));
const tokenAbi = readAbi("CookV1Token");
const factoryAbi = readAbi("CookV1Factory");
const factoryLogs = new Interface(factoryAbi);
const legacyFactoryLogs = new Interface([
    ...factoryAbi.filter((entry) => entry.name !== "LaunchCreated"),
    "event LaunchCreated(address indexed meme,address indexed creator,address indexed dev,string name,string symbol,uint128 initialSupply,uint24 lpFee,uint16 dividendBps,uint16 buybackBps,uint16 devBps,bytes32 salt)"
]);
const vaultLogs = new Interface(readAbi("CookV1Vault"));
const policyLogs = new Interface(readAbi("CookV1Policy"));
const tokenLogs = new Interface(tokenAbi);
const swapLogs = new Interface(JSON.parse(readFileSync(new URL("../subgraph/abis/PoolManager.json", import.meta.url), "utf8")));
const transfers = new Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
const abs = (n) => n < 0n ? -n : n;
const key = (...parts) => parts.join(":");
const DAY = 86400n;
const logKey = ({ blockHash, txHash, logIndex }) => key(blockHash, txHash, logIndex);
const historyFields = ({ blockHash, txHash, timestamp, blockNumber }, entry) => ({ blockHash, txHash,
    logIndex: String(entry.index), timestamp: String(timestamp), blockNumber: String(blockNumber) });
const sum = (items) => items.reduce((a, b) => a + b, 0n);
const requireValue = (map, id, make) => {
    if (!map.has(id)) map.set(id, make());
    return map.get(id);
};

export function calculateLedgers(rows, launches, deployment, { legacyLaunchEvent = false } = {}) {
    const projects = new Map();
    const pools = new Map();
    const fees = new Map();
    const assets = new Map();
    const epochs = new Map();
    const devs = new Map();
    const launchAt = new Set();
    const pendingAllocations = new Map();
    const swaps = [];
    const burns = [];
    const ledgerEvents = [];
    const checkpoints = [];
    const protocol = {};
    let issuanceAccrued = 0n;
    let issuancePaid = 0n;
    for (const l of launches) {
        projects.set(l.meme, { address: l.meme, launch: l, minted: BigInt(l.params.wholeSupply) * 10n ** 18n,
            burned: 0n, memeVolume: 0n, holders: new Map() });
        for (const p of l.pools) {
            pools.set(p.id, { ...p, positionLiquidity: p.initialLiquidity, activeLiquidity: p.key.currency0 === p.meme ? p.initialLiquidity : 0n,
                stockVolume: 0n, memeVolume: 0n, buys: 0, sells: 0, swapCount: 0, compoundNonce: 0n, buybackNonce: 0n,
                lastBuyback: 0n });
        }
    }
    const assetAt = (asset) => requireValue(assets, asset, () => ({ asset, liability: 0n, walletBalance: 0n, platform: 0n, platformPaid: 0n }));
    const feeAt = (pool, asset) => requireValue(fees, key(pool, asset), () => ({
        pool, asset, received: 0n, allocated: Array(6).fill(0n),
        rounding: 0n, lp: 0n, buyback: 0n, compounded: 0n, spent: 0n
    }));
    const epochAt = (meme, asset, epoch) => requireValue(epochs, key(meme, asset, epoch),
        () => ({ meme, asset, epoch, budget: 0n, paid: 0n, rolled: false, holdersPaid: new Set() }));
    const devAt = (meme, asset) => requireValue(devs, key(meme, asset), () => ({ meme, asset, available: 0n, paid: 0n }));
    const trackedAssets = new Set([...pools.values()].flatMap((p) => [p.meme, p.stock]));
    const holderAt = (meme, who) => requireValue(projects.get(meme).holders, who,
        () => ({ who, balance: 0n, eligible: false, changes: [] }));
    function integral(h, end) {
        let cursor = 0n;
        let eligible = false;
        let balance = 0n;
        let result = 0n;
        for (const change of h?.changes ?? []) {
            if (change.t >= end) break;
            if (eligible) result += balance * (change.t - cursor);
            cursor = change.t;
            ({ eligible, balance } = change);
        }
        return result + (eligible ? balance * (end - cursor) : 0n);
    }
    function weight(h, epoch, asOf = (epoch + 1n) * DAY) {
        const start = epoch * DAY;
        const end = start + DAY < asOf ? start + DAY : asOf;
        return end > start ? integral(h, end) - integral(h, start) : 0n;
    }
    function write(h, t, event, meme, leg = 0) {
        h.changes.push({ t, balance: h.balance, eligible: h.eligible });
        if (event) checkpoints.push({ ...event, leg, meme: meme.toLowerCase(), account: h.who.toLowerCase(),
            balance: String(h.balance), eligible: h.eligible, cumulative: String(integral(h, t)) });
    }

    function harvest(p, asset, income, timestamp) {
        const ledger = feeAt(p.id, asset);
        if (income === 0n) return;
        const maker = projects.get(p.meme).launch.params;
        const D = BigInt(maker.dividendBps), B = BigInt(maker.buybackBps), V = BigInt(maker.devBps);
        const bps = asset === p.meme ? [1000n, 2000n, 0n, 0n, V, D + B] : [1000n, 2000n, D, B, V, 0n];
        const total = ledger.received + income;
        const next = bps.map((part) => total * part / 10000n);
        const delta = next.map((value, i) => value - ledger.allocated[i]);
        const dust = total - sum(next);
        assert.equal(ledger.rounding + income, sum(delta) + dust);
        ledger.rounding = dust;
        ledger.received = total;
        ledger.allocated = next;
        ledger.lp += delta[1];
        ledger.buyback += delta[3];
        const backing = assetAt(asset);
        backing.liability += income - delta[5];
        backing.platform += delta[0];
        devAt(p.meme, asset).available += delta[4];
        const epoch = timestamp / DAY + 1n;
        if (delta[2] !== 0n) epochAt(p.meme, asset, epoch).budget += delta[2];
        pendingAllocations.set(key(p.id, asset), { delta, dust, epoch });
    }

    const sortLogs = (a, b) => a.index - b.index;
    for (const r of rows) {
        if (r.status !== 1) { assert.equal(r.logs.length, 0); continue; }
        const t = BigInt(r.timestamp);
        let native;
        const observed = (asset, direction) => native?.[direction].get(asset) ?? 0n;
        for (const entry of r.logs.toSorted(sortLogs)) {
            const indexed = r.blockNumber >= deployment.blockNumber;
            const history = { ...historyFields(r, entry), chainId: String(deployment.chainId) };
            if (trackedAssets.has(entry.address)) {
                const log = transfers.parseLog(entry);
                if (log) {
                    const { from, to, value } = log.args;
                    const backing = assetAt(entry.address);
                    if (from === deployment.vault) backing.walletBalance -= value;
                    if (to === deployment.vault) backing.walletBalance += value;
                    if (native) {
                        const add = (side) => side.set(entry.address, (side.get(entry.address) ?? 0n) + value);
                        if (from === deployment.poolManager && to === deployment.vault) add(native.in);
                        if (from === deployment.vault && to === deployment.poolManager) add(native.out);
                        if (from === deployment.vault && to === ZERO) add(native.burn);
                    }
                    if (projects.has(entry.address) && from !== to && value !== 0n) {
                        const project = projects.get(entry.address);
                        let eligibleChange = 0n;
                        if (from !== ZERO) {
                            const h = holderAt(entry.address, from);
                            if (h.eligible) eligibleChange -= value;
                            h.balance -= value;
                            write(h, t, history, entry.address);
                        }
                        if (to !== ZERO) {
                            const h = holderAt(entry.address, to);
                            if (h.eligible) eligibleChange += value;
                            h.balance += value;
                            // The dynamic template seeds the constructor mint from LaunchCreated.
                            write(h, t, from !== ZERO ? history : null, entry.address, 1);
                        }
                        if (eligibleChange !== 0n) project.weightAsOf = t;
                    }
                }
            }
            const source = entry.address === deployment.factory ? (legacyLaunchEvent ? legacyFactoryLogs : factoryLogs)
                : entry.address === deployment.vault ? vaultLogs
                : entry.address === deployment.poolManager ? swapLogs
                : entry.address === deployment.policy ? policyLogs
                : projects.has(entry.address) ? tokenLogs : null;
            const log = source?.parseLog(entry);
            if (!log) continue;
            const a = log.args;
            const p = pools.get(a.poolId ?? a.id);
            const indexLedger = (fields) => {
                if (indexed) ledgerEvents.push({ ...history, kind: log.name, ...fields });
            };
            const poolFields = p && { pool: p.id, launch: p.meme };
            switch (log.name) {
            case "LaunchCreated": {
                const project = projects.get(a.meme);
                assert.ok(project && !project.creation);
                assert.equal(a.initialSupply, project.minted);
                project.creation = { creator: a.creator, dev: a.dev, name: a.name, symbol: a.symbol,
                    lpFee: a.lpFee, dividendBps: a.dividendBps, buybackBps: a.buybackBps, devBps: a.devBps,
                    chainId: String(deployment.chainId), creationBlock: r.blockNumber,
                    creationBlockHash: r.blockHash, creationTx: r.txHash };
                if (!legacyLaunchEvent) {
                    assert.deepEqual([...a.stocks], project.launch.pools.map(({ stock }) => stock));
                    project.stocks = [...a.stocks];
                }
                project.weightAsOf = t;
                break;
            }
            case "PoolRegistered":
                assert.ok(p && !p.registration);
                assert.equal(projects.get(a.meme).creation?.creationTx, r.txHash, "registration in creation transaction");
                assert.deepEqual([a.meme, a.stock, a.currency0, a.currency1, a.tokenId, a.liquidity],
                    [p.meme, p.stock, p.key.currency0, p.key.currency1, p.tokenId, p.initialLiquidity]);
                p.registration = { lpFee: a.lpFee, tickSpacing: a.tickSpacing, tickLower: a.tickLower,
                    tickUpper: a.tickUpper, initialSqrtPriceX96: a.sqrtPriceX96,
                    targetSqrtStockPerMemeX96: a.targetSqrtStockPerMemeX96,
                    alignedSqrtStockPerMemeX96: a.alignedSqrtStockPerMemeX96, weightBps: a.weightBps,
                    inventory: a.inventory, deposited: a.deposited, dust: a.dust,
                    initialPositionLiquidity: a.liquidity };
                launchAt.add(p.id);
                break;
            case "CreationFeePaid":
                issuanceAccrued += a.amount;
                projects.get(a.meme).issuanceFee = a.amount;
                indexLedger({ launch: a.meme, account: a.recipient, amount: a.amount });
                break;
            case "IssuanceFeesClaimed":
                issuanceAccrued -= a.amount; issuancePaid += a.amount;
                indexLedger({ account: a.recipient, amount: a.amount });
                break;
            case "IssuanceFeeRecipientChanged":
                protocol.issuanceRecipient = a.recipient;
                indexLedger({ account: a.recipient });
                break;
            case "TradeFeeRecipientChanged":
                protocol.tradeRecipient = a.recipient;
                indexLedger({ account: a.recipient });
                break;
            case "ExecutionPolicyConfigured":
                assert.equal(a.policy, deployment.policy);
                protocol.quoteSigner = a.signer;
                protocol.policyVersion = a.version;
                break;
            case "QuotePolicyChanged":
                if (!indexed) break;
                protocol.quoteSigner = a.signer;
                protocol.policyVersion = a.policyVersion;
                indexLedger({ account: a.signer, nonce: a.policyVersion, reason: a.rotated ? 1 : 0 });
                break;
            case "Swap":
                if (!p || !launchAt.has(p.id)) break;
                {
                    const first = p.stock === p.key.currency0;
                    const stock = first ? a.amount0 : a.amount1;
                    const meme = first ? a.amount1 : a.amount0;
                    if (a.sender === deployment.vault) native = { kind: "buyback", pool: p.id,
                        stock, meme, in: new Map(), out: new Map(), burn: new Map() };
                    p.stockVolume += abs(stock); p.memeVolume += abs(meme);
                    p.sqrtPrice = a.sqrtPriceX96; p.tick = a.tick; p.activeLiquidity = a.liquidity;
                    p.swapCount += 1;
                    if (stock < 0n) p.buys += 1;
                    if (meme < 0n) p.sells += 1;
                    projects.get(p.meme).memeVolume += abs(meme);
                    swaps.push({ ...history, pool: p.id, stock: abs(stock), meme: abs(meme),
                        sender: a.sender, amount0: a.amount0, amount1: a.amount1, isBuy: stock < 0n,
                        fee: a.fee, tick: a.tick, activeLiquidity: a.liquidity, sqrtPriceX96: a.sqrtPriceX96 });
                }
                break;
            case "ModifyLiquidity":
                if (!p || !launchAt.has(p.id)) break;
                indexLedger({ ...poolFields, account: a.sender, liquidity: a.liquidityDelta });
                if (a.tickLower <= p.tick && p.tick < a.tickUpper) p.activeLiquidity += a.liquidityDelta;
                if (a.sender === deployment.positionManager && a.salt === toBeHex(p.tokenId, 32)) {
                    assert.equal(a.tickLower, p.lower);
                    assert.equal(a.tickUpper, p.upper);
                    native = { kind: "modify", pool: p.id, liquidityDelta: a.liquidityDelta,
                        in: new Map(), out: new Map(), burn: new Map() };
                }
                break;
            case "FeesHarvested":
                indexLedger({ ...poolFields, amount0: a.amount0, amount1: a.amount1 });
                assert.equal(native?.kind, "modify");
                assert.equal(native.pool, p.id);
                assert.equal(native.liquidityDelta, 0n);
                assert.equal(observed(p.key.currency0, "in"), a.amount0);
                assert.equal(observed(p.key.currency1, "in"), a.amount1);
                harvest(p, p.key.currency0, a.amount0, t);
                harvest(p, p.key.currency1, a.amount1, t);
                native = undefined;
                break;
            case "RevenueAllocated": {
                indexLedger({ ...poolFields, asset: a.asset, allocated: [...a.allocated], remainder: a.rounding });
                const k = key(p.id, a.asset);
                const predicted = pendingAllocations.get(k);
                assert.ok(predicted, "missing corresponding native harvest");
                assert.deepEqual([...a.allocated], predicted.delta);
                assert.equal(a.rounding, predicted.dust);
                if (predicted.delta[2] === 0n) pendingAllocations.delete(k);
                break;
            }
            case "RewardBudgetFunded": {
                indexLedger({ ...poolFields, asset: a.asset, epoch: a.epoch, amount: a.amount });
                const k = key(p.id, a.asset);
                const predicted = pendingAllocations.get(k);
                assert.equal(predicted.epoch, a.epoch);
                assert.equal(predicted.delta[2], a.amount);
                pendingAllocations.delete(k);
                break;
            }
            case "RevenueClaimed": {
                indexLedger({ launch: a.meme === ZERO ? null : a.meme, asset: a.asset, account: a.recipient, amount: a.amount });
                const backing = assetAt(a.asset);
                const balance = a.meme === ZERO ? backing.platform : devAt(a.meme, a.asset).available;
                assert.equal(balance, a.amount);
                backing.liability -= a.amount;
                if (a.meme === ZERO) { backing.platform = 0n; backing.platformPaid += a.amount; }
                else { const dev = devAt(a.meme, a.asset); dev.available = 0n; dev.paid += a.amount; }
                break;
            }
            case "DividendEligibilityChanged": {
                const h = holderAt(a.meme, a.account);
                if (h.balance !== 0n && h.eligible !== a.enabled) projects.get(a.meme).weightAsOf = t;
                h.eligible = a.enabled;
                write(h, t, history, a.meme);
                break;
            }
            case "EmptyEpochRolled": {
                indexLedger({ launch: a.meme, asset: a.asset, epoch: a.fromEpoch, targetEpoch: a.toEpoch, amount: a.amount });
                assert.equal(sum([...projects.get(a.meme).holders.values()].map((h) => weight(h, a.fromEpoch))), 0n);
                const from = epochAt(a.meme, a.asset, a.fromEpoch);
                const to = epochAt(a.meme, a.asset, a.toEpoch);
                assert.equal(a.toEpoch, t / DAY + 1n);
                assert.equal(from.budget, a.amount);
                from.budget = 0n; from.rolled = true; to.budget += a.amount;
                break;
            }
            case "DividendClaimed": {
                indexLedger({ launch: a.meme, asset: a.asset, account: a.holder, epoch: a.epoch, amount: a.amount });
                const holders = projects.get(a.meme).holders;
                const personal = weight(holders.get(a.holder), a.epoch);
                const total = sum([...holders.values()].map((h) => weight(h, a.epoch)));
                const ledger = epochAt(a.meme, a.asset, a.epoch);
                assert.ok(!ledger.holdersPaid.has(a.holder) && total >= personal && personal > 0n);
                assert.equal(a.amount, ledger.budget * personal / total);
                ledger.holdersPaid.add(a.holder);
                ledger.paid += a.amount;
                assetAt(a.asset).liability -= a.amount;
                break;
            }
            case "CompoundExecuted":
                indexLedger({ ...poolFields, amount0: a.amount0, amount1: a.amount1, liquidity: a.addedLiquidity,
                    tokenId: a.tokenId, nonce: a.nonce });
                assert.equal(native?.kind, "modify");
                assert.equal(native.pool, p.id);
                assert.equal(native.liquidityDelta, a.addedLiquidity);
                assert.equal(observed(p.key.currency0, "out"), a.amount0);
                assert.equal(observed(p.key.currency1, "out"), a.amount1);
                native = undefined;
                assert.equal(p.compoundNonce++, a.nonce);
                assert.equal(p.positionLiquidity + a.addedLiquidity, a.liquidity);
                p.positionLiquidity = a.liquidity;
                for (const [asset, amount] of [[p.key.currency0, a.amount0], [p.key.currency1, a.amount1]]) {
                    const fee = feeAt(p.id, asset);
                    fee.lp -= amount; fee.compounded += amount;
                    assetAt(asset).liability -= amount;
                }
                break;
            case "BuybackExecuted": {
                indexLedger({ ...poolFields, asset: p.stock, amount0: a.amountIn, amount1: a.burned, nonce: a.nonce });
                assert.equal(native?.kind, "buyback");
                assert.equal(native.pool, p.id);
                assert.equal(native.stock, -a.amountIn);
                assert.equal(native.meme, a.burned);
                assert.equal(observed(p.stock, "out"), a.amountIn);
                assert.equal(observed(p.meme, "in"), a.burned);
                assert.equal(observed(p.meme, "burn"), a.burned);
                native = undefined;
                const f = feeAt(p.id, p.stock);
                assert.ok(a.amountIn <= f.buyback / 10n);
                assert.equal(p.buybackNonce++, a.nonce);
                assert.ok(a.timestamp >= (p.lastBuyback || p.createdAt) + 21600n);
                p.lastBuyback = a.timestamp;
                f.buyback -= a.amountIn; f.spent += a.amountIn;
                assetAt(p.stock).liability -= a.amountIn;
                break;
            }
            case "MemeBurned": {
                const project = projects.get(a.meme);
                project.burned += a.amount;
                assert.equal(a.newTotalSupply, project.minted - project.burned);
                burns.push({ ...history, meme: a.meme, source: a.source, amount: a.amount,
                    pool: a.source === 0n ? null : a.poolId, holder: a.source === 0n ? a.holder : null,
                    totalSupply: a.newTotalSupply });
                break;
            }
            case "CompoundSkipped":
            case "BuybackSkipped":
                indexLedger({ ...poolFields, reason: Number(a.reason) });
                break;
            }
        }
        assert.equal(pendingAllocations.size, 0, "receipt has every expected allocation");
    }
    return { projects, pools, fees, assets, epochs, devs, swaps, burns, ledgerEvents, checkpoints,
        protocol, issuanceAccrued, issuancePaid, weight, integral };
}

async function inBatches(items, check) {
    for (let i = 0; i < items.length; i += 16) {
        await Promise.all(items.slice(i, i + 16).map(check));
    }
}

export function summarizeReceipts(rows, result, { vault, router }) {
    assert.ok([["routes", "routes"], ["full", "onchain"], ["resume", "onchain"]]
        .some(([mode, scope]) => result.runMode === mode && result.scope === scope), "receipt run mode and scope");
    assert.equal(rows.length, result.receipts, "recorded receipt count");
    assert.ok(rows.length > 0, "empty receipt journal");
    const required = new Map([
        ...["USDT-V3-V4", "MEME-V4-V3-USDT", "USDT-V4-V4", "MEME-V4-V4-USDT"]
            .map((kind) => [kind + "FinalMinOutRollback", router])
    ]);
    if (result.scope === "onchain") {
        for (const kind of ["Dividend31EpochsRejected", "CreatorCannotClaimDev", "RevokedQuoteRejected"]) {
            required.set(kind, vault);
        }
    }
    const blocks = new Map();
    const receipts = new Set();
    const logIds = new Set();
    const reverts = new Map();
    let prior = -1;
    for (const r of rows) {
        assert.ok(Number.isSafeInteger(r.blockNumber) && r.blockNumber >= prior && r.blockNumber <= result.blockNumber,
            "receipt block order and target");
        prior = r.blockNumber;
        assert.match(r.txHash ?? "", /^0x[0-9a-f]{64}$/, "receipt transaction hash");
        assert.match(r.blockHash ?? "", /^0x[0-9a-f]{64}$/, "receipt block hash");
        assert.ok(!receipts.has(r.txHash), `duplicate receipt ${r.txHash}`);
        receipts.add(r.txHash);
        assert.ok(r.status === 0 || r.status === 1, `invalid receipt status ${r.kind}`);
        if (r.status === 0) {
            assert.ok(required.has(r.kind) && !reverts.has(r.kind), `unexpected or duplicate reverted scenario ${r.kind}`);
            assert.equal(r.to, required.get(r.kind), `reverted scenario target ${r.kind}`);
            assert.equal(r.logs.length, 0, `reverted scenario has logs ${r.kind}`);
            reverts.set(r.kind, { kind: r.kind, txHash: r.txHash, to: r.to, status: r.status });
        } else {
            assert.ok(!required.has(r.kind), `expected failed receipt ${r.kind}`);
        }
        if (blocks.has(r.blockNumber)) assert.deepEqual(blocks.get(r.blockNumber), [r.blockHash, r.timestamp]);
        else blocks.set(r.blockNumber, [r.blockHash, r.timestamp]);
        for (const entry of r.logs) {
            const id = logKey(historyFields(r, entry));
            assert.ok(!logIds.has(id), `duplicate receipt log ${id}`);
            logIds.add(id);
        }
    }
    assert.equal(reverts.size, required.size,
        `missing reverted scenarios: ${[...required.keys()].filter((kind) => !reverts.has(kind)).join(", ")}`);
    const expectedReverts = [...reverts.values()];
    assert.deepEqual(expectedReverts, result.expectedReverts, "recorded revert transaction hashes, targets and statuses");
    const last = rows.at(-1);
    assert.deepEqual([last.blockNumber, last.blockHash], [result.blockNumber, result.blockHash], "last receipt target block");
    return { receipts: receipts.size, receiptBlocks: blocks.size, checkedLogs: logIds.size,
        successfulReceipts: receipts.size - reverts.size, expectedReverts };
}

export async function compareReceipts(provider, fixture, deployment, finalBlock, rows, model) {
    const summary = summarizeReceipts(rows, finalBlock, { vault: deployment.vault, router: fixture.contracts.universalRouter.address });
    const blocks = new Map(rows.map((r) => [r.blockNumber, [r.blockHash, r.timestamp]]));
    const logIds = new Set(rows.flatMap((r) => r.logs.map((entry) => logKey(historyFields(r, entry)))));
    await inBatches([...blocks], async ([number, expected]) => {
        const block = await provider.getBlock(number);
        assert.deepEqual([block.hash, block.timestamp], expected, `receipt block ${number}`);
    });
    await inBatches(rows, async (r) => {
        const receipt = await provider.getTransactionReceipt(r.txHash);
        assert.ok(receipt, `missing RPC receipt ${r.txHash}`);
        assert.deepEqual([receipt.blockHash, receipt.blockNumber, receipt.status, receipt.from, receipt.to, receipt.gasUsed],
            [r.blockHash, r.blockNumber, r.status, r.from, r.to, BigInt(r.gas)], `receipt ${r.txHash}`);
        const logs = receipt.logs.map(({ address, topics, data, index }) => ({ address, topics: [...topics], data, index }));
        assert.deepEqual(logs, r.logs, `receipt logs ${r.txHash}`);
    });
    const logs = await provider.getLogs({
        address: [deployment.factory, deployment.vault, deployment.policy, deployment.poolManager, ...model.projects.keys()],
        fromBlock: deployment.blockNumber, toBlock: finalBlock.blockNumber
    });
    for (const log of logs) {
        if (log.address === deployment.poolManager && !model.pools.has(log.topics[1])) continue;
        const id = logKey({ blockHash: log.blockHash, txHash: log.transactionHash, logIndex: log.index });
        assert.ok(logIds.has(id), `chain log missing from original receipts ${id}`);
    }
    return summary;
}

function twabDays(project, model, asOf) {
    const days = new Set([asOf / DAY]);
    for (const e of model.epochs.values()) if (e.meme === project.address) days.add(e.epoch);
    return days;
}

export function rpcEvidence(block, timestamp, model) {
    const projects = [...model.projects.values()];
    return {
        blockHash: block.blockHash, blockNumber: block.blockNumber, timestamp, protocol: model.protocol,
        projects: projects.map((p) => ({ meme: p.address, minted: p.minted, supply: p.minted - p.burned,
            burned: p.burned, memeVolume: p.memeVolume })),
        pools: [...model.pools.values()].map((p) => ({ ...p,
            ledgers: [p.stock, p.meme].map((asset) => model.fees.get(key(p.id, asset))) })),
        assets: [...model.assets.values()].map((a) => ({ ...a, surplus: a.walletBalance - a.liability,
            outstandingFromLedgers: a.liability })),
        rewardEpochs: model.epochs.size, issuanceAccrued: model.issuanceAccrued, issuancePaid: model.issuancePaid,
        twabChecks: projects.reduce((count, p) => count + twabDays(p, model, BigInt(timestamp)).size * p.holders.size, 0)
    };
}

export function verifyReplayTransactions(replay, deployment) {
    const [create, buy, sell, replaceCreate, replaceBuy] = replay.branchReceipts;
    const events = (receipt, source, iface, name) => receipt.logs.filter((log) => log.address === source)
        .map((log) => iface.parseLog(log)).filter((log) => log?.name === name).map((log) => log.args);
    const exactlyOne = (entries, label) => {
        assert.equal(entries.length, 1, label);
        return entries[0];
    };
    const launch = (r) => {
        const created = exactlyOne(events(r, deployment.factory, factoryLogs, "LaunchCreated"), "replay launch event");
        const registered = exactlyOne(events(r, deployment.factory, factoryLogs, "PoolRegistered"), "replay pool event");
        assert.deepEqual([...created.stocks], [registered.stock]);
        assert.equal(registered.meme, created.meme);
        const burned = sum(events(r, created.meme, tokenLogs, "MemeBurned").map((event) => event.amount));
        assert.equal(burned, registered.dust);
        return { meme: created.meme, id: registered.poolId, memeIs0: registered.currency0 === created.meme,
            burned, supply: created.initialSupply - burned };
    };
    const swap = (r, market, isBuy) => {
        const event = exactlyOne(events(r, deployment.poolManager, swapLogs, "Swap"), "replay swap event");
        assert.equal(event.id, market.id);
        const memeAmount = market.memeIs0 ? event.amount0 : event.amount1;
        assert.ok(isBuy ? memeAmount > 0n : memeAmount < 0n, "replay swap direction");
        return memeAmount;
    };
    const snapshot = (graph, market, user, swaps, balance, volume) => {
        const project = exactlyOne(graph.launches.filter((l) => l.id === market.meme.toLowerCase()), "indexed replay launch");
        assert.deepEqual(project.pools, [{ id: market.id, swapCount: String(swaps) }]);
        assert.deepEqual([project.totalSupply, project.burned, project.memeVolume],
            [market.supply, market.burned, volume].map(String), "replay supply, burns and volume");
        const holder = exactlyOne(project.holders.filter((h) => h.account === user.toLowerCase()), "indexed replay holder");
        assert.equal(holder.balance, String(balance), "replay holder balance");
    };
    const original = launch(create);
    const replacement = launch(replaceCreate);
    assert.deepEqual(original, replacement, "same launch and pool on both branches");
    assert.deepEqual([buy.from, sell.from, replaceCreate.from, replaceBuy.from], Array(4).fill(create.from));
    const bought = swap(buy, original, true);
    const sold = swap(sell, original, false);
    const replacementBought = swap(replaceBuy, replacement, true);
    snapshot(replay.creation, original, buy.from, 1, bought, bought);
    snapshot(replay.discarded, original, buy.from, 2, bought + sold, bought - sold);
    snapshot(replay.after, replacement, replaceBuy.from, 1, replacementBought, replacementBought);
}

export async function compareRpc(provider, fixture, deployment, finalBlock, model) {
    const tag = { blockTag: finalBlock.blockNumber };
    const block = await provider.getBlock(tag.blockTag);
    assert.equal(block.hash, finalBlock.blockHash);
    const asOf = BigInt(block.timestamp);
    const factory = new Contract(deployment.factory, readAbi("CookV1Factory"), provider);
    const vault = new Contract(deployment.vault, readAbi("CookV1Vault"), provider);
    const policy = new Contract(deployment.policy, readAbi("CookV1Policy"), provider);
    const state = new Contract(fixture.contracts.stateView.address, slotAbi, provider);
    const posm = new Contract(deployment.positionManager, [
        "function getPositionLiquidity(uint256) view returns (uint128)", "function ownerOf(uint256) view returns (address)"
    ], provider);
    const protocol = {
        issuanceRecipient: await factory.issuanceFeeRecipient(tag),
        tradeRecipient: await factory.tradeFeeRecipient(tag),
        quoteSigner: await policy.quoteSigner(tag),
        policyVersion: await policy.policyVersion(tag)
    };
    assert.deepEqual(protocol, model.protocol);
    for (const p of model.projects.values()) {
        const token = new Contract(p.address, tokenAbi, provider);
        const supply = await token.totalSupply(tag);
        assert.equal(supply + p.burned, p.minted);
        for (const holder of p.holders.values()) {
            assert.equal(await token.balanceOf(holder.who, tag), holder.balance, "holder balance");
            assert.equal(await token.dividendEligible(holder.who, tag), holder.eligible);
        }
        const eligible = sum([...p.holders.values()].filter((h) => h.eligible).map((h) => h.balance));
        assert.equal(await token.eligibleSupply(tag), eligible);
        const owners = [...p.holders.values()];
        const checks = [...twabDays(p, model, asOf)].flatMap((day) => {
            const weights = owners.map((holder) => model.weight(holder, day, asOf));
            const total = sum(weights);
            return owners.map((holder, i) => ({ who: holder.who, day, personal: weights[i], total }));
        });
        await inBatches(checks, async ({ who, day, personal, total }) => {
            assert.deepEqual([...(await token.dividendWeights(who, day, tag))], [personal, total],
                `TWAB ${p.address} ${who} epoch ${day}`);
        });
    }
    for (const p of model.pools.values()) {
        const [sqrtPrice, tick] = await state.getSlot0(p.id, tag);
        assert.equal(sqrtPrice, p.sqrtPrice);
        assert.equal(tick, p.tick);
        assert.equal(await state.getLiquidity(p.id, tag), p.activeLiquidity);
        assert.equal(await posm.ownerOf(p.tokenId, tag), deployment.vault);
        assert.equal(await posm.getPositionLiquidity(p.tokenId, tag), p.positionLiquidity);
        assert.deepEqual([...(await vault.poolExecution(p.id, tag))], [p.compoundNonce, p.buybackNonce, p.lastBuyback]);
        for (const asset of [p.stock, p.meme]) {
            const obtained = await vault.feeLedger(p.id, asset, tag);
            const want = model.fees.get(key(p.id, asset));
            assert.deepEqual([obtained.received, [...obtained.allocated], obtained.rounding, obtained.lpAvailable,
                obtained.buybackAvailable], [want.received, want.allocated, want.rounding, want.lp, want.buyback]);
        }
    }
    for (const a of model.assets.values()) {
        const amount = (await policy.assetBacking(deployment.vault, a.asset, tag))[0];
        const liability = await vault.totalLiability(a.asset, tag);
        const fee = [...model.fees.values()].filter((f) => f.asset === a.asset);
        const rewards = [...model.epochs.values()].filter((e) => e.asset === a.asset);
        const devs = [...model.devs.values()].filter((d) => d.asset === a.asset);
        const independentDebt = sum(fee.map((f) => f.lp + f.buyback + f.rounding))
            + sum(rewards.map((e) => e.budget - e.paid)) + sum(devs.map((d) => d.available)) + a.platform;
        assert.equal(amount, a.walletBalance);
        assert.equal(liability, a.liability);
        assert.equal(liability, independentDebt);
        assert.ok(amount >= liability);
        assert.equal(await vault.platformClaimable(a.asset, tag), a.platform);
    }
    for (const expected of model.epochs.values()) {
        const { meme, asset, epoch, budget, paid, rolled } = expected;
        assert.deepEqual([...(await vault.rewardEpochs(meme, asset, epoch, tag))], [budget, paid, rolled]);
        for (const who of expected.holdersPaid) {
            assert.equal(await vault.dividendClaimed(meme, asset, epoch, who, tag), true);
        }
    }
    for (const d of model.devs.values()) {
        assert.equal(await vault.devClaimable(d.meme, d.asset, tag), d.available);
    }
    assert.equal(await factory.nativeIssuanceFeesAccrued(tag), model.issuanceAccrued);
    assert.equal((await provider.getBlock(tag.blockTag)).hash, finalBlock.blockHash);
    return rpcEvidence(finalBlock, block.timestamp, model);
}

const address = (value) => value?.toLowerCase() ?? null;
const raw = (value) => value == null ? null : String(value);

function compareEntries(actual, expected, identity, check, label) {
    const remaining = new Map(expected.map((row) => [identity(row), row]));
    assert.equal(remaining.size, expected.length, `duplicate expected ${label}`);
    for (const got of actual) {
        const id = identity(got);
        const want = remaining.get(id);
        assert.ok(want, `unexpected or duplicate ${label} ${id}`);
        check(got, want, `${label} ${id}`);
        remaining.delete(id);
    }
    assert.equal(remaining.size, 0, `missing ${label}: ${remaining.keys().next().value}`);
}

export function compareGraph(graph, finalBlock, model, { legacySnapshot = false } = {}) {
    assert.equal(graph._meta.block.hash, finalBlock.blockHash);
    assert.equal(graph._meta.block.number, finalBlock.blockNumber);
    assert.equal(graph._meta.hasIndexingErrors, false);
    const asOf = BigInt(graph._meta.block.timestamp);
    const same = (want, got, label) => assert.equal(BigInt(got), BigInt(want), label);
    const matchMetadata = (got, want, label) => {
        if (!legacySnapshot || got.id !== undefined) {
            const suffix = Buffer.alloc(want.leg === undefined ? 4 : 8);
            suffix.writeUInt32LE(Number(want.logIndex));
            if (want.leg !== undefined) suffix.writeUInt32LE(want.leg, 4);
            const id = want.blockHash + want.txHash.slice(2) + suffix.toString("hex");
            assert.equal(got.id, id, `${label} entity id`);
        }
        for (const field of ["timestamp", "blockNumber", "chainId"]) {
            if (!legacySnapshot || got[field] !== undefined) assert.equal(got[field], want[field], `${label} ${field}`);
        }
    };
    for (const [field, value] of Object.entries(model.protocol)) {
        assert.equal(graph.protocol[field], typeof value === "bigint" ? String(value) : address(value), field);
    }
    same(model.issuanceAccrued, graph.protocol.issuanceFeesAccrued);
    same(model.issuancePaid, graph.protocol.issuanceFeesPaid);

    compareEntries(graph.ledgerEvents, model.ledgerEvents, logKey, (got, want, label) => {
        assert.equal(got.kind, want.kind, label);
        matchMetadata(got, want, label);
        for (const field of ["pool", "launch"]) assert.equal(got[field]?.id ?? null, address(want[field]), `${label} ${field}`);
        for (const field of ["asset", "account"]) assert.equal(got[field], address(want[field]), `${label} ${field}`);
        for (const field of ["amount", "amount0", "amount1", "remainder", "epoch", "targetEpoch", "tokenId", "liquidity", "nonce"]) {
            assert.equal(got[field], raw(want[field]), `${label} ${field}`);
        }
        assert.deepEqual(got.allocated, want.allocated?.map(String) ?? null, `${label} allocated`);
        assert.equal(got.reason, want.reason ?? null, `${label} reason`);
    }, "ledger event");

    const projects = new Map([...model.projects.values()].map((p) => [address(p.address), p]));
    const burnsByProject = new Map();
    for (const burn of model.burns) requireValue(burnsByProject, burn.meme, () => []).push(burn);
    const epochsByProject = new Map();
    for (const epoch of model.epochs.values()) requireValue(epochsByProject, epoch.meme, () => []).push(epoch);
    compareEntries(graph.launches, [...projects.keys()].map((id) => ({ id })), (x) => x.id, (l) => {
        const p = projects.get(l.id);
        for (const [field, value] of Object.entries(p.creation)) {
            const expected = typeof value === "bigint" ? Number(value)
                : typeof value === "string" && ["creator", "dev"].includes(field) ? address(value) : value;
            assert.equal(field === "creationBlock" ? Number(l[field]) : l[field], expected, `launch ${l.id} ${field}`);
        }
        same(p.issuanceFee, l.issuanceFee);
        if (p.stocks) assert.deepEqual(l.stocks, p.stocks.map(address), `launch ${l.id} stocks`);
        same(p.minted, l.initialSupply);
        same(p.burned, l.burned);
        same(p.minted - p.burned, l.totalSupply);
        same(p.memeVolume, l.memeVolume);

        const holders = [...p.holders.values()];
        const eligible = sum(holders.filter((h) => h.eligible).map((h) => h.balance));
        same(eligible, l.eligibleSupply);
        same(p.weightAsOf, l.weightAsOf);
        same(sum(holders.map((h) => model.integral(h, p.weightAsOf))), l.eligibleCumulative, `global TWAB ${l.id}`);
        same(sum(holders.map((h) => model.integral(h, asOf))),
            BigInt(l.eligibleCumulative) + eligible * (asOf - BigInt(l.weightAsOf)), `global TWAB at target ${l.id}`);
        compareEntries(l.holders, holders.map((h) => ({ ...h, account: address(h.who) })), (h) => h.account, (got, want, label) => {
            same(want.balance, got.balance, label);
            assert.equal(got.eligible, want.eligible, label);
            const time = want.changes.at(-1).t;
            same(time, got.weightAsOf, `${label} TWAB timestamp`);
            same(model.integral(want, time), got.cumulative, `${label} TWAB cumulative`);
            same(model.integral(want, asOf), BigInt(got.cumulative)
                + (got.eligible ? BigInt(got.balance) * (asOf - time) : 0n), `${label} TWAB at target`);
        }, "holder");
        compareEntries(l.pools, p.launch.pools, (pool) => pool.id, (pool) => {
            const wanted = model.pools.get(pool.id);
            assert.equal(pool.stock, address(wanted.stock));
            assert.equal(pool.currency0, address(wanted.key.currency0));
            assert.equal(pool.currency1, address(wanted.key.currency1));
            assert.equal(pool.hooks, address(wanted.key.hooks));
            for (const [field, value] of Object.entries({
                ...wanted.registration,
                tokenId: wanted.tokenId, sqrtPriceX96: wanted.sqrtPrice, tick: wanted.tick,
                positionLiquidity: wanted.positionLiquidity, activeLiquidity: wanted.activeLiquidity,
                stockVolume: wanted.stockVolume, memeVolume: wanted.memeVolume, swapCount: wanted.swapCount,
                buyCount: wanted.buys, sellCount: wanted.sells, compoundNonce: wanted.compoundNonce,
                buybackNonce: wanted.buybackNonce, lastBuyback: wanted.lastBuyback
            })) same(value, pool[field], `pool ${pool.id} ${field}`);
            const fees = [wanted.stock, wanted.meme].map((asset) => ({
                ...model.fees.get(key(pool.id, asset)), asset: address(asset)
            }));
            compareEntries(pool.ledgers, fees, (entry) => entry.asset, (entry, f, label) => {
                same(f.received, entry.received, label);
                assert.deepEqual(entry.allocated.map(BigInt), f.allocated, label);
                same(f.rounding, entry.rounding, label);
                same(f.lp, entry.lpAvailable, label);
                same(f.buyback, entry.buybackAvailable, label);
                same(f.compounded, entry.compounded, label);
                same(f.spent, entry.buybackSpent, label);
            }, "fee ledger");
        }, "pool");
        const epochs = epochsByProject.get(p.address) ?? [];
        compareEntries(l.rewardEpochs, epochs, (e) => key(address(e.asset), e.epoch), (e, want, label) => {
            same(want.budget, e.budget, label);
            same(want.paid, e.paid, label);
            assert.equal(want.rolled, e.rolled, label);
        }, "reward epoch");
        compareEntries(l.burns, burnsByProject.get(p.address) ?? [], logKey, (got, want, label) => {
            same(want.amount, got.amount, label);
            same(want.source, got.source, label);
            same(want.totalSupply, got.totalSupply, label);
            assert.equal(got.pool?.id ?? null, address(want.pool), label);
            assert.equal(got.holder, address(want.holder), label);
            matchMetadata(got, want, label);
        }, "burn");
    }, "launch");
    compareEntries(graph.assetLedgers, [...model.assets.values()].map((a) => ({ ...a, id: address(a.asset) })),
        (a) => a.id, (a, want, label) => {
            same(want.liability, a.liability, label);
            same(want.platform, a.platformAvailable, label);
            same(want.platformPaid, a.platformPaid, label);
        }, "asset ledger");
    compareEntries(graph.devLedgers, [...model.devs.values()].map((d) => ({ ...d, launch: { id: address(d.meme) } })),
        (d) => key(d.launch.id, address(d.asset)), (d, want, label) => {
            same(want.available, d.available, label);
            same(want.paid, d.paid, label);
            assert.equal(d.dev, address(model.projects.get(want.meme).creation.dev), label);
        }, "dev ledger");
    compareEntries(graph.swaps, model.swaps, logKey, (got, want, label) => {
        assert.equal(got.pool.id, want.pool, label);
        assert.equal(got.sender, address(want.sender), label);
        matchMetadata(got, want, label);
        assert.equal(got.isBuy, want.isBuy, label);
        assert.equal(got.usdValue, null, label);
        same(want.stock, got.stockAmount, label);
        same(want.meme, got.memeAmount, label);
        for (const field of ["amount0", "amount1", "fee", "tick", "activeLiquidity", "sqrtPriceX96"]) {
            same(want[field], got[field], `${label} ${field}`);
        }
    }, "swap");
    if (!legacySnapshot) {
        const points = graph.rewardCheckpoints.map((point) => ({
            ...point, account: point.holder.account, meme: point.holder.launch.id
        }));
        compareEntries(points, model.checkpoints, (p) => key(logKey(p), p.meme, p.account), (got, want, label) => {
            matchMetadata(got, want, label);
            for (const field of ["balance", "eligible", "cumulative"]) assert.equal(got[field], want[field], label);
        }, "reward checkpoint");
    }
    return { blockHash: finalBlock.blockHash, launches: graph.launches.length, swaps: graph.swaps.length,
        burns: model.burns.length, rewardEpochs: model.epochs.size, assets: graph.assetLedgers.length,
        ledgerEvents: model.ledgerEvents.length, rewardCheckpoints: legacySnapshot ? null : model.checkpoints.length };
}
