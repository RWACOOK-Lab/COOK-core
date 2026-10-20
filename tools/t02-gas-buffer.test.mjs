import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import { BufferedJsonRpcProvider, bufferedGasLimit } from "../script/buffered-json-rpc-provider.mjs";

test("adds a minimum margin to the exact gas estimate from the failed T02 transfer", () => {
    assert.equal(bufferedGasLimit(87_755n), 117_755n);
});

test("uses a twenty-percent margin for larger transactions", () => {
    assert.equal(bufferedGasLimit(1_000_000n), 1_200_000n);
    assert.equal(bufferedGasLimit(1_000_001n), 1_200_002n);
});

test("T02 provider buffers real RPC estimates and aborts a stalled estimate", { timeout: 5000 }, async (t) => {
    const previous = [process.env.NO_PROXY, process.env.no_proxy];
    process.env.NO_PROXY = process.env.no_proxy = "*";
    t.after(() => ["NO_PROXY", "no_proxy"].forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
    }));
    const stalledAddress = "0x0000000000000000000000000000000000000002";
    const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const payload = JSON.parse(body);
        const items = Array.isArray(payload) ? payload : [payload];
        response.setHeader("Content-Type", "application/json");
        if (items.some((item) => item.params[0]?.to === stalledAddress)) {
            response.write("{");
            return;
        }
        const results = items.map((item) => ({
            jsonrpc: "2.0",
            id: item.id,
            result: item.method === "eth_chainId" ? "0x7a69" : "0x156cb"
        }));
        response.end(JSON.stringify(Array.isArray(payload) ? results : results[0]));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const provider = new BufferedJsonRpcProvider({
        rpcUrl: `http://127.0.0.1:${server.address().port}`,
        rpcUrlEnv: "T02_LOCAL_RPC_URL",
        rpcTimeoutMs: 1000
    }, { cacheTimeout: -1, batchStallTime: 0 });
    try {
        assert.equal(await provider.estimateGas({ to: "0x0000000000000000000000000000000000000001" }), 117_755n);
        await assert.rejects(provider.estimateGas({ to: stalledAddress }), (error) => error.code === "TIMEOUT");
    } finally {
        await provider.destroy();
    }
});
