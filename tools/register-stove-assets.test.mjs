import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ContractFactory, Wallet, getAddress, id, parseEther, toQuantity } from "ethers";

import {
    extractStoveShareAssets, manageConfiguredAssets, normalizeRegistrationConfig, runRegistration
} from "../script/register-stove-assets.mjs";
import { runUnregisterAssets } from "../script/unregister-stove-assets.mjs";
import { startNode, stopNode } from "./stove-fork.mjs";

const KEY = `0x${"11".repeat(32)}`;
const ASSET = "0x00000000000000000000000000000000000000ab";
const TOKEN = { token_type: "share", decimals: 18, token_address: ASSET };
const payload = (tokens = [TOKEN], chainId = 97) => ({
    code: 0, data: { chain_id: chainId, total: tokens.length, tokens }
});
const baseConfig = {
    schemaVersion: 1, chainId: 97, rpcUrlEnv: "RPC", adminPrivateKeyEnv: "KEY",
    assetRegistry: "0x0000000000000000000000000000000000000001",
    tokensApiUrlEnv: "API", confirmations: 1, batchSize: 1, assets: []
};
const environment = { RPC: "http://127.0.0.1:1", KEY, API: "https://stove.invalid/tokens?key=SECRET" };

async function listen(server) {
    await new Promise((resolve, reject) => {
        server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
    });
    return server.address().port;
}

async function freePort() {
    const server = net.createServer();
    const port = await listen(server);
    await new Promise(resolve => server.close(resolve));
    return port;
}

test("normalizes asset registration config and removes duplicate input addresses", () => {
    const config = normalizeRegistrationConfig(
        {
            schemaVersion: 1,
            chainId: 56,
            rpcUrlEnv: "BSC_RPC_URL",
            adminPrivateKeyEnv: "REGISTRY_ADMIN_KEY",
            assetRegistry: "0x0000000000000000000000000000000000000001",
            operation: "unregister",
            confirmations: 3,
            batchSize: 50,
            assets: [
                "0x0000000000000000000000000000000000000002",
                "0x0000000000000000000000000000000000000002",
                "0x0000000000000000000000000000000000000003"
            ]
        },
        {
            BSC_RPC_URL: "https://rpc.invalid.example",
            REGISTRY_ADMIN_KEY: KEY
        }
    );

    assert.equal(config.chainId, 56);
    assert.equal(config.assets.length, 3);
    assert.equal(config.uniqueAssets.length, 2);
    assert.equal(config.batchSize, 50);
    assert.equal(config.operation, "unregister");
    assert.equal(config.privateKey, KEY);
});

test("rejects zero assets and invalid private keys", () => {
    const base = {
        schemaVersion: 1,
        chainId: 56,
        rpcUrlEnv: "BSC_RPC_URL",
        adminPrivateKeyEnv: "REGISTRY_ADMIN_KEY",
        assetRegistry: "0x0000000000000000000000000000000000000001",
        assets: ["0x0000000000000000000000000000000000000000"]
    };
    assert.throws(
        () => normalizeRegistrationConfig(base, {
            BSC_RPC_URL: "https://rpc.invalid.example",
            REGISTRY_ADMIN_KEY: KEY
        }),
        /assets\[0\] cannot be zero/
    );
    assert.throws(
        () => normalizeRegistrationConfig({ ...base, assets: [] }, {
            BSC_RPC_URL: "https://rpc.invalid.example",
            REGISTRY_ADMIN_KEY: "not-a-key"
        }),
        /must be a 32-byte hex private key/
    );
});

test("Stove shares require a complete chain-matched response and select distinct 18-decimal token addresses", () => {
    const response = payload([
        { ...TOKEN, decimals: 0, token_address: "not-selected" }, TOKEN,
        { ...TOKEN, token_address: getAddress(ASSET) }
    ]);
    assert.deepEqual(extractStoveShareAssets(response, 97), {
        total: 3, matched: 2, assets: [getAddress(ASSET)]
    });
    for (const invalid of [
        null, { code: 1, data: response.data }, { ...response, data: null },
        payload([TOKEN], 56), { ...response, data: { ...response.data, total: 4 } },
        payload([]), payload([{ ...TOKEN, decimals: 0 }]),
        payload([{ ...TOKEN, decimals: "18" }]), payload([{ ...TOKEN, decimals: 18.5 }]),
        payload([{ ...TOKEN, token_type: "stock" }]),
        payload([{ ...TOKEN, token_address: "invalid" }]),
        payload([{ ...TOKEN, token_address: "0x0000000000000000000000000000000000000000" }])
    ]) assert.throws(() => extractStoveShareAssets(invalid, 97));
});

test("registration API rejects malformed responses and retries transient failures only within configured limits", { timeout: 15_000 }, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-assets-api-"));
    const configPath = path.join(directory, "assets.json");
    try {
        const original = `${JSON.stringify({ ...baseConfig, tokensApiMaxAttempts: 2, tokensApiTimeoutMs: 20 })}\n`;
        await writeFile(configPath, original);
        for (const [response, expectedCalls] of [
            [() => new Response("not JSON", { status: 200 }), 1],
            [() => Response.json({ code: 9 }), 1],
            [() => new Response("denied", { status: 400 }), 1],
            [() => new Response("retry", { status: 429 }), 2],
            [() => new Response("retry", { status: 503 }), 2],
            [() => ({ ok: true, status: 200, json: async () => {
                throw Object.assign(new Error("disconnected while reading API response"), { code: "UND_ERR_SOCKET" });
            } }), 2]
        ]) {
            let calls = 0;
            await assert.rejects(runRegistration(configPath, environment, {
                request: async (_url, options) => {
                    ++calls;
                    assert.equal(options.method ?? "GET", "GET");
                    assert.ok(options.signal);
                    return response();
                }
            }));
            assert.equal(calls, expectedCalls);
            assert.equal(await readFile(configPath, "utf8"), original);
        }
        let erroredBodies = 0;
        await assert.rejects(runRegistration(configPath, environment, {
            request: async () => {
                ++erroredBodies;
                return new Response(new ReadableStream({ start(controller) {
                    controller.error(new Error("INTERNAL_STREAM_FAILURE https://private.invalid/SECRET"));
                } }), { status: 503 });
            }
        }), error => {
            assert.match(error.message, /HTTP 503/);
            assert.doesNotMatch(error.message, /INTERNAL_STREAM_FAILURE|private\.invalid|SECRET/);
            return true;
        });
        assert.equal(erroredBodies, 2);
        assert.equal(await readFile(configPath, "utf8"), original);
        await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });
        let timeouts = 0;
        await assert.rejects(runRegistration(configPath, environment, {
            request: async (_url, { signal }) => new Promise((resolve, reject) => {
                ++timeouts;
                const keeper = setTimeout(resolve, 1000);
                signal.addEventListener("abort", () => {
                    clearTimeout(keeper); reject(signal.reason);
                }, { once: true });
            })
        }));
        assert.equal(timeouts, 2);
        assert.equal(await readFile(configPath, "utf8"), original);
        for (const changes of [
            { tokensApiMaxAttempts: 0 }, { tokensApiMaxAttempts: 6 }, { tokensApiTimeoutMs: 0 }
        ]) {
            await writeFile(configPath, JSON.stringify({ ...baseConfig, ...changes }));
            await assert.rejects(runRegistration(configPath, environment));
        }
        await writeFile(configPath, original);
        for (const API of ["http://public.example/tokens", "file:///tmp/tokens.json", "not-a-url"]) {
            await assert.rejects(runRegistration(configPath, { ...environment, API }));
        }
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("asset sync refuses concurrent runs for the same config and releases the lock after failure", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-assets-lock-"));
    const configPath = path.join(directory, "assets.json");
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let began;
    const started = new Promise(resolve => { began = resolve; });
    try {
        const original = `${JSON.stringify(baseConfig)}\n`;
        await writeFile(configPath, original);
        let requests = 0;
        const first = assert.rejects(runRegistration(configPath, environment, {
            request: async () => {
                ++requests; began(); await gate;
                return Response.json({ code: 9 });
            }
        }));
        await started;
        await assert.rejects(runRegistration(configPath, environment, {
            request: async () => { ++requests; return Response.json({ code: 9 }); }
        }), /already|lock|in progress/i);
        assert.equal(requests, 1);
        assert.equal(await readFile(configPath, "utf8"), original);
        release(); await first;
        await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });
        await assert.rejects(runRegistration(configPath, environment, {
            request: async () => { ++requests; return Response.json({ code: 9 }); }
        }));
        assert.equal(requests, 2);
        assert.equal(await readFile(configPath, "utf8"), original);
        await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });
    } finally { release(); await rm(directory, { recursive: true, force: true }); }
});

test("registration CLI releases its lock on SIGINT and SIGTERM while awaiting the API", { timeout: 30_000 }, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-assets-signals-"));
    const configPath = path.join(directory, "assets.json");
    const original = `${JSON.stringify(baseConfig)}\n`;
    const bounded = async promise => {
        let timer;
        try { return await Promise.race([promise, new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Registration CLI signal test timed out")), 10_000);
        })]); } finally { clearTimeout(timer); }
    };
    try {
        for (const [signal, expectedCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
            let reached;
            const apiReached = new Promise(resolve => { reached = resolve; });
            let apiCalls = 0;
            let rpcCalls = 0;
            const server = http.createServer((request, response) => {
                if (request.url === "/tokens") { ++apiCalls; reached(); return; }
                ++rpcCalls;
                response.writeHead(500); response.end("RPC should not be reached");
            });
            let child;
            let exited;
            try {
                const port = await listen(server);
                await writeFile(configPath, original);
                child = spawn(process.execPath, ["script/register-stove-assets.mjs", "--config", configPath], {
                    stdio: "ignore", env: { ...process.env, KEY,
                        RPC: `http://127.0.0.1:${port}/rpc`, API: `http://127.0.0.1:${port}/tokens`,
                        NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" }
                });
                exited = new Promise((resolve, reject) => {
                    child.once("error", reject); child.once("exit", (code, signal) => resolve({ code, signal }));
                });
                await bounded(Promise.race([apiReached, exited.then(result => {
                    throw new Error(`Registration CLI exited before API request: ${JSON.stringify(result)}`);
                })]));
                assert.ok((await readFile(`${configPath}.lock`, "utf8")).length > 0);
                assert.equal(child.kill(signal), true);
                assert.deepEqual(await bounded(exited), { code: expectedCode, signal: null });
                assert.equal(apiCalls, 1);
                assert.equal(rpcCalls, 0);
                assert.equal(await readFile(configPath, "utf8"), original);
                await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });
            } finally {
                if (child && child.exitCode === null && child.signalCode === null) {
                    child.kill("SIGKILL"); await exited.catch(() => {});
                }
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        }
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("local API sync appends JSON before registration, skips existing assets, fails safely and keeps unregister manual", { timeout: 120_000 }, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-assets-chain-"));
    const configPath = path.join(directory, "assets.json");
    const bypass = { NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy };
    for (const key of Object.keys(bypass)) process.env[key] = `127.0.0.1,localhost,::1${bypass[key] ? `,${bypass[key]}` : ""}`;
    let node;
    let server;
    try {
        execFileSync("forge", ["build", "src/CookAssetRegistry.sol", "test/gateway/mocks/MockERC20.sol", "--quiet"], { stdio: "pipe" });
        node = await startNode({ port: await freePort() });
        const provider = node.provider;
        const admin = Wallet.createRandom().connect(provider);
        await provider.send("anvil_setBalance", [admin.address, toQuantity(parseEther("100"))]);
        const deploy = async (name, args = []) => {
            const artifact = JSON.parse(await readFile(`out/${name}.sol/${name}.json`, "utf8"));
            const contract = await new ContractFactory(artifact.abi, artifact.bytecode.object, admin).deploy(...args);
            await contract.waitForDeployment(); return contract;
        };
        const registry = await deploy("CookAssetRegistry");
        const first = await deploy("MockERC20", ["FIRST", 18]);
        const second = await deploy("MockERC20", ["SECOND", 18]);
        const third = await deploy("MockERC20", ["THIRD", 18]);
        const lowPrecision = await deploy("MockERC20", ["INTEGER", 0]);
        const recoveryFirst = await deploy("MockERC20", ["RECOVERY.FIRST", 18]);
        const recoverySecond = await deploy("MockERC20", ["RECOVERY.SECOND", 18]);
        const token = contract => ({ ...TOKEN, token_address: contract.target });
        let apiPayload = payload([token(first), token(second)]);
        let apiCalls = 0;
        let submissions = 0;
        let failSubmission = 0;
        let writtenBeforeSubmit = [];
        const validationCalls = new Map();
        const registeredReadBlocks = [];
        server = http.createServer(async (request, response) => {
            try {
                if (request.url === "/tokens") {
                    ++apiCalls;
                    response.writeHead(200, { "content-type": "application/json" });
                    response.end(JSON.stringify(apiPayload)); return;
                }
                assert.equal(request.url, "/rpc");
                let body = "";
                for await (const chunk of request) body += chunk;
                const rpc = JSON.parse(body);
                for (const item of [rpc].flat()) {
                    const target = item.method === "eth_getCode" ? item.params[0]
                        : item.method === "eth_call" && item.params[0].data === "0x313ce567" ? item.params[0].to : undefined;
                    if (target) {
                        const key = `${target.toLowerCase()}:${item.method}`;
                        validationCalls.set(key, (validationCalls.get(key) ?? 0) + 1);
                    }
                    if (item.method === "eth_call" && item.params[0].to?.toLowerCase() === registry.target.toLowerCase()
                        && item.params[0].data.startsWith(id("isRegistered(address)").slice(0, 10))) {
                        registeredReadBlocks.push(item.params[1]);
                    }
                    if (item.method === "eth_sendRawTransaction") {
                        ++submissions;
                        writtenBeforeSubmit.push(JSON.parse(await readFile(configPath, "utf8")).assets);
                        if (submissions === failSubmission) {
                            const failure = item => ({ jsonrpc: "2.0", id: item.id,
                                error: { code: -32000, message: "Intentional local registration batch failure" } });
                            response.writeHead(200, { "content-type": "application/json" });
                            response.end(JSON.stringify(Array.isArray(rpc) ? rpc.map(failure) : failure(rpc)));
                            return;
                        }
                    }
                }
                const upstream = await fetch(node.rpcUrl, {
                    method: "POST", headers: { "content-type": "application/json" }, body
                });
                response.writeHead(upstream.status, { "content-type": "application/json" });
                response.end(await upstream.text());
            } catch (error) { response.writeHead(500); response.end(error.message); }
        });
        const port = await listen(server);
        const env = { RPC: `http://127.0.0.1:${port}/rpc`, API: `http://127.0.0.1:${port}/tokens`, KEY: admin.privateKey };
        const config = { ...baseConfig, assetRegistry: registry.target, assets: [first.target] };
        await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
        const initial = await runRegistration(configPath, env);
        assert.deepEqual(initial.sync, {
            apiTotal: 2, matched: 2, previousCount: 1, addedCount: 1, totalCount: 2,
            addedAssets: [second.target]
        });
        assert.equal(initial.registration.changed, 2);
        for (const asset of [first.target, second.target]) {
            assert.equal(validationCalls.get(`${asset.toLowerCase()}:eth_getCode`), 1);
            assert.equal(validationCalls.get(`${asset.toLowerCase()}:eth_call`), 1);
        }
        const confirmedReads = registeredReadBlocks.filter(block => block !== "latest");
        assert.equal(confirmedReads.length, 2);
        assert.ok(confirmedReads.every(block => /^0x[0-9a-f]+$/.test(block)));
        assert.equal(submissions, 2);
        assert.deepEqual(writtenBeforeSubmit, [[first.target, second.target], [first.target, second.target]]);
        assert.equal(await registry.isRegistered(first.target), true);
        assert.equal(await registry.isRegistered(second.target), true);

        const unchangedJson = await readFile(configPath, "utf8");
        const repeat = await runRegistration(configPath, env);
        assert.equal(repeat.sync.addedCount, 0);
        assert.equal(repeat.registration.changed, 0);
        assert.equal(submissions, 2);
        assert.equal(await readFile(configPath, "utf8"), unchangedJson);

        apiPayload = payload([token(third), token(second)]);
        const addition = await runRegistration(configPath, env);
        assert.equal(addition.sync.addedCount, 1);
        assert.equal(addition.registration.changed, 1);
        assert.equal(addition.registration.alreadyInRequestedState, 2);
        assert.equal(submissions, 3);
        assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).assets, [first.target, second.target, third.target]);

        apiPayload = payload([token(recoveryFirst), token(recoverySecond)]);
        failSubmission = submissions + 2;
        await assert.rejects(runRegistration(configPath, env));
        assert.equal(submissions, 5);
        assert.equal(await registry.isRegistered(recoveryFirst.target), true);
        assert.equal(await registry.isRegistered(recoverySecond.target), false);
        const interruptedJson = await readFile(configPath, "utf8");
        assert.deepEqual(JSON.parse(interruptedJson).assets, [
            first.target, second.target, third.target, recoveryFirst.target, recoverySecond.target
        ]);
        assert.deepEqual(writtenBeforeSubmit.at(-1), JSON.parse(interruptedJson).assets);
        await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });
        failSubmission = 0;
        const recovered = await runRegistration(configPath, env);
        assert.equal(recovered.sync.addedCount, 0);
        assert.equal(recovered.registration.changed, 1);
        assert.equal(recovered.registration.alreadyInRequestedState, 4);
        assert.equal(submissions, 6);
        assert.equal(await registry.isRegistered(recoverySecond.target), true);
        assert.equal(await readFile(configPath, "utf8"), interruptedJson);
        await assert.rejects(readFile(`${configPath}.lock`), { code: "ENOENT" });

        const saved = await readFile(configPath, "utf8");
        const baseline = submissions;
        for (const [changes, alternateEnv, response] of [
            [{}, {}, payload([token(first)], 56)],
            [{}, {}, payload([token(lowPrecision)])],
            [{}, {}, payload([{ ...TOKEN, token_address: Wallet.createRandom().address }])],
            [{ chainId: 56 }, {}, payload([token(first)], 56)],
            [{}, { KEY: Wallet.createRandom().privateKey }, payload([token(first)])],
            [{ assetRegistry: Wallet.createRandom().address }, {}, payload([token(first)])]
        ]) {
            const candidate = { ...JSON.parse(saved), ...changes };
            const before = `${JSON.stringify(candidate, null, 2)}\n`;
            await writeFile(configPath, before);
            apiPayload = response;
            await assert.rejects(runRegistration(configPath, { ...env, ...alternateEnv }));
            assert.equal(await readFile(configPath, "utf8"), before);
            assert.equal(submissions, baseline);
        }
        await assert.rejects(manageConfiguredAssets(normalizeRegistrationConfig({
            ...config, assets: [lowPrecision.target]
        }, env)), /decimals/i);
        assert.equal(submissions, baseline);

        const manualAsset = Wallet.createRandom().address;
        await (await registry.registerAssets([manualAsset])).wait();
        const manual = { ...config, operation: "unregister", assets: [first.target, manualAsset] };
        await writeFile(configPath, `${JSON.stringify(manual, null, 2)}\n`);
        const apiCallsBeforeUnregister = apiCalls;
        const removed = await runUnregisterAssets(configPath, { ...env, API: undefined });
        assert.equal(removed.changed, 2);
        assert.equal(await registry.isRegistered(first.target), false);
        assert.equal(await registry.isRegistered(manualAsset), false);
        assert.equal(await registry.isRegistered(second.target), true);
        assert.equal(apiCalls, apiCallsBeforeUnregister);
        await assert.rejects(runRegistration(configPath, env), /register/);
        assert.equal(apiCalls, apiCallsBeforeUnregister);
        await writeFile(configPath, saved);
        await assert.rejects(runUnregisterAssets(configPath, env), /unregister/);
        assert.equal(apiCalls, apiCallsBeforeUnregister);
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        await node?.provider.destroy(); await stopNode(node?.child);
        await rm(directory, { recursive: true, force: true });
        for (const [key, value] of Object.entries(bypass)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});
