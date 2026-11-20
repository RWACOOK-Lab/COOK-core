import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Contract, Interface, NonceManager, Wallet, id, parseEther, toQuantity } from "ethers";
import { ERC20, integerSqrt, loadFixture, localProvider, preflight, waitLocalReceipt } from "../tools/v1-fixture.mjs";
import { authorizeRouter, oneHop, routerClients } from "../tools/v1-router.mjs";
import { graphQuery, localUrl, parse, serialize, subgraphName } from "./v1-reconcile.mjs";

async function replay() {
    const [directory] = process.argv.slice(2);
    assert.match(directory ?? "", /^temp\/cook-v1-run-[a-zA-Z0-9]+$/);
    assert.ok(!existsSync(`${directory}/verification.json`), "run is complete; use make reconcile");
    const result = parse(readFileSync(`${directory}/result.json`, "utf8"));
    assert.equal(result.scope, "onchain");
    assert.ok(["full", "resume"].includes(result.runMode), "replay requires a current-round run");
    const deployment = parse(readFileSync(`${directory}/deployment.json`, "utf8"));
    const fixture = loadFixture();
    const provider = localProvider();
    const clients = routerClients(provider, fixture);
    const factoryAbi = JSON.parse(readFileSync("abi/CookV1Factory.json", "utf8"));
    const factory = new Contract(deployment.factory, factoryAbi, provider);
    const tokenAbi = JSON.parse(readFileSync("abi/CookV1Token.json", "utf8"));
    const graph = localUrl("COOK_V1_GRAPH_PORT", 18000) + "/subgraphs/name/" + subgraphName(directory);
    const query = "query TestFork($hash: Bytes!) { _meta(block:{hash:$hash}) {block{hash number} hasIndexingErrors} launches(block:{hash:$hash}) { id totalSupply burned memeVolume pools { id swapCount } holders { account balance } } }";
    const find = async (hash) => graphQuery(graph, query, { hash }, { targetHash: hash, waitMs: 150_000 });
    const start = Date.now();
    let snapshot;
    let automineOff = false;
    try {
        await preflight(provider, fixture, { upstream: false });
        const point = await provider.getBlock("latest");
        assert.equal((await provider.getBlock(result.blockNumber)).hash, result.blockHash);
        for (let number = result.blockNumber + 1; number <= point.number; ++number) {
            assert.equal((await provider.getBlock(number)).transactions.length, 0, "business history changed after target");
        }
        const old = await find(point.hash);
        assert.equal(old.launches.length, 2);

        const signer = new NonceManager(new Wallet(process.env.COOK_TEST_USER1_PRIVATE_KEY, provider));
        const user = await signer.getAddress();
        assert.equal(user, deployment.users[0]);
        snapshot = await provider.send("evm_snapshot", []);
        const stock = fixture.assets.usdt;
        const amount = parseEther("0.01");
        const deadline = point.timestamp + 900;
        const receipt = async (tx) => {
            const mined = await waitLocalReceipt(provider, tx.hash);
            assert.equal(mined.status, 1);
            return mined;
        };
        await authorizeRouter({ provider, clients, submit: async (_, send) => receipt(await send()) }, signer, stock, amount, deadline);
        const params = {
            name: "USDT Creation Replay", symbol: "R1", wholeSupply: 10_000_000_000,
            salt: id("Cook.fun replay " + point.hash), dev: deployment.users[2], lpFee: 30000,
            dividendBps: 0, buybackBps: 0, devBps: 7000,
            pools: [{ stock, weightBps: 10000, targetSqrtStockPerMemeX96: integerSqrt((10000n << 192n) / 10_000_000_000n) }]
        };
        const [meme, fee, [preview]] = await factory.previewLaunch(user, params);
        const { currency0, currency1, fee: lpFee, tickSpacing, hooks } = preview.key;
        const poolKey = { currency0, currency1, fee: lpFee, tickSpacing, hooks };
        const stockContract = new Contract(stock, ERC20, provider);
        async function createAndBuy(input) {
            const [commands, inputs] = oneHop(poolKey, stock, meme, input, 1n);
            const before = await stockContract.balanceOf(user);
            await provider.send("anvil_setAutomine", [false]);
            automineOff = true;
            const launchTx = await factory.connect(signer).createLaunch(params, { value: fee, gasLimit: 8_000_000 });
            const buyTx = await clients.router.connect(signer).execute(commands, inputs, deadline, { gasLimit: 1_000_000 });
            await provider.send("evm_mine", []);
            await provider.send("anvil_setAutomine", [true]);
            automineOff = false;
            const [creation, firstBuy] = await Promise.all([receipt(launchTx), receipt(buyTx)]);
            assert.equal(creation.blockHash, firstBuy.blockHash);
            assert.equal(before - await stockContract.balanceOf(user), input);
            return [creation, firstBuy];
        }
        const [creation, firstBuy] = await createAndBuy(amount);
        const token = new Contract(meme, tokenAbi, provider);
        const bought = await token.balanceOf(user, { blockTag: firstBuy.blockNumber });
        assert.ok(bought > 0n);
        const graphBlock = await find(creation.blockHash);
        const project = graphBlock.launches.find((entry) => entry.id === meme.toLowerCase());
        assert.ok(project);
        assert.equal(project.pools[0].swapCount, "1");
        assert.equal(BigInt(project.holders.find((entry) => entry.account === user.toLowerCase()).balance), bought);
        assert.equal(BigInt(project.burned), preview.dust);
        assert.equal(BigInt(project.totalSupply), await token.totalSupply({ blockTag: creation.blockNumber }));

        const sellAmount = bought / 2n;
        const quote = await clients.quoteV4(poolKey, meme, stock, sellAmount);
        await authorizeRouter({ provider, clients, submit: async (_, send) => receipt(await send()) }, signer, meme, sellAmount, deadline);
        const [sellCommand, sellInputs] = oneHop(poolKey, meme, stock, sellAmount, quote * 99n / 100n);
        const beforeSell = await new Contract(stock, ERC20, provider).balanceOf(user);
        const sell = await receipt(await clients.router.connect(signer).execute(sellCommand, sellInputs, deadline, { gasLimit: 1_000_000 }));
        assert.equal(await new Contract(stock, ERC20, provider).balanceOf(user) - beforeSell, quote);
        const oldBranch = await find(sell.blockHash);
        assert.equal(oldBranch.launches.length, 3);

        assert.equal(await provider.send("evm_revert", [snapshot]), true);
        snapshot = await provider.send("evm_snapshot", []);
        signer.reset();
        await provider.send("evm_setNextBlockTimestamp", [point.timestamp + 321]);
        const replacementInput = amount * 2n;
        await authorizeRouter({ provider, clients, submit: async (_, send) => receipt(await send()) },
            signer, stock, replacementInput, deadline);
        const [replacementCreation, replacementBuy] = await createAndBuy(replacementInput);
        const extraBlocks = sell.blockNumber - replacementBuy.blockNumber + 1;
        if (extraBlocks > 0) await provider.send("anvil_mine", [toQuantity(extraBlocks)]);
        const replacement = await provider.getBlock("latest");
        assert.notEqual(replacement.hash, sell.blockHash);
        const final = await find(replacement.hash);
        assert.equal(final.launches.length, 3);
        const reminted = final.launches.find((entry) => entry.id === meme.toLowerCase());
        assert.equal(reminted.pools[0].swapCount, "1");
        assert.equal(BigInt(reminted.burned), preview.dust);
        assert.equal(BigInt(reminted.holders.find((entry) => entry.account === user.toLowerCase()).balance),
            await token.balanceOf(user));
        assert.deepEqual(final.launches.filter((entry) => entry.id !== meme.toLowerCase()), old.launches);
        const swapChecks = [];
        const checkSwapCount = async (txHash, blockHash, expected) => {
            const result = await graphQuery(graph,
                "query SwapTx($hash:Bytes!,$tx:Bytes!){swaps(block:{hash:$hash},where:{txHash:$tx}){id}}",
                { hash: blockHash, tx: txHash });
            assert.equal(result.swaps.length, expected);
            swapChecks.push({ txHash, blockHash, count: result.swaps.length });
        };
        await checkSwapCount(firstBuy.hash, replacement.hash, 0);
        await checkSwapCount(sell.hash, replacement.hash, 0);
        await checkSwapCount(replacementBuy.hash, replacement.hash, 1);
        assert.equal(final._meta.hasIndexingErrors, false);
        const proof = { priorFinal: result.blockHash, priorFinalBlockNumber: result.blockNumber,
            forkBase: point.hash, sameBlockHash: creation.blockHash, launchTx: creation.hash,
            buyTx: firstBuy.hash, sellTx: sell.hash, discardedHead: sell.blockHash, replacement: replacement.hash,
            replacementLaunchTx: replacementCreation.hash,
            replacementBuyTx: replacementBuy.hash, replacementInput, elapsedMs: Date.now() - start,
            before: old, creation: graphBlock, discarded: oldBranch, after: final,
            branchReceipts: [creation, firstBuy, sell, replacementCreation, replacementBuy].map((r) => r.toJSON()) };
        assert.equal(await provider.send("evm_revert", [snapshot]), true);
        snapshot = undefined;
        assert.equal((await provider.getBlock("latest")).hash, point.hash);
        // Graph Node does not follow a lower head. Advance the restored fork with empty blocks.
        await provider.send("evm_setNextBlockTimestamp", [point.timestamp + 652]);
        await provider.send("anvil_mine", [toQuantity(replacement.number - point.number + 1)]);
        const restored = await provider.getBlock("latest");
        const restoredGraph = await find(restored.hash);
        assert.equal(restoredGraph._meta.hasIndexingErrors, false);
        assert.deepEqual(restoredGraph.launches, old.launches);
        await checkSwapCount(replacementBuy.hash, restored.hash, 0);
        writeFileSync(`${directory}/graphql-replay.json`, serialize({ ...proof, restoredBase: true,
            restoredHead: restored.hash, restoredBlockNumber: restored.number, restored: restoredGraph, swapChecks }) + "\n");
        console.log("Created and traded in one block, then replayed a replacement fork", replacement.hash);
    } finally {
        if (automineOff) await provider.send("anvil_setAutomine", [true]);
        if (snapshot) await provider.send("evm_revert", [snapshot]);
        provider.destroy();
    }
}
await replay().catch((error) => {
    console.error(String(error.shortMessage ?? error.message).replace(/0x[0-9a-f]{64,}/gi, "[data redacted]")
        .replace(/https?:\/\/\S+/g, "[RPC endpoint redacted]"));
    process.exitCode = 1;
});
