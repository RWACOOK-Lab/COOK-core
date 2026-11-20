import { readFileSync } from "node:fs";
import { Interface, toBeHex } from "ethers";
import { loadFixture, ZERO } from "../v1-fixture.mjs";

const read = (path) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
const factoryAbi = new Interface(read("abi/CookV1Factory.json"));
const vaultAbi = new Interface(read("abi/CookV1Vault.json"));
const tokenAbi = new Interface(read("abi/CookV1Token.json"));
const managerAbi = new Interface(read("subgraph/abis/PoolManager.json"));
const address = (n) => toBeHex(n, 20);
const hash = (n) => toBeHex(n, 32);
const log = (address, iface, event, args) => ({ address, ...iface.encodeEventLog(event, args) });

export function replayFixture(f) {
    const { result, graph, router, deployment, meta } = f;
    const { factory, poolManager } = deployment;
    const from = f.rows[0].from;
    const meme = address(25), stock = address(26), pool = hash(500);
    const launchLogs = [
        log(factory, factoryAbi, "LaunchCreated",
            [meme, from, from, "Replay", "REPLAY", 1000, 10000, 0, 0, 7000, hash(499), [stock]]),
        log(factory, factoryAbi, "PoolRegistered",
            [pool, meme, stock, meme, stock, 10000, 60, 0, 60, 100, 100, 100, 1000, 1000, 100, 0, 10000, 2])
    ];
    const swapLog = (memeAmount, stockAmount) => [
        log(poolManager, managerAbi, "Swap", [pool, router, memeAmount, stockAmount, 100, 100, 0, 10000])
    ];
    const head = result.blockNumber;
    const [sameBlockHash, discardedHead, replacementTxBlock, replacement, restoredHead] = [301, 302, 303, 304, 305].map(hash);
    const [launchTx, buyTx, sellTx, replacementLaunchTx, replacementBuyTx] = [401, 402, 403, 404, 405].map(hash);
    const snapshot = (blockHash, number, swapCount, balance, memeVolume) => ({
        _meta: meta(blockHash, number), launches: [...graph.launches, {
            id: meme, totalSupply: "1000", burned: "0", memeVolume: String(memeVolume),
            pools: [{ id: pool, swapCount: String(swapCount) }], holders: [{ account: from, balance: String(balance) }]
        }]
    });
    const receipt = (hash, blockHash, blockNumber, to, logs) => ({ hash, blockHash, blockNumber, to, from, status: 1,
        logs: logs.map((event) => ({ ...event, blockHash, blockNumber, transactionHash: hash })) });
    return {
        priorFinal: result.blockHash, priorFinalBlockNumber: head, forkBase: result.blockHash,
        sameBlockHash, discardedHead, replacement, restoredHead, restoredBase: true, restoredBlockNumber: head + 5,
        launchTx, buyTx, sellTx, replacementLaunchTx, replacementBuyTx,
        before: graph, creation: snapshot(sameBlockHash, head + 1, 1, 10, 10),
        discarded: snapshot(discardedHead, head + 2, 2, 6, 14), after: snapshot(replacement, head + 4, 1, 20, 20),
        restored: { _meta: meta(restoredHead, head + 5), launches: graph.launches },
        branchReceipts: [
            receipt(launchTx, sameBlockHash, head + 1, factory, launchLogs),
            receipt(buyTx, sameBlockHash, head + 1, router, swapLog(10, -2)),
            receipt(sellTx, discardedHead, head + 2, router, swapLog(-4, 1)),
            receipt(replacementLaunchTx, replacementTxBlock, head + 3, factory, launchLogs),
            receipt(replacementBuyTx, replacementTxBlock, head + 3, router, swapLog(20, -4))
        ],
        swapChecks: [
            { txHash: buyTx, blockHash: replacement, count: 0 },
            { txHash: sellTx, blockHash: replacement, count: 0 },
            { txHash: replacementBuyTx, blockHash: replacement, count: 1 },
            { txHash: replacementBuyTx, blockHash: restoredHead, count: 0 }
        ]
    };
}

export function evidenceFixture(runMode = "full") {
    const { factory, vault, poolManager, positionManager, policy, chainId } = {
        factory: address(1), vault: address(2), poolManager: address(3), positionManager: address(4),
        policy: address(5), chainId: 31337
    };
    const router = loadFixture().contracts.universalRouter.address;
    const creator = address(10), dev = address(11), signer = address(12), stock = address(20), meme = address(19);
    const id = hash(100);
    const salt = hash(101);
    const supply = 21_000_000n * 10n ** 18n;
    const deployment = { factory, vault, poolManager, positionManager, policy, chainId, blockNumber: 1 };
    const params = { wholeSupply: 21_000_000, dev, dividendBps: 4000, buybackBps: 2000, devBps: 1000 };
    const key = { currency0: meme, currency1: stock, hooks: ZERO };
    const pool = { id, meme, stock, key, tick: 0, lower: 0n, upper: 60n, tokenId: 1n, initialLiquidity: 100n, sqrtPrice: 100n };
    const launches = [{ meme, params, pools: [pool] }];
    const rows = [];
    function receipt(kind, to, status, logs) {
        const n = rows.length + 1;
        const row = { kind, to, status, from: creator, gas: "1", blockNumber: n, blockHash: hash(n),
            txHash: hash(n + 200), timestamp: 1000 + 10 * n, logs: logs.map((e, index) => ({ ...e, index })) };
        rows.push(row);
        return row;
    }
    receipt("FactoryDeploy", null, 1, [
        log(factory, factoryAbi, "IssuanceFeeRecipientChanged", [ZERO, creator]),
        log(factory, factoryAbi, "TradeFeeRecipientChanged", [ZERO, dev]),
        log(factory, factoryAbi, "ExecutionPolicyConfigured", [policy, signer, 1])
    ]);
    const create = receipt("LaunchM1", factory, 1, [
        log(meme, tokenAbi, "Transfer", [ZERO, vault, supply]),
        log(factory, factoryAbi, "LaunchCreated", [meme, creator, dev, "Fixture", "FIX", supply, 10000, 4000, 2000, 1000, salt, [stock]]),
        log(factory, factoryAbi, "CreationFeePaid", [meme, creator, creator, 9]),
        log(meme, tokenAbi, "Transfer", [vault, poolManager, supply]),
        log(factory, factoryAbi, "PoolRegistered",
            [id, meme, stock, meme, stock, 10000, 60, 0, 60, 100, 100, 100, supply, supply, 100, 0, 10000, 1])
    ]);
    const first = receipt("Transfer", meme, 1, [
        log(meme, tokenAbi, "Transfer", [poolManager, creator, 10]),
        log(meme, tokenAbi, "DividendEligibilityChanged", [meme, creator, true, 1030])
    ]);
    const second = receipt("Transfer", meme, 1, [
        log(meme, tokenAbi, "Transfer", [poolManager, creator, 2])
    ]);
    const harvest = receipt("Harvest", vault, 1, [
        log(poolManager, managerAbi, "ModifyLiquidity", [id, positionManager, 0, 60, 0, hash(1)]),
        log(vault, vaultAbi, "FeesHarvested", [id, 0, 0])
    ]);
    const reverts = [];
    function fail(kind, to) {
        const { txHash, status } = receipt(kind, to, 0, []);
        reverts.push({ kind, txHash, to, status });
    }
    for (const route of ["USDT-V3-V4", "MEME-V4-V3-USDT", "USDT-V4-V4", "MEME-V4-V4-USDT"]) {
        fail(route + "FinalMinOutRollback", router);
    }
    const routes = { scope: "routes", runMode: "routes", blockNumber: rows.at(-1).blockNumber, blockHash: rows.at(-1).blockHash,
        receipts: rows.length, expectedReverts: [...reverts] };
    if (runMode === "resume") receipt("RotateLocalTestSigner", policy, 1, []);
    for (const kind of ["Dividend31EpochsRejected", "CreatorCannotClaimDev", "RevokedQuoteRejected"]) fail(kind, vault);
    const result = { scope: "onchain", runMode, blockNumber: rows.at(-1).blockNumber, blockHash: rows.at(-1).blockHash,
        receipts: rows.length, expectedReverts: reverts };
    if (runMode === "resume") result.resumedFrom = routes.blockHash;
    const meta = (blockHash, number, timestamp) => ({ block: { hash: blockHash, number, timestamp }, hasIndexingErrors: false });
    const metadata = (row, index, leg) => {
        const suffix = Buffer.alloc(leg === undefined ? 4 : 8);
        suffix.writeUInt32LE(index);
        if (leg !== undefined) suffix.writeUInt32LE(leg, 4);
        return { id: row.blockHash + row.txHash.slice(2) + suffix.toString("hex"), blockHash: row.blockHash,
            txHash: row.txHash, logIndex: String(index), timestamp: String(row.timestamp),
            blockNumber: String(row.blockNumber), chainId: String(chainId) };
    };
    const ledger = (row, index, kind, changed) => ({
        ...metadata(row, index), kind, pool: null, launch: null, asset: null, account: null, reason: null, allocated: null,
        amount: null, amount0: null, amount1: null, remainder: null, epoch: null, targetEpoch: null,
        tokenId: null, liquidity: null, nonce: null, ...changed
    });
    const fees = (asset) => ({ asset, received: "0", allocated: Array(6).fill("0"), rounding: "0", lpAvailable: "0",
        buybackAvailable: "0", compounded: "0", buybackSpent: "0" });
    const holder = (account, balance, eligible, cumulative, weightAsOf) => ({
        account, balance: String(balance), eligible, cumulative: String(cumulative), weightAsOf: String(weightAsOf)
    });
    const checkpoint = (row, index, leg, account, balance, eligible, cumulative) => ({
        ...metadata(row, index, leg), holder: { account, launch: { id: meme } }, balance: String(balance), eligible,
        cumulative: String(cumulative)
    });
    const graph = {
        _meta: meta(result.blockHash, result.blockNumber, rows.at(-1).timestamp),
        protocol: { issuanceRecipient: creator, tradeRecipient: dev, quoteSigner: signer, policyVersion: "1",
            issuanceFeesAccrued: "9", issuanceFeesPaid: "0" },
        launches: [{
            id: meme, creator, dev, name: "Fixture", symbol: "FIX", lpFee: 10000, dividendBps: 4000, buybackBps: 2000,
            devBps: 1000, chainId: String(chainId), creationBlock: String(create.blockNumber), creationBlockHash: create.blockHash,
            creationTx: create.txHash, stocks: [stock], issuanceFee: "9", initialSupply: String(supply), burned: "0",
            totalSupply: String(supply), memeVolume: "0", eligibleSupply: "12", weightAsOf: "1040", eligibleCumulative: "100",
            holders: [holder(vault, 0, false, 0, 1020), holder(poolManager, supply - 12n, false, 0, 1040),
                holder(creator, 12, true, 100, 1040)],
            pools: [{ ...pool, ...key, lpFee: 10000, tickSpacing: 60, tickLower: 0, tickUpper: 60, initialSqrtPriceX96: 100,
                targetSqrtStockPerMemeX96: 100, alignedSqrtStockPerMemeX96: 100, weightBps: 10000, inventory: String(supply),
                deposited: String(supply), dust: "0", initialPositionLiquidity: "100", sqrtPriceX96: "100",
                positionLiquidity: "100", activeLiquidity: "100", stockVolume: "0", memeVolume: "0", swapCount: "0",
                buyCount: "0", sellCount: "0", compoundNonce: "0", buybackNonce: "0", lastBuyback: "0",
                ledgers: [fees(meme), fees(stock)] }], rewardEpochs: [], burns: []
        }],
        assetLedgers: [{ id: meme, liability: "0", platformAvailable: "0", platformPaid: "0" }], devLedgers: [], swaps: [],
        ledgerEvents: [
            ledger(rows[0], 0, "IssuanceFeeRecipientChanged", { account: creator }),
            ledger(rows[0], 1, "TradeFeeRecipientChanged", { account: dev }),
            ledger(create, 2, "CreationFeePaid", { launch: { id: meme }, account: creator, amount: "9" }),
            ledger(harvest, 0, "ModifyLiquidity", { pool: { id }, launch: { id: meme }, account: positionManager, liquidity: "0" }),
            ledger(harvest, 1, "FeesHarvested", { pool: { id }, launch: { id: meme }, amount0: "0", amount1: "0" })
        ],
        rewardCheckpoints: [
            checkpoint(create, 3, 0, vault, 0, false, 0),
            checkpoint(create, 3, 1, poolManager, supply, false, 0),
            checkpoint(first, 0, 0, poolManager, supply - 10n, false, 0),
            checkpoint(first, 0, 1, creator, 10, false, 0),
            checkpoint(first, 1, 0, creator, 10, true, 0),
            checkpoint(second, 0, 0, poolManager, supply - 12n, false, 0),
            checkpoint(second, 0, 1, creator, 12, true, 100)
        ]
    };
    return { deployment, router, launches, rows, result, routes, graph, meta, hash };
}
