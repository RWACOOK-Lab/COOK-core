import assert from "node:assert/strict";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
    Contract, Interface, NonceManager, Wallet,
    id, keccak256, parseEther, toQuantity
} from "ethers";
import { ERC20, abi, integerSqrt, loadFixture, localProvider, preflight, slotAbi, waitLocalReceipt } from "../tools/v1-fixture.mjs";
import {
    authorizeRouter, forkV3ThenV4, forkV4ThenV3, oneHop, requireEmptyForkIntermediate, routerClients,
    twoV4Hops, v3PoolStateAbi, v3SwapInterface, verifyUpstreamQuotes
} from "../tools/v1-router.mjs";
import { requireRoutesTip, runMaintenance } from "../tools/v1-maintenance.mjs";
import { deployData, deploymentSettings, factoryArgs, policyArgs, verifyDeployment } from "../tools/v1-deployment.mjs";
import { calculateLedgers, summarizeReceipts } from "../tools/v1-reconcile.mjs";

const DECIMALS = 10n ** 18n;
const ERC20_IF = new Interface(ERC20);
const POOL_ABI = read("subgraph/abis/PoolManager.json");
const factoryAbi = read("abi/CookV1Factory.json");
const vaultAbi = read("abi/CookV1Vault.json");
const policyAbi = read("abi/CookV1Policy.json");
const tokenAbi = read("abi/CookV1Token.json");
const poolInterface = new Interface(POOL_ABI);
const factoryInterface = new Interface(factoryAbi);
const vaultInterface = new Interface(vaultAbi);
const assetFor = (provider, asset) => new Contract(asset, ERC20, provider);
const logRecords = [];
const expectedReverts = [];
const [dir, mode, ...extra] = process.argv.slice(2);
assert.match(dir ?? "", /^temp\/cook-v1-run-[A-Za-z0-9]+$/);
assert.ok(extra.length === 0 && ["full", "routes", "resume", "p09"].includes(mode), "use make fork-test");
if (mode !== "resume") assert.equal(readdirSync(dir).length, 0, "use an empty run directory");
else assert.ok(!existsSync(`${dir}/verification.json`) && load("routes-result").runMode === "routes",
    "resume requires an unfinished current-round routes checkpoint");
const fixture = loadFixture();
const provider = localProvider();
const { assets, fork, contracts, candidate } = fixture;
const poolManager = contracts.poolManager.address;
const positionManager = contracts.positionManager.address;
const state = new Contract(contracts.stateView.address, slotAbi, provider);
const clients = routerClients(provider, fixture);
let stage = "preflight";

function read(path) {
    return JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
}
function json(value, indent) {
    return JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item, indent);
}
function save(name, value) {
    writeFileSync(`${dir}/${name}.json`, json(value, 2) + "\n");
}
function append(name, value) {
    appendFileSync(`${dir}/${name}.jsonl`, json(value) + "\n");
}
function load(name, integerFields = false) {
    return JSON.parse(readFileSync(`${dir}/${name}.json`, "utf8"), (_, value) =>
        integerFields && typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value);
}
function named(topics, logs, target, name) {
    return logs.filter((log) => log.address.toLowerCase() === target.toLowerCase())
        .map((log) => topics.parseLog(log)).filter((event) => event?.name === name);
}
async function record(kind, receipt) {
    const block = await receipt.getBlock();
    const logs = receipt.logs.map(({ address, topics, data, index }) => ({ address, topics, data, index }));
    const row = {
        kind, txHash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash, timestamp: block.timestamp,
        gas: receipt.gasUsed, gasPrice: receipt.gasPrice, from: receipt.from, to: receipt.to,
        status: receipt.status, logs
    };
    logRecords.push(row);
    append("receipts", row);
    return receipt;
}
async function submit(kind, send) {
    stage = kind;
    const tx = await send();
    const receipt = await record(kind, await waitLocalReceipt(provider, tx.hash));
    if (receipt.status !== 1) throw Object.assign(new Error(kind), { code: "REVERTED", receipt });
    return receipt;
}
async function reverted(kind, send) {
    try { await submit(kind, send); } catch (error) {
        if (error.receipt?.status === 0) {
            const { hash: txHash, to, status } = error.receipt;
            expectedReverts.push({ kind, txHash, to, status });
            return error.receipt;
        }
        throw error;
    }
    assert.fail(`${kind} unexpectedly succeeded`);
}
async function currentBlock() {
    const block = await provider.getBlock("latest");
    assert.ok(block?.hash);
    return block;
}
async function warp(time) {
    await provider.send("evm_setNextBlockTimestamp", [Number(time)]);
    await provider.send("evm_mine", []);
    assert.equal(BigInt((await currentBlock()).timestamp), time);
}
const minimum = (quoted) => {
    assert.ok(quoted > 0n, "positive native quote");
    return quoted * BigInt(candidate.priceProtectionBps) / 10_000n || 1n;
};

function wallets() {
    const users = [1, 2, 3].map((i) => {
        const name = `COOK_TEST_USER${i}_PRIVATE_KEY`;
        const key = process.env[name];
        assert.ok(key && /^(0x)?[0-9a-fA-F]{64}$/.test(key), `${name} missing or invalid`);
        return new NonceManager(new Wallet(key, provider));
    });
    assert.equal(new Set(users.map((wallet) => wallet.signer.address)).size, 3);
    return users;
}

async function fundUsers(users) {
    stage = "ForkStockFunding";
    for (const wallet of users) {
        await provider.send("anvil_setBalance", [await wallet.getAddress(), toQuantity(parseEther("100"))]);
    }
    for (const [name, address] of Object.entries(assets)) {
        const token = assetFor(provider, address);
        const amount = name === "usdt" ? parseEther("2") : parseEther("0.01");
        let holder = fork.fundingHolder;
        if (name === "usdt" && await token.balanceOf(holder) < amount * 3n) holder = fork.usdtFundingFallback;
        assert.ok(await token.balanceOf(holder) >= amount * 3n, `${name} source balance`);
        if (await provider.getBalance(holder) < parseEther("0.001")) {
            await provider.send("anvil_setBalance", [holder, toQuantity(parseEther("0.01"))]);
        }
        await provider.send("anvil_impersonateAccount", [holder]);
        try {
            for (const user of users) {
                const to = await user.getAddress();
                const before = await token.balanceOf(to);
                const hash = await provider.send("eth_sendTransaction", [{
                    from: holder, to: address,
                    data: ERC20_IF.encodeFunctionData("transfer", [to, amount]), gas: toQuantity(180_000)
                }]);
                const receipt = await record("ForkStockFunding", await waitLocalReceipt(provider, hash));
                assert.equal(receipt.status, 1);
                assert.equal(await token.balanceOf(to) - before, amount, `${name} actual funded`);
                append("funding", { asset: address, holder, recipient: to, amount, before, txHash: hash });
            }
        } finally {
            await provider.send("anvil_stopImpersonatingAccount", [holder]);
        }
    }
}

async function deploy(name, wallet, args, artifactFile = `${name}.sol`) {
    const data = await deployData(name, args, artifactFile);
    const receipt = await submit(name + "Deploy", () => wallet.sendTransaction({ data, gasLimit: 18_000_000 }));
    assert.ok(receipt.contractAddress);
    const code = await provider.getCode(receipt.contractAddress);
    assert.notEqual(code, "0x");
    assert.ok((code.length - 2) / 2 <= 24576);
    return { address: receipt.contractAddress, codehash: keccak256(code), receipt };
}

function maintenanceArgs(users, factory, vault, policy, signer, pools) {
    return { provider, fixture, users, factory, vault, policy, signer, pools, state, clients,
        currentBlock, submit, reverted, deploy, append, save, named, vaultInterface, warp };
}

async function continueMaintenance() {
    const result = load("result");
    assert.equal(result.scope, "routes", "maintenance already finished; use FORK_MODE=retry for index recovery");
    assert.deepEqual(load("routes-result"), result, "unchanged routes checkpoint");
    const deployment = load("deployment");
    const routeRows = readFileSync(`${dir}/receipts.jsonl`, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const started = `${dir}/maintenance-start.json`;
    stage = "ResumeRoutesCheckpoint";
    await requireRoutesTip(provider, { blockNumber: result.blockNumber, blockHash: result.blockHash },
        routeRows.at(-1), existsSync(started));
    summarizeReceipts(routeRows, result, { vault: deployment.vault, router: contracts.universalRouter.address });
    const users = wallets();
    for (const [i, user] of users.entries()) assert.equal(await user.getAddress(), deployment.users[i]);
    const factory = new Contract(deployment.factory, factoryAbi, provider);
    const vault = new Contract(deployment.vault, vaultAbi, provider);
    const policy = new Contract(deployment.policy, policyAbi, provider);
    for (const [name, address] of [["factory", deployment.factory], ["vault", deployment.vault], ["policy", deployment.policy]]) {
        assert.equal(keccak256(await provider.getCode(address)), deployment[`${name}Codehash`]);
    }
    const signer = Wallet.createRandom();
    writeFileSync(started, json({ blockNumber: result.blockNumber, blockHash: result.blockHash }) + "\n", { flag: "wx" });
    await submit("RotateLocalTestSigner", () => policy.connect(users[1]).setQuoteSigner(signer.address));
    const pools = load("launches", true).flatMap((launch) => launch.pools);
    const maintenance = await runMaintenance(maintenanceArgs(users, factory, vault, policy, signer, pools));
    const block = await currentBlock();
    const final = { scope: "onchain", runMode: "resume", blockNumber: block.number, blockHash: block.hash,
        resumedFrom: result.blockHash, receipts: routeRows.length + logRecords.length,
        expectedReverts: [...result.expectedReverts, ...expectedReverts], maintenance };
    summarizeReceipts([...routeRows, ...logRecords], final, { vault: deployment.vault, router: contracts.universalRouter.address });
    save("result", final);
    console.log("On-chain flows verified", block.number, block.hash);
}

function keyObject(key) {
    return { currency0: key.currency0, currency1: key.currency1, fee: key.fee, tickSpacing: key.tickSpacing, hooks: key.hooks };
}

async function launch(factory, vault, creator, dev, symbol, supply, pools, fee, matchesOrder) {
    const creatorAddress = await creator.getAddress();
    const inputs = pools.map(([name, weightBps]) => ({
        stock: assets[name], weightBps,
        targetSqrtStockPerMemeX96: integerSqrt((candidate.launchFdvUsdt * fixture.upstreamPools[name].candidateStockPerUsdtRaw
            << 192n) / (BigInt(supply) * DECIMALS))
    }));
    const params = {
        name: `Cook Fork ${symbol}`, symbol, wholeSupply: supply,
        salt: id(`Cook.fun fork ${dir} ${symbol}`), dev, lpFee: fee,
        dividendBps: 4000, buybackBps: 2000, devBps: 1000, pools: inputs
    };
    let predicted;
    let found = false;
    for (let i = 0; i < 256; ++i) {
        params.salt = id(`Cook.fun ${symbol} ${dir} ${i}`);
        predicted = await factory.predictTokenAddress(creatorAddress, params);
        if (matchesOrder(predicted)) { found = true; break; }
    }
    assert.ok(found, "choose both address orders with CREATE2 salt");
    const [meme, nativeIssuanceFee, previews] = await factory.previewLaunch(creatorAddress, params);
    assert.equal(meme, predicted);
    assert.equal(nativeIssuanceFee, candidate.nativeIssuanceFee);
    const receipt = await submit(`Launch${symbol}`, () => factory.connect(creator).createLaunch(params,
        { value: nativeIssuanceFee, gasLimit: 9_000_000 }));
    const factoryAddress = await factory.getAddress();
    const created = named(factoryInterface, receipt.logs, factoryAddress, "PoolRegistered");
    const launchEvents = named(factoryInterface, receipt.logs, factoryAddress, "LaunchCreated");
    assert.equal(launchEvents.length, 1);
    assert.equal(launchEvents[0].args.meme, meme);
    const stocks = inputs.map(({ stock }) => stock);
    assert.deepEqual([...launchEvents[0].args.stocks], stocks);
    assert.deepEqual(created.map(({ args }) => args.stock), stocks);
    assert.equal(created.length, inputs.length);
    const token = new Contract(meme, tokenAbi, provider);
    const ids = await factory.getLaunchPools(meme);
    const result = [];
    for (let i = 0; i < ids.length; ++i) {
        const p = previews[i];
        const [name] = pools[i];
        assert.equal(ids[i], p.poolId);
        assert.equal(created[i].args.meme, meme);
        assert.equal(created[i].args.poolId, p.poolId);
        assert.equal(created[i].args.inventory, p.inventory);
        assert.equal(created[i].args.sqrtPriceX96, p.sqrtPriceX96);
        assert.equal(created[i].args.deposited, p.expectedDeposited);
        assert.equal(created[i].args.dust, p.dust);
        const position = await vault.getPool(p.poolId);
        assert.equal(position.tokenId, created[i].args.tokenId);
        const [sqrtPrice, tick] = await state.getSlot0(p.poolId, { blockTag: receipt.blockNumber });
        assert.equal(sqrtPrice, p.sqrtPriceX96);
        const key = keyObject(p.key);
        assert.equal(await state.getLiquidity(p.poolId, { blockTag: receipt.blockNumber }),
            key.currency0 === meme ? p.liquidity : 0n);
        result.push({ symbol, name, meme, stock: inputs[i].stock, tokenId: position.tokenId,
            id: p.poolId, key, tick, lower: p.tickLower, upper: p.tickUpper, inventory: p.inventory,
            deposited: p.expectedDeposited, dust: p.dust, initialLiquidity: p.liquidity, sqrtPrice,
            createdAt: position.createdAt });
    }
    assert.equal(await token.totalSupply(), result.reduce((total, p) => total + p.deposited, 0n));
    assert.equal(await token.balanceOf(await vault.getAddress()), 0n);
    return { symbol, meme, creator: creatorAddress, dev, txHash: receipt.hash, params, pools: result };
}

async function walletBalances(wallet, currencies) {
    const account = typeof wallet === "string" ? wallet : await wallet.getAddress();
    return Promise.all(currencies.map((currency) => assetFor(provider, currency).balanceOf(account)));
}

async function nativeTrade(context, wallet, kind, input, output, amount, quoted, encode, pools, via, v3Address) {
    const latest = await currentBlock();
    const deadline = BigInt(latest.timestamp + 900);
    const minOut = minimum(quoted);
    await authorizeRouter(context, wallet, input, amount, deadline);
    const account = await wallet.getAddress();
    const currencies = [input, output, ...via];
    const before = await walletBalances(account, currencies);
    const routerBefore = await walletBalances(contracts.universalRouter.address, currencies);
    const v3Pool = v3Address && new Contract(v3Address, v3PoolStateAbi, provider);
    const snapshot = async () => {
        const values = await Promise.all(pools.map((p) => state.getSlot0(p.id)));
        const v4 = values.map((raw) => [...raw]);
        return v3Pool ? { v4, v3: [...(await v3Pool.slot0()), await v3Pool.liquidity()] } : { v4 };
    };
    const beforePools = await snapshot();
    const success = async (min, label, operation) => {
        const [commands, inputs] = await encode(min);
        return operation(label, () => clients.router.connect(wallet).execute(commands, inputs, deadline,
            { gasLimit: 1_800_000 }));
    };
    if (via.length !== 0) {
        const failed = await success(quoted + 1n, kind + "FinalMinOutRollback", reverted);
        assert.deepEqual(await walletBalances(account, currencies), before);
        assert.deepEqual(await walletBalances(contracts.universalRouter.address, currencies), routerBefore);
        assert.deepEqual(await snapshot(), beforePools);
        assert.equal(failed.logs.length, 0);
    }
    const receipt = await success(minOut, kind, submit);
    const after = await walletBalances(account, currencies);
    assert.equal(before[0] - after[0], amount, "full actual input spent");
    const out = after[1] - before[1];
    assert.equal(out, quoted, "actual wallet output equals live quote");
    assert.ok(out >= minOut && out > 0n);
    assert.deepEqual(after.slice(2), before.slice(2), "no intermediate asset in wallet");
    assert.deepEqual(await walletBalances(contracts.universalRouter.address, currencies), routerBefore, "router no retained balance");
    const swaps = named(poolInterface, receipt.logs, poolManager, "Swap");
    for (const p of pools) assert.ok(swaps.some((swap) => swap.args.id === p.id), "V4 swap receipt exists");
    const upstream = v3Address ? named(v3SwapInterface, receipt.logs, v3Address, "Swap") : [];
    if (v3Address) assert.equal(upstream.length, 1, "official V3 swap receipt exists");
    const row = { kind, txHash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
        gas: receipt.gasUsed, account, input, output, amountIn: amount, minOut, quote: quoted, amountOut: out,
        v3Swap: upstream.length ? { pool: v3Address, ...upstream[0].args.toObject() } : undefined,
        swaps: swaps.map(({ args }) => ({ poolId: args.id, sender: args.sender, amount0: args.amount0,
            amount1: args.amount1, sqrtPrice: args.sqrtPriceX96, tick: args.tick, activeLiquidity: args.liquidity, fee: args.fee })) };
    append("trades", row);
    return row;
}

async function ordinaryTrades(context, wallets, pools) {
    const results = [];
    const allHashes = new Set();
    for (const [poolIndex, p] of pools.entries()) {
        const directions = { buy: [], sell: [] };
        for (let i = 0; i < 12; ++i) {
            const wallet = wallets[i % wallets.length];
            const inputStock = BigInt(60 + 7 * i + 3 * poolIndex) * 10n ** 12n;
            const buyQuote = await clients.quoteV4(p.key, p.stock, p.meme, inputStock);
            const buy = await nativeTrade(context, wallet, "OrdinaryBuy", p.stock, p.meme, inputStock, buyQuote,
                (min) => oneHop(p.key, p.stock, p.meme, inputStock, min), [p], []);
            const inputMeme = buy.amountOut * BigInt(13 + i) / 100n;
            assert.ok(inputMeme > 0n);
            const sellQuote = await clients.quoteV4(p.key, p.meme, p.stock, inputMeme);
            const sell = await nativeTrade(context, wallet, "OrdinarySell", p.meme, p.stock, inputMeme, sellQuote,
                (min) => oneHop(p.key, p.meme, p.stock, inputMeme, min), [p], []);
            for (const [name, record] of [["buy", buy], ["sell", sell]]) {
                assert.equal(record.swaps.length, 1);
                assert.ok(!allHashes.has(record.txHash));
                allHashes.add(record.txHash);
                directions[name].push(record);
            }
        }
        for (const trades of Object.values(directions)) {
            assert.equal(new Set(trades.map((trade) => trade.amountIn)).size, 12);
            assert.equal(new Set(trades.map((trade) => trade.txHash)).size, 12);
        }
        results.push({ poolId: p.id, symbol: p.symbol, stock: p.stock, buyCount: 12, sellCount: 12,
            stockVolume: directions.buy.reduce((sum, t) => sum + t.amountIn, 0n)
                + directions.sell.reduce((sum, t) => sum + t.amountOut, 0n),
            memeVolume: directions.buy.reduce((sum, t) => sum + t.amountOut, 0n)
                + directions.sell.reduce((sum, t) => sum + t.amountIn, 0n),
            gas: [...directions.buy, ...directions.sell].map((t) => t.gas) });
        console.log(`${p.symbol}/${p.name}: 12 buys + 12 sells confirmed`);
    }
    assert.equal(allHashes.size, 72);
    save("ordinary-summary", results);
}

async function multihop(context, users, pools, refs) {
    const { usdt } = assets;
    const a = pools[0];
    const b = pools[2];
    const input = parseEther("0.01");
    const v3Fee = refs.spcxb.v3Fee;
    const routerBalance = (stock) => assetFor(provider, stock).balanceOf(contracts.universalRouter.address);
    await requireEmptyForkIntermediate(routerBalance, a.stock);
    const spotStock = await clients.quoteV3(usdt, a.stock, v3Fee, input);
    const aQuote = await clients.quoteV4(a.key, a.stock, a.meme, spotStock);
    const first = await nativeTrade(context, users[0], "USDT-V3-V4", usdt, a.meme, input, aQuote,
        (min) => forkV3ThenV4(usdt, a.stock, a.meme, v3Fee, a.key, input, min, routerBalance),
        [a], [a.stock], refs.spcxb.v3Address);
    const aSell = first.amountOut / 2n;
    await requireEmptyForkIntermediate(routerBalance, a.stock);
    const outStock = await clients.quoteV4(a.key, a.meme, a.stock, aSell);
    const usdtOut = await clients.quoteV3(a.stock, usdt, v3Fee, outStock);
    await nativeTrade(context, users[0], "MEME-V4-V3-USDT", a.meme, usdt, aSell, usdtOut,
        (min) => forkV4ThenV3(a.meme, a.stock, usdt, v3Fee, a.key, aSell, min, routerBalance),
        [a], [a.stock], refs.spcxb.v3Address);

    const reference = { id: refs.tslab.v4Id, key: refs.tslab.key };
    const spotB = await clients.quoteV4(reference.key, usdt, b.stock, input);
    const bQuote = await clients.quoteV4(b.key, b.stock, b.meme, spotB);
    const third = await nativeTrade(context, users[1], "USDT-V4-V4", usdt, b.meme, input, bQuote,
        (min) => twoV4Hops(usdt, b.stock, b.meme, reference.key, b.key, input, min), [reference, b], [b.stock]);
    const bSell = third.amountOut / 3n;
    const outB = await clients.quoteV4(b.key, b.meme, b.stock, bSell);
    const usdtB = await clients.quoteV4(reference.key, b.stock, usdt, outB);
    await nativeTrade(context, users[1], "MEME-V4-V4-USDT", b.meme, usdt, bSell, usdtB,
        (min) => twoV4Hops(b.meme, b.stock, usdt, b.key, reference.key, bSell, min), [reference, b], [b.stock]);
}

async function calibrateHarvest(users, factory, vault, policy, deployment) {
    assert.equal(await vault.maxHarvestBatch(), 8n, "P09 requires the eight-pool candidate");
    const context = { provider, clients, submit };
    const launches = [];
    for (let i = 0; i < 9; ++i) {
        const name = i % 2 === 0 ? "spcxb" : "tslab";
        const project = await launch(factory, vault, users[0], deployment.users[2], `P09-${i + 1}`,
            21_000_000, [[name, 10000]], 10000, (meme) => (BigInt(meme) < BigInt(assets[name])) === (i % 2 === 0));
        launches.push(project);
        const [p] = project.pools;
        const buyIn = BigInt(100 + i) * 10n ** 12n;
        const buy = await nativeTrade(context, users[0], "P09Buy", p.stock, p.meme, buyIn,
            await clients.quoteV4(p.key, p.stock, p.meme, buyIn),
            (min) => oneHop(p.key, p.stock, p.meme, buyIn, min), [p], []);
        const sellIn = buy.amountOut / 3n;
        await nativeTrade(context, users[0], "P09Sell", p.meme, p.stock, sellIn,
            await clients.quoteV4(p.key, p.meme, p.stock, sellIn),
            (min) => oneHop(p.key, p.meme, p.stock, sellIn, min), [p], []);
    }
    save("launches", launches);
    const pools = launches.flatMap((l) => l.pools);
    const ids = pools.map((p) => p.id);
    assert.equal(new Set(ids).size, 9, "nine distinct registered pools");
    const currencies = [...new Set(pools.flatMap((p) => [p.stock, p.meme]))];
    const posm = new Contract(positionManager, [
        "function getPositionLiquidity(uint256) view returns (uint128)", "function ownerOf(uint256) view returns (address)"
    ], provider);
    const snapshot = async (block) => {
        const tag = { blockTag: block.number };
        const [poolState, assetState] = await Promise.all([
            Promise.all(pools.map(async ({ id, meme, stock, key, tokenId }) => {
                const [slot, liquidity, owner, supply, ledgers] = await Promise.all([
                    state.getSlot0(id, tag), posm.getPositionLiquidity(tokenId, tag), posm.ownerOf(tokenId, tag),
                    new Contract(meme, tokenAbi, provider).totalSupply(tag),
                    Promise.all([key.currency0, key.currency1].map(async (asset) => {
                        const l = await vault.feeLedger(id, asset, tag);
                        return { asset, received: l.received, allocated: [...l.allocated], rounding: l.rounding,
                            lpAvailable: l.lpAvailable, buybackAvailable: l.buybackAvailable };
                    }))
                ]);
                assert.equal(owner, deployment.vault);
                return { id, meme, stock, tokenId, slot: [...slot], liquidity, owner, supply, ledgers };
            })),
            Promise.all(currencies.map(async (asset) => {
                const [balance, liability, unassigned] = await policy.assetBacking(deployment.vault, asset, tag);
                return { asset, balance, liability, unassigned };
            }))
        ]);
        assert.equal((await provider.getBlock(block.number)).hash, block.hash, "P09 snapshot block");
        return { pools: poolState, assets: assetState };
    };
    const prepared = await currentBlock();
    const before = await snapshot(prepared);
    const harvest = vault.connect(users[2]).harvest;
    const eight = await submit("P09HarvestEight", () => harvest(ids.slice(0, 8), { gasLimit: 12_000_000 }));
    assert.ok(eight.blockNumber > prepared.number);
    const harvested = named(vaultInterface, eight.logs, deployment.vault, "FeesHarvested");
    assert.deepEqual(harvested.map(({ args }) => args.poolId), ids.slice(0, 8));
    const after = await snapshot(await eight.getBlock());
    // The receipt model matches each original NFT's ModifyLiquidity and native transfers before counting fees.
    const model = calculateLedgers(logRecords, launches, deployment);
    const netByAsset = new Map();
    const received = harvested.map(({ args }, i) => {
        const assets = after.pools[i].ledgers.map((l, j) => {
            const previous = before.pools[i].ledgers[j];
            const received = [args.amount0, args.amount1][j];
            assert.ok(received > 0n && l.received - previous.received === received, "positive per-currency harvest");
            const burned = l.allocated[5] - previous.allocated[5];
            const net = received - burned;
            netByAsset.set(l.asset, (netByAsset.get(l.asset) ?? 0n) + net);
            return { asset: l.asset, received, burned, netLiabilityIncrease: net };
        });
        return { poolId: args.poolId, tokenId: pools[i].tokenId, assets };
    });
    assert.deepEqual(before.pools[8], after.pools[8], "excluded ninth pool");
    for (const [i, next] of after.assets.entries()) {
        const prior = before.assets[i];
        const delta = netByAsset.get(next.asset) ?? 0n;
        assert.equal(model.assets.get(next.asset)?.liability ?? 0n, next.liability, "P09 liability from native logs");
        assert.deepEqual([next.balance - prior.balance, next.liability - prior.liability, next.unassigned - prior.unassigned],
            [delta, delta, 0n], "eight-pool backing by currency");
    }
    await assert.rejects(harvest.staticCall(ids), (error) => error.revert?.name === "InvalidBatch");
    const nine = await reverted("P09HarvestNineRejected", () => harvest(ids, { gasLimit: 12_000_000 }));
    assert.equal(nine.logs.length, 0);
    const afterRejected = await snapshot(await nine.getBlock());
    assert.deepEqual(afterRejected, after, "nine-pool call leaves all pool and asset state unchanged");
    // A separate successful harvest proves the excluded ninth pool had collectable fees.
    const ninth = await submit("P09HarvestNinthAlone", () => harvest(ids.slice(8), { gasLimit: 3_000_000 }));
    const [fees] = named(vaultInterface, ninth.logs, deployment.vault, "FeesHarvested");
    assert.equal(fees.args.poolId, ids[8]);
    assert.ok(fees.args.amount0 > 0n && fees.args.amount1 > 0n);
    save("p09", { chainId: fork.chainId, sourceChainId: fork.upstreamChainId, sourceBlockHash: fork.blockHash,
        poolIds: ids, maxHarvestBatch: 8, prepared: { blockNumber: prepared.number, blockHash: prepared.hash },
        eight: eight.toJSON(), received, nine: nine.toJSON(), rejection: "InvalidBatch",
        ninthAlone: ninth.toJSON(), before, after, afterRejected });
    console.log("P09 batch of eight receipt", eight.hash, String(eight.gasUsed));
}

async function main() {
    console.log("Cook V1 fork evidence", dir);
    const baseline = await preflight(provider, fixture);
    baseline.quotes = await verifyUpstreamQuotes(provider, fixture, baseline, clients);
    if (mode === "resume") return continueMaintenance();
    assert.equal((await currentBlock()).number, fork.blockNumber, "use a fresh Anvil fork for every run");
    const upstreamCodes = baseline.pools;
    save("fixture", { ...baseline, candidate, contracts });
    const users = wallets();
    await fundUsers(users);
    const userAddresses = await Promise.all(users.map((user) => user.getAddress()));
    const signer = Wallet.createRandom();
    const settings = deploymentSettings({
        chainId: fork.upstreamChainId, deployer: userAddresses[0], poolManager, positionManager,
        template: candidate.launchTemplate, nativeIssuanceFee: candidate.nativeIssuanceFee,
        issuanceRecipient: userAddresses[0], tradeRecipient: userAddresses[1], quoteManager: userAddresses[1],
        quoteSigner: signer.address, maxHarvestBatch: candidate.maxHarvestBatch
    }, fixture);
    const deployedPolicy = await deploy("CookV1Policy", users[0], policyArgs(settings));
    const deployedFactory = await deploy("CookV1Factory", users[0], factoryArgs(settings, deployedPolicy.address));
    const factory = new Contract(deployedFactory.address, factoryAbi, provider);
    const vault = new Contract(await factory.vault(), vaultAbi, provider);
    const policy = new Contract(deployedPolicy.address, policyAbi, provider);
    const deployment = { factory: deployedFactory.address, vault: await vault.getAddress(), policy: deployedPolicy.address,
        poolManager, positionManager, blockNumber: deployedFactory.receipt.blockNumber, blockHash: deployedFactory.receipt.blockHash,
        txHash: deployedFactory.receipt.hash, chainId: fork.chainId, graphNetwork: fork.graphNetwork,
        factoryCodehash: deployedFactory.codehash, policyCodehash: deployedPolicy.codehash,
        vaultCodehash: keccak256(await provider.getCode(await vault.getAddress())), users: userAddresses,
        settings };
    await verifyDeployment(settings, deployment, factory, vault, policy);
    save("deployment", deployment);
    if (mode === "p09") return calibrateHarvest(users, factory, vault, policy, deployment);
    const m1 = await launch(factory, vault, users[0], userAddresses[2], "M1", 21_000_000, [["spcxb", 10000]], 10000,
        (address) => BigInt(address) < BigInt(assets.spcxb));
    const m2 = await launch(factory, vault, users[0], userAddresses[2], "M2", 1_000_000_000,
        [["spcxb", 7000], ["tslab", 3000]], 20000,
        (address) => BigInt(address) > BigInt(assets.tslab) && BigInt(address) < BigInt(assets.spcxb));
    save("launches", [m1, m2]);
    const pools = [...m1.pools, ...m2.pools];
    const context = { provider, clients, submit };
    await ordinaryTrades(context, users, pools);
    await multihop(context, users, pools, upstreamCodes);
    const onlyRoutes = mode === "routes";
    const maintenance = onlyRoutes ? undefined :
        await runMaintenance(maintenanceArgs(users, factory, vault, policy, signer, pools));
    const block = await currentBlock();
    const result = { scope: onlyRoutes ? "routes" : "onchain", runMode: mode, blockNumber: block.number,
        blockHash: block.hash, receipts: logRecords.length, expectedReverts, maintenance };
    summarizeReceipts(logRecords, result, { vault: deployment.vault, router: contracts.universalRouter.address });
    if (onlyRoutes) save("routes-result", result);
    save("result", result);
    console.log(onlyRoutes ? "Routes verified" : "On-chain flows verified", block.number, block.hash);
}
try {
    await main();
} catch (error) {
    const summary = { stage, code: error.code ?? error.name, txHash: error.receipt?.hash ?? error.txHash };
    if (error.code === "ERR_ASSERTION") summary.message = error.message;
    if (error.name === "TypeError") summary.location = String(error.stack).split("\n").find((line) => line.includes("v1-fork.mjs"))?.trim();
    if (error.shortMessage) summary.message = error.shortMessage.replace(/0x[0-9a-f]{100,}/gi, "[data redacted]")
        .replace(/https?:\/\/\S+/g, "[RPC endpoint redacted]");
    if (error.details) Object.assign(summary, { message: error.message, ...error.details });
    if (error.name === "Error" && !error.code && !summary.message) summary.message = error.name;
    if (mode === "resume") append("resume-errors", summary);
    else save("failure", summary);
    console.error(json(summary));
    process.exitCode = 1;
} finally {
    provider.destroy();
}
