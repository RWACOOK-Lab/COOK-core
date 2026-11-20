// Chapel-only V4 -> V4 rehearsal. The public deployment and its subgraph do not depend on this fixture.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Contract, Interface, Wallet, ZeroAddress, ZeroHash, getAddress, id, keccak256 } from "ethers";
import { abi, ERC20, KEY, readConfig, unsigned } from "../tools/v1-fixture.mjs";
import { deployData, readArtifact } from "../tools/v1-deployment.mjs";
import { twoV4Hops } from "../tools/v1-router.mjs";
import { createRpcProvider } from "../tools/rpc-provider.mjs";
import { checkNetwork, createOnce, networkSettings, sendRecorded } from "./v1-deploy.mjs";

const directory = "deployment/97";
const routerFile = join(directory, "router.initcode");
const routerDigest = "0x6dba80c0116a490d48657845492bb38374489ed49c296ac50614265f97221510";
const routerSource =
    "https://sourcify.dev/server/v2/contract/56/0x8B844f885672f333Bc0042cB669255f93a4C1E6b?fields=creationBytecode";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const encode = (contract, fn, args) => contract.interface.encodeFunctionData(fn, args);
const poolId = (key) => keccak256(abi.encode([KEY], [key]));
const keyOf = (a, b, fee, tickSpacing) => {
    assert.notEqual(a, b, "duplicate currencies");
    const [currency0, currency1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    return { currency0, currency1, fee, tickSpacing, hooks: ZeroAddress };
};
const text = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const permitAbi = [
    "function approve(address,address,uint160,uint48)",
    "function allowance(address,address,address) view returns(uint160,uint48,uint48)"
];
const quoterAbi = [
    "function poolManager() view returns(address)",
    "function quoteExactInput((address,(address,uint24,int24,address,bytes)[],uint128)) returns(uint256,uint256)"
];
const routerAbi = ["function poolManager() view returns(address)", "function execute(bytes,bytes[],uint256) payable"];
const transfer = new Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
const swap = new Interface([
    "event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)"
]);

export async function quoteTwoHops(quoter, input, middle, output, first, second, amount, block) {
    const path = [
        [middle, first.fee, first.tickSpacing, first.hooks, "0x"],
        [output, second.fee, second.tickSpacing, second.hooks, "0x"]
    ];
    const [out] = await quoter.quoteExactInput.staticCall([input, path, amount], { blockTag: block });
    assert.ok(out > 0n, "no positive two-hop quote");
    return out;
}

async function prepareRouter(file) {
    if (!file && existsSync(routerFile) && keccak256(readFileSync(routerFile, "utf8").trim()) === routerDigest) {
        console.log(`Reusing verified ${routerFile}`);
        return;
    }
    let data;
    if (file) data = read(file);
    else {
        const res = await fetch(routerSource, { signal: AbortSignal.timeout(30000) });
        assert.ok(res.ok, `Sourcify HTTP ${res.status}`);
        data = await res.json();
    }
    const code = data.creationBytecode.recompiledBytecode;
    assert.equal(keccak256(code), routerDigest, "wrong Universal Router 2.1.1 creation bytecode");
    mkdirSync(directory, { recursive: true });
    writeFileSync(routerFile, code + "\n");
    console.log(`Saved verified Router creation code to ${routerFile}`);
}

async function run(mode, options) {
    assert.equal(process.env.COOK_CHAIN_ID, "97", "route fixture is restricted to BSC Testnet (97)");
    const cfg = readConfig(options.config);
    const trader = getAddress(cfg.trader);
    assert.notEqual(trader, ZeroAddress);
    const usdt = getAddress(cfg.usdt);
    assert.equal(typeof cfg.seedAtParity, "boolean", "set seedAtParity explicitly");
    if (cfg.meme)
        assert.ok(
            cfg.stock && getAddress(cfg.meme) !== usdt && getAddress(cfg.meme) !== getAddress(cfg.stock),
            "an existing MEME requires a distinct configured stock"
        );
    if (cfg.stock) assert.notEqual(getAddress(cfg.stock), usdt, "USDT and stock must be distinct for two hops");
    for (const item of [cfg.router, cfg.quoter])
        if (item) {
            assert.notEqual(getAddress(item.address), ZeroAddress);
            assert.match(item.runtimeHash ?? "", /^0x[0-9a-f]{64}$/, "pin the existing router/quoter runtime hash");
        }
    const cap = unsigned(cfg.maxSeedPerToken, "maxSeedPerToken", (1n << 128n) - 1n);
    const buyAmount = unsigned(cfg.buyAmount, "buyAmount", (1n << 128n) - 1n);
    assert.ok(buyAmount > 0n && Number.isInteger(cfg.slippageBps) && cfg.slippageBps > 0 && cfg.slippageBps < 10000);
    assert.ok(Number.isInteger(cfg.upstreamFee) && cfg.upstreamFee >= 0 && cfg.upstreamFee < 1000000);
    assert.ok(Number.isInteger(cfg.tickSpacing) && cfg.tickSpacing >= 1 && cfg.tickSpacing <= 32767);
    assert.ok(Number.isSafeInteger(cfg.confirmations) && cfg.confirmations >= 1 && cfg.confirmations <= 128);
    const safeId = /^[a-z0-9][a-z0-9-]{0,47}$/;
    assert.match(options.fixture, safeId);
    assert.match(options.round, safeId);
    const network = networkSettings(process.env);
    const provider = createRpcProvider(
        { rpcUrl: process.env[network.rpcEnv], rpcUrlEnv: network.rpcEnv },
        { batchMaxCount: 1, cacheTimeout: -1 }
    );
    try {
        await checkNetwork(provider, network);
        const release = read(join(directory, "deployment.json"));
        assert.ok(release.status === "complete" && release.chainId === 97);
        for (const name of ["poolManager", "positionManager", "permit2"])
            assert.equal(release[name], network.contracts[name].address);
        for (const name of ["policy", "factory", "vault"])
            assert.equal(keccak256(await provider.getCode(release[name])), release.runtimeHashes[name]);
        assert.equal(
            (await provider.getBlock(release.blockNumber)).hash,
            release.blockHash,
            "wrong Cook release block"
        );
        const factory = new Contract(release.factory, readArtifact("CookV1Factory").abi, provider);
        const vault = new Contract(release.vault, readArtifact("CookV1Vault").abi, provider);
        assert.equal(await factory.vault(), release.vault);
        const pos = new Contract(
            release.positionManager,
            ["function WETH9() view returns(address)", "function modifyLiquidities(bytes,uint256) payable"],
            provider
        );
        const permit = new Contract(release.permit2, permitAbi, provider);
        const token = (address) => new Contract(address, ERC20, provider);
        assert.equal(await token(usdt).decimals(), 18n, "fixture expects an 18-decimal test USDT");
        const base = join(directory, "routes", options.fixture);
        const fixtureFile = join(base, "route.json");
        const configHash = id(text([release.configHash, cfg]));
        let state = existsSync(fixtureFile) ? read(fixtureFile) : null;
        if (state)
            assert.equal(
                state.configHash,
                configHash,
                "route settings changed; use the original settings or a new fixture ID"
            );
        if (!state && (mode !== "setup" || !options.broadcast)) {
            console.log(
                text({
                    chainId: 97,
                    trader,
                    usdt,
                    stock: cfg.stock ?? "new test stock",
                    meme: cfg.meme ?? "new Cook launch",
                    router: cfg.router?.address ?? "deploy verified V4-only Universal Router",
                    seedAtParity: cfg.seedAtParity,
                    maxSeedPerToken: cap,
                    buyAmount,
                    next: "setup --broadcast"
                })
            );
            assert.equal(mode, "setup", "no route.json: run setup first");
            return;
        }
        let wallet;
        if (options.broadcast) {
            assert.match(
                process.env.COOK_TEST_USER1_PRIVATE_KEY ?? "",
                /^(0x)?[0-9a-fA-F]{64}$/,
                "set COOK_TEST_USER1_PRIVATE_KEY"
            );
            wallet = new Wallet(process.env.COOK_TEST_USER1_PRIVATE_KEY, provider);
            assert.equal(wallet.address, trader, "test key does not match route trader");
        }
        const context = {
            dir: base,
            configHash,
            settings: { chainId: 97, deployer: trader },
            provider,
            wallet,
            confirmations: cfg.confirmations
        };
        const send = (label, to, data, value = 0n, validUntil) =>
            sendRecorded({ label, to, data, value, validUntil, context });
        // Read slot0 & active L via the layout of the pinned vanilla testnet PoolManager.
        const manager = new Contract(
            release.poolManager,
            ["function extsload(bytes32) view returns(bytes32)", `function initialize(${KEY},uint160) returns(int24)`],
            provider
        );
        async function poolState(key) {
            const slot = keccak256(abi.encode(["bytes32", "uint256"], [poolId(key), 6]));
            const price = BigInt(await manager.extsload(slot)) & ((1n << 160n) - 1n);
            const liquidity =
                BigInt(await manager.extsload(abi.encode(["uint256"], [BigInt(slot) + 3n]))) & ((1n << 128n) - 1n);
            return { price, liquidity };
        }
        async function launchKey(meme, stock) {
            for (const key of await factory.getLaunchPools(meme)) {
                const pool = await vault.getPool(key);
                if (pool.meme !== meme || pool.stock !== stock) continue;
                const launch = keyOf(stock, meme, Number(pool.key.fee), Number(pool.key.tickSpacing));
                assert.equal(poolId(launch), key, "registered launch key mismatch");
                return launch;
            }
            assert.fail("MEME has no registered V1 pool for this stock");
        }
        async function infrastructure(label, provided, creation, methods) {
            let address;
            if (provided) {
                address = getAddress(provided.address);
                assert.equal(
                    keccak256(await provider.getCode(address)),
                    provided.runtimeHash,
                    `${label} runtime hash mismatch`
                );
            } else address = (await send(label, null, await creation())).address;
            assert.equal(
                await new Contract(address, methods, provider).poolManager(),
                release.poolManager,
                `${label} bound to a different PoolManager`
            );
            return address;
        }
        // Dedicated test wallet. Approve only the specified cap and a time-bound Permit2 allowance.
        async function authorize(label, asset, spender, amount, deadline) {
            const t = token(asset);
            if ((await t.allowance(trader, release.permit2)) < amount) {
                await send(label + "-erc20", asset, encode(t, "approve", [release.permit2, amount]));
            }
            const [remaining, expiry] = await permit.allowance(trader, asset, spender);
            if (remaining < amount || expiry < deadline) {
                await send(
                    label + "-permit2",
                    release.permit2,
                    encode(permit, "approve", [asset, spender, amount, deadline])
                );
            }
        }
        if (!state) {
            if (cfg.meme) await launchKey(getAddress(cfg.meme), getAddress(cfg.stock));
            if (cfg.stock && !cfg.seedAtParity) {
                const upstream = keyOf(usdt, getAddress(cfg.stock), cfg.upstreamFee, cfg.tickSpacing);
                assert.ok((await poolState(upstream)).liquidity > 0n, "configured upstream has no active liquidity");
            }
            mkdirSync(base, { recursive: true });
            const setup = createOnce(join(base, "setup.json"), {
                configHash,
                deadline: (await provider.getBlock("latest")).timestamp + 86400
            });
            assert.equal(setup.configHash, configHash);
            // Check fixture funding before any deployment costs are incurred.
            const willSeedNewStock = !cfg.stock && !existsSync(join(base, "mint-upstream-lp.tx.json"));
            assert.ok(
                (await token(usdt).balanceOf(trader)) >= buyAmount + (willSeedNewStock ? cap : 0n),
                "fund trader with test USDT"
            );
            if (!cfg.stock) assert.equal(cfg.seedAtParity, true, "a new test stock needs a seeded upstream pool");
            const router = await infrastructure(
                "router",
                cfg.router,
                async () => {
                    const code = readFileSync(routerFile, "utf8").trim();
                    assert.equal(keccak256(code), routerDigest, "run prepare-router first");
                    const args = abi.encode(
                        [
                            "address",
                            "address",
                            "address",
                            "address",
                            "bytes32",
                            "bytes32",
                            "address",
                            "address",
                            "address",
                            "address"
                        ],
                        [
                            release.permit2,
                            await pos.WETH9(),
                            ZeroAddress,
                            ZeroAddress,
                            ZeroHash,
                            ZeroHash,
                            release.poolManager,
                            ZeroAddress,
                            release.positionManager,
                            ZeroAddress
                        ]
                    );
                    return code + args.slice(2);
                },
                routerAbi
            );
            const quoter = await infrastructure(
                "quoter",
                cfg.quoter,
                () => deployData("V4Quoter", [release.poolManager]),
                quoterAbi
            );
            let stock;
            if (cfg.stock) stock = getAddress(cfg.stock);
            else {
                stock = (
                    await send("stock", null, await deployData("MockSPCX", ["Cook route test stock", "tSTOCK", 18]))
                ).address;
                const mock = new Interface(["function mint(address,uint256)"]);
                await send("mint-stock", stock, mock.encodeFunctionData("mint", [trader, cap * 2n]));
            }
            assert.equal(await token(stock).decimals(), 18n);
            const upstream = keyOf(usdt, stock, cfg.upstreamFee, cfg.tickSpacing);
            let pool = await poolState(upstream);
            if (!pool.liquidity) {
                assert.equal(
                    cfg.seedAtParity,
                    true,
                    "no active upstream liquidity; configure an existing pool or explicitly enable test seeding"
                );
                assert.ok(
                    (await token(usdt).balanceOf(trader)) >= cap + buyAmount,
                    "insufficient test USDT for LP and buy"
                );
                assert.ok(
                    cap > 0n && cfg.tickSpacing <= 600 && 600 % cfg.tickSpacing === 0,
                    "invalid parity fixture range"
                );
                const parity = 1n << 96n;
                if (!pool.price)
                    await send(
                        "initialize-upstream",
                        release.poolManager,
                        encode(manager, "initialize", [upstream, parity])
                    );
                pool = await poolState(upstream);
                assert.equal(pool.price, parity, "refusing to seed a non-parity pool");
                assert.ok((await token(stock).balanceOf(trader)) >= cap, "insufficient stock for test LP");
                const liq = unsigned(cfg.seedLiquidity, "seedLiquidity", (1n << 127n) - 1n);
                assert.ok(
                    liq > 0n && setup.deadline > (await provider.getBlock("latest")).timestamp,
                    "invalid liquidity or expired setup"
                );
                await authorize("seed-usdt", usdt, release.positionManager, cap, setup.deadline);
                await authorize("seed-stock", stock, release.positionManager, cap, setup.deadline);
                const params = [
                    abi.encode(
                        [KEY, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
                        [upstream, -600, 600, liq, cap, cap, trader, "0x"]
                    ),
                    abi.encode(["address", "address"], [upstream.currency0, upstream.currency1])
                ];
                await send(
                    "mint-upstream-lp",
                    release.positionManager,
                    encode(pos, "modifyLiquidities", [
                        abi.encode(["bytes", "bytes[]"], ["0x020d", params]),
                        setup.deadline
                    ])
                );
                assert.ok((await poolState(upstream)).liquidity > 0n);
            }
            // Clear unused seed grants to the PositionManager after a successful mint (also on resume).
            if (existsSync(join(base, "mint-upstream-lp.tx.json"))) {
                for (const [label, asset] of [
                    ["usdt", usdt],
                    ["stock", stock]
                ]) {
                    await send(
                        "clear-seed-" + label,
                        release.permit2,
                        encode(permit, "approve", [asset, release.positionManager, 0, 0])
                    );
                }
            }
            let meme = cfg.meme ? getAddress(cfg.meme) : null;
            if (!meme) {
                const params = {
                    name: "Cook testnet route MEME",
                    symbol: "tMEME",
                    wholeSupply: 21000000,
                    dev: trader,
                    lpFee: 10000,
                    dividendBps: 4000,
                    buybackBps: 2000,
                    devBps: 1000,
                    salt: id("Cook Chapel route " + options.fixture + trader + stock),
                    pools: [
                        {
                            stock,
                            weightBps: 10000,
                            targetSqrtStockPerMemeX96: unsigned(cfg.launchSqrtPriceX96, "launchSqrtPriceX96")
                        }
                    ]
                };
                meme = await factory.predictTokenAddress(trader, params);
                await send(
                    "launch",
                    release.factory,
                    encode(factory, "createLaunch", [params]),
                    await factory.nativeIssuanceFee()
                );
            }
            const launch = await launchKey(meme, stock);
            state = createOnce(fixtureFile, {
                configHash,
                chainId: 97,
                factory: release.factory,
                trader,
                usdt,
                stock,
                meme,
                router,
                quoter,
                upstream,
                launch,
                upstreamId: poolId(upstream),
                launchId: poolId(launch),
                routerHash: keccak256(await provider.getCode(router)),
                quoterHash: keccak256(await provider.getCode(quoter))
            });
        }
        assert.equal(state.factory, release.factory);
        assert.equal(state.usdt, usdt);
        assert.equal(state.trader, trader);
        assert.deepEqual(state.launch, await launchKey(state.meme, state.stock));
        assert.deepEqual(state.upstream, keyOf(usdt, state.stock, cfg.upstreamFee, cfg.tickSpacing));
        assert.equal(state.upstreamId, poolId(state.upstream));
        assert.equal(state.launchId, poolId(state.launch));
        assert.equal(keccak256(await provider.getCode(state.router)), state.routerHash);
        assert.equal(keccak256(await provider.getCode(state.quoter)), state.quoterHash);
        const router = new Contract(state.router, routerAbi, provider),
            quoter = new Contract(state.quoter, quoterAbi, provider);
        assert.equal(await router.poolManager(), release.poolManager);
        assert.equal(await quoter.poolManager(), release.poolManager);
        if (mode === "setup") {
            console.log(`Route ready: ${fixtureFile}`);
            return;
        }
        const { stock, meme, launch, upstream } = state;
        const latest = await provider.getBlock("latest");
        if (!options.broadcast) {
            const buy = await quoteTwoHops(quoter, usdt, stock, meme, upstream, launch, buyAmount, latest.number);
            const sellInput = buy / 2n;
            let quotedUsdt = null;
            let reverseStatus = "available at quote block; re-quote after the buy";
            try {
                if (sellInput > 0n) {
                    quotedUsdt = await quoteTwoHops(quoter, meme, stock, usdt, launch, upstream, sellInput, latest.number);
                } else reverseStatus = "buy output too small for a return leg";
            } catch (error) {
                if (error.code !== "CALL_EXCEPTION" && error.message !== "no positive two-hop quote") throw error;
                reverseStatus = "no executable sell quote at this block; a new launch initially holds only MEME";
            }
            console.log(
                text({
                    route: [usdt, stock, meme],
                    quoteBlock: latest.number,
                    buyAmount,
                    quotedMeme: buy,
                    sellInput, quotedUsdt, reverseStatus
                })
            );
            return;
        }
        context.dir = join(base, options.round);
        mkdirSync(context.dir, { recursive: true });
        const expectedIds = [state.upstreamId, state.launchId];
        async function leg(label, input, output, a, b, amount, ids) {
            const block = await provider.getBlock("latest");
            const swapFile = join(context.dir, label + ".tx.json");
            // An interrupted approval may outlive the quote. Refresh only a leg which
            // has never prepared a swap; a mined buy always keeps its original hash.
            let attempt = 1;
            let plan;
            while (true) {
                const planFile = join(context.dir, label + "-" + attempt + ".plan.json");
                if (existsSync(planFile)) {
                    plan = read(planFile);
                    const next = join(context.dir, label + "-" + (attempt + 1) + ".plan.json");
                    if (existsSync(next)) {
                        ++attempt;
                        continue;
                    }
                    if (existsSync(swapFile) || block.timestamp < plan.deadline) break;
                    ++attempt;
                    continue;
                }
                assert.ok(!existsSync(swapFile), "missing original quote for saved swap");
                const out = await quoteTwoHops(quoter, input, stock, output, a, b, amount, block.number);
                const minimum = (out * BigInt(10000 - cfg.slippageBps)) / 10000n;
                assert.ok(minimum > 0n, "quote too small for a positive minimum");
                plan = createOnce(planFile, {
                    configHash,
                    amount,
                    minimum,
                    quoted: out,
                    deadline: block.timestamp + 1800
                });
                break;
            }
            assert.equal(plan.configHash, configHash);
            assert.equal(BigInt(plan.amount), amount);
            const [commands, inputs] = twoV4Hops(input, stock, output, a, b, amount, BigInt(plan.minimum));
            // A saved swap can already be mined; never repeat its approvals or spend.
            if (!existsSync(join(context.dir, label + ".tx.json"))) {
                assert.ok(
                    (await provider.getBlock("latest")).timestamp < plan.deadline,
                    "quote expired; review this round before starting another"
                );
                await authorize(label + "-" + attempt, input, state.router, amount, plan.deadline);
            }
            const tx = await send(
                label,
                state.router,
                encode(router, "execute", [commands, inputs, plan.deadline]),
                0n,
                plan.deadline
            );
            const receipt = await provider.getTransactionReceipt(tx.hash);
            const hops = receipt.logs
                .filter((l) => l.address === release.poolManager && l.topics[0] === swap.getEvent("Swap").topicHash)
                .map((l) => swap.parseLog(l).args.id);
            assert.deepEqual(hops, ids, "receipt does not contain the ordered two-hop path");
            function delta(asset, who) {
                let v = 0n;
                for (const log of receipt.logs)
                    if (log.address === asset && log.topics[0] === transfer.getEvent("Transfer").topicHash) {
                        const t = transfer.parseLog(log).args;
                        if (t.to === who) v += t.value;
                        if (t.from === who) v -= t.value;
                    }
                return v;
            }
            assert.equal(delta(input, trader), -amount, "input not fully spent");
            assert.equal(delta(stock, trader), 0n, "intermediate stock leaked to wallet");
            assert.equal(delta(stock, state.router), 0n, "intermediate stock left on router");
            const received = delta(output, trader);
            assert.ok(received >= BigInt(plan.minimum), "insufficient final output");
            return {
                hash: tx.hash,
                block: tx.blockNumber,
                blockHash: tx.blockHash,
                hops,
                input,
                output,
                spent: amount,
                received,
                minOut: plan.minimum
            };
        }
        const buy = await leg("buy", usdt, meme, upstream, launch, buyAmount, expectedIds);
        assert.ok(buy.received >= 2n, "too little MEME for return leg");
        const sell = await leg("sell", meme, usdt, launch, upstream, buy.received / 2n, [...expectedIds].reverse());
        const expected = { chainId: 97, route: [usdt, stock, meme], buy, sell };
        const result = createOnce(join(context.dir, "result.json"), expected);
        assert.deepEqual(result, JSON.parse(text(expected)), "saved roundtrip result mismatch");
        console.log(text(result));
    } finally {
        await provider.destroy();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    try {
        const { values, positionals } = parseArgs({
            allowPositionals: true,
            options: {
                broadcast: { type: "boolean" },
                config: { type: "string", default: "deployment/route.local.yaml" },
                fixture: { type: "string", default: "demo" },
                round: { type: "string", default: "round-1" },
                "router-source": { type: "string" }
            }
        });
        const [mode] = positionals;
        assert.ok(
            positionals.length === 1 && ["prepare-router", "setup", "roundtrip"].includes(mode),
            "choose prepare-router, setup or roundtrip"
        );
        if (mode === "prepare-router") await prepareRouter(values["router-source"]);
        else await run(mode, values);
    } catch (e) {
        console.error(e.code && e.code !== "ERR_ASSERTION" ? `Testnet fixture failed (${e.code})` : e.message);
        process.exitCode = 1;
    }
