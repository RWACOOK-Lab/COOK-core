import assert from "node:assert/strict";
import test from "node:test";
import { getAddress, Interface } from "ethers";
import { abi, KEY, loadFixture, ZERO } from "./v1-fixture.mjs";
import { forkV3ThenV4, forkV4ThenV3, oneHop, routerClients, twoV4Hops } from "./v1-router.mjs";

const fixture = loadFixture();
const stock = fixture.assets.spcxb;
const meme = getAddress("0x00110000000000000000000000000000aabbccdd");
const usdt = fixture.assets.usdt;
const key = { currency0: meme, currency1: stock, fee: 10_000, tickSpacing: 60, hooks: ZERO };
const lower = { ...key, currency0: meme.toLowerCase(), currency1: stock.toLowerCase() };
const decodeActions = (data) => abi.decode(["bytes", "bytes[]"], data);
const decodeSingle = (data) => abi.decode(
    [`tuple(${KEY} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,uint256 minHopPriceX36,bytes hookData)`], data
)[0];

test("single-pool encoding and quote use the same direction for all equivalent address forms", async () => {
    const quotes = new Interface([
        `function quoteExactInputSingle((${KEY} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)) returns (uint256,uint256)`
    ]);
    const calls = [];
    const clients = routerClients({ call: async ({ data, to, blockTag }) => {
        assert.equal(to, fixture.contracts.quoter.address);
        assert.equal(blockTag, 123);
        calls.push(data);
        return quotes.encodeFunctionResult("quoteExactInputSingle", [99n, 0n]);
    } }, fixture);
    for (const [input, output, zeroForOne] of [[meme, stock, true], [stock, meme, false]]) {
        const encoded = oneHop(key, input, output, 120n, 90n);
        assert.equal(decodeSingle(decodeActions(encoded[1][0])[1][0]).zeroForOne, zeroForOne);
        const start = calls.length;
        for (const pool of [key, lower, abi.decode([KEY], abi.encode([KEY], [key]))[0]]) {
            for (const from of [input, input.toLowerCase()]) {
                for (const to of [output, output.toLowerCase()]) {
                    assert.deepEqual(oneHop(pool, from, to, 120n, 90n), encoded);
                    assert.equal(await clients.quoteV4(pool, from, to, 120n, 123), 99n);
                }
            }
        }
        assert.equal(new Set(calls.slice(start)).size, 1);
        assert.equal(quotes.decodeFunctionData("quoteExactInputSingle", calls[start])[0].zeroForOne, zeroForOne);
    }
});

test("invalid currencies and unrelated pools are rejected before an RPC call", async () => {
    const clients = routerClients({ call: () => assert.fail("RPC called") }, fixture);
    for (const [pool, from, to, error] of [
        [key, usdt, meme, /match PoolKey/],
        [key, meme, usdt, /match PoolKey/],
        [key, stock, stock.toLowerCase(), /distinct currencies/],
        [key, "bad", stock, /input address/],
        [key, stock, "bad", /output address/],
        [key, meme.slice(0, -8) + "aAbBcCdD", stock, /checksum/],
        [{ ...key, currency0: "bad" }, meme, stock, /currency0 address/],
        [{ ...key, currency1: meme.toLowerCase() }, meme, stock, /distinct and ordered/],
        [{ ...key, currency0: stock, currency1: meme }, meme, stock, /distinct and ordered/]
    ]) {
        assert.throws(() => oneHop(pool, from, to, 120n, 90n), error);
        await assert.rejects(clients.quoteV4(pool, from, to, 120n), error);
    }
    assert.throws(() => twoV4Hops(meme, stock, usdt, key, key, 120n, 90n), /match PoolKey/);
    await assert.rejects(clients.quoteV3(stock, stock.toLowerCase(), 500, 120n), /distinct currencies/);
});

test("mixed fork routes enforce the starting stock precondition and encode final user minOut", async () => {
    for (const [build, args] of [
        [forkV3ThenV4, [usdt, stock.toLowerCase(), meme]],
        [forkV4ThenV3, [meme, stock.toLowerCase(), usdt]]
    ]) {
        const encode = (readBalance) => build(...args, 500, lower, 100n, 69n, readBalance);
        let balance = 5n;
        const readBalance = async (asset) => { assert.equal(asset, stock); return balance; };
        await assert.rejects(encode(readBalance), /zero starting Router stock balance/);
        await assert.rejects(encode(async () => { throw new Error("balance read failed"); }), /balance read failed/);
        balance = 0n;
        const [commands, inputs] = await encode(readBalance);
        if (commands === "0x0010") {
            const params = decodeActions(inputs[1])[1];
            assert.equal(decodeSingle(params[1]).amountOutMinimum, 69n);
            assert.deepEqual([...abi.decode(["address", "uint256"], params[2])], [meme, 69n]);
        } else {
            assert.equal(commands, "0x1000");
            const [recipient, , minOut] = abi.decode(["address", "uint256", "uint256"], inputs[1]);
            assert.equal(recipient, "0x0000000000000000000000000000000000000001");
            assert.equal(minOut, 69n);
        }
        balance = 1n;
        await assert.rejects(encode(readBalance), /zero starting Router stock balance/);
        await assert.rejects(build(...args, 500, { ...lower, currency0: usdt }, 100n, 69n,
            () => assert.fail("balance read before validation")), /match PoolKey/);
    }
});
