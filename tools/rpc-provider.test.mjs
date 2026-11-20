import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import test from "node:test";

import { createRpcProvider, normalizeRpcTimeout } from "./rpc-provider.mjs";

function isolateProxyEnvironment(t) {
    const names = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "no_proxy", "NO_PROXY"];
    const previous = names.map((name) => process.env[name]);
    t.after(() => names.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
    }));
    names.forEach((name) => delete process.env[name]);
}

test("RPC network detection honors the environment proxy and NO_PROXY", { timeout: 3000 }, async (t) => {
    isolateProxyEnvironment(t);

    const backend = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const payload = JSON.parse(body);
        const answer = (item) => ({ jsonrpc: "2.0", id: item.id, result: "0x61" });
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(Array.isArray(payload) ? payload.map(answer) : answer(payload)));
    });
    backend.listen(0, "127.0.0.1");
    await once(backend, "listening");
    t.after(() => { backend.closeAllConnections(); backend.close(); });
    const backendPort = backend.address().port;

    let tunnels = 0;
    const proxy = createServer();
    proxy.on("connect", (request, client, head) => {
        ++tunnels;
        assert.equal(request.url, "rpc.invalid:80");
        const upstream = connect(backendPort, "127.0.0.1", () => {
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            upstream.write(head);
            client.pipe(upstream).pipe(client);
        });
        client.on("error", () => upstream.destroy());
        upstream.on("error", () => client.destroy());
        client.on("close", () => upstream.destroy());
        t.after(() => { client.destroy(); upstream.destroy(); });
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    t.after(() => proxy.close());
    process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.address().port}`;
    process.env.NO_PROXY = "localhost,127.0.0.1";

    for (const rpcUrl of ["http://rpc.invalid/test-api-key", `http://127.0.0.1:${backendPort}`]) {
        // The actual RPC response must be used, even if configuration expects another chain.
        const provider = createRpcProvider({ rpcUrl, rpcUrlEnv: "TEST_RPC_URL", rpcTimeoutMs: 500, chainId: 1n });
        try {
            assert.equal((await provider.getNetwork()).chainId, 97n);
        } finally {
            await provider.destroy();
        }
    }
    assert.equal(tunnels, 1);
});

test("RPC timeout aborts a stalled TLS handshake and a stalled response body", { timeout: 3000 }, async (t) => {
    isolateProxyEnvironment(t);
    process.env.NO_PROXY = "*";
    const sockets = new Set();
    const tlsStall = createTcpServer((socket) => {
        sockets.add(socket);
        socket.resume();
    });
    const bodyStall = createServer((_request, response) => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.write("{");
    });
    t.after(() => {
        sockets.forEach((socket) => socket.destroy());
        tlsStall.close();
        bodyStall.closeAllConnections();
        bodyStall.close();
    });
    for (const [protocol, server] of [["https", tlsStall], ["http", bodyStall]]) {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const provider = createRpcProvider({
            rpcUrl: `${protocol}://127.0.0.1:${server.address().port}/test-api-key`,
            rpcUrlEnv: "TEST_RPC_URL",
            rpcTimeoutMs: 100
        });
        try {
            await assert.rejects(provider.getNetwork(), (error) => {
                assert.equal(error.code, "TIMEOUT");
                assert.match(error.message, /TEST_RPC_URL/);
                assert.doesNotMatch(error.stack, /test-api-key/);
                return true;
            });
        } finally {
            await provider.destroy();
        }
    }
});

test("RPC timeout configuration rejects invalid values", () => {
    assert.equal(normalizeRpcTimeout(), 30_000);
    assert.equal(normalizeRpcTimeout(500), 500);
    for (const value of [0, -1, 1.5, "500", null, 2_147_483_648]) {
        assert.throws(() => normalizeRpcTimeout(value), /rpcTimeoutMs/);
    }
    assert.throws(() => createRpcProvider({ rpcUrl: "wss://rpc.invalid/test-api-key" }), /HTTP\(S\) URL/);
});

test("local signing transport rejects redirects and bypasses an environment proxy", { timeout: 3000 }, async (t) => {
    isolateProxyEnvironment(t);
    let redirected = 0;
    const sink = createServer((_request, response) => { ++redirected; response.end(); });
    sink.listen(0, "127.0.0.1");
    await once(sink, "listening");
    process.env.HTTP_PROXY = `http://127.0.0.1:${sink.address().port}`;
    const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const payload = JSON.parse(body);
        if (payload.method === "eth_chainId") {
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: "0x7a69" }));
            return;
        }
        response.writeHead(307, { Location: `http://127.0.0.1:${sink.address().port}` });
        response.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { sink.closeAllConnections(); server.closeAllConnections(); sink.close(); server.close(); });
    assert.throws(() => createRpcProvider({ rpcUrl: "http://localhost:8545", loopbackOnly: true }), /loopback/);
    const rpc = createRpcProvider({ rpcUrl: `http://127.0.0.1:${server.address().port}`, loopbackOnly: true }, { batchMaxCount: 1 });
    try {
        assert.equal((await rpc.getNetwork()).chainId, 31337n);
        await assert.rejects(rpc.send("eth_sendRawTransaction", ["0x1234"]), /RPC request failed/);
        assert.equal(redirected, 0);
    } finally { await rpc.destroy(); }
});
