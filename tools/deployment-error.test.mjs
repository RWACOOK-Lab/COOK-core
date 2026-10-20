import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Wallet, makeError } from "ethers";
import { stringify } from "yaml";

import { deploymentErrorSummary } from "./deployment-error.mjs";

// Public Anvil development key; these tests never read .env or broadcast.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

test("summarizes ethers broadcast errors without persisting the signed transaction", async () => {
    const signed = await new Wallet(TEST_KEY).signTransaction({
        chainId: 97, nonce: 0, gasPrice: 1, gasLimit: 21_000,
        to: `0x${"22".repeat(20)}`, value: 1
    });
    const error = makeError("could not coalesce error", "UNKNOWN_ERROR", {
        error: { code: -32000, message: "rejected transaction" },
        payload: { jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [signed] }
    });
    assert.ok(error.message.includes(signed));
    const summary = deploymentErrorSummary(error, {});
    assert.deepEqual(summary, { message: "could not coalesce error", code: "UNKNOWN_ERROR" });
    for (const output of [JSON.stringify({ result: summary }), `Deployment failed: ${summary.message}`]) {
        assert.ok(!output.includes(signed));
        assert.ok(!output.includes("eth_sendRawTransaction"));
        assert.ok(!output.includes("payload"));
        assert.ok(!output.includes("stack"));
    }
});

test("redacts plain errors containing environment secrets, credentials, URLs and long hex", () => {
    const secret = "opaque-dummy-secret";
    const endpoint = "https://user:password@rpc.invalid/v1/canary-token?key=canary";
    const raw = `0x${"ab".repeat(150)}`;
    const error = Object.assign(new Error(
        `Broadcast rejected: secret=${secret}; key=${TEST_KEY}; rpc=${endpoint}; alternate=http://other.invalid/token; raw=${raw}`
    ), { code: "HTTP_500" });
    const summary = deploymentErrorSummary(error, {
        COOK_DEPLOYER_PRIVATE_KEY: secret, BSC_TESTNET_RPC_URL: endpoint
    });
    assert.match(summary.message, /^Broadcast rejected:/);
    for (const value of [secret, TEST_KEY, endpoint, "password", "canary", "http://other.invalid/token", raw]) {
        assert.ok(!summary.message.includes(value), `must redact ${value}`);
    }
    assert.match(summary.message, /\[redacted URL\]/);
    assert.match(summary.message, /\[redacted hex\]/);
    assert.equal(summary.code, "HTTP_500");
    assert.ok(!Object.hasOwn(summary, "stack"));
});

test("preserves useful local errors while bounding messages and validating codes", () => {
    const environment = { COOK_DEPLOYER_PRIVATE_KEY: "", BSC_TESTNET_RPC_URL: "" };
    const message = "local fork must have chain ID 97";
    assert.deepEqual(deploymentErrorSummary(new Error(message), environment), { message });
    assert.deepEqual(deploymentErrorSummary(null, environment), { message: "Unknown deployment error" });
    assert.deepEqual(deploymentErrorSummary({ shortMessage: message, message: "ignored", code: "TIMEOUT" }, environment), {
        message, code: "TIMEOUT"
    });
    assert.equal(deploymentErrorSummary(new Error("x".repeat(2000)), environment).message.length, 1000);
    for (const code of ["bad code", "http://rpc.invalid/token", "x", "TIMEOUT\n", "X".repeat(65), 500]) {
        assert.deepEqual(deploymentErrorSummary({ message, code }, environment), { message });
    }
});

test("fork lifecycle fatal errors exit with safe evidence and logs", { timeout: 10_000 }, async (t) => {
    const signed = await new Wallet(TEST_KEY).signTransaction({
        chainId: 97, nonce: 0, gasPrice: 1, gasLimit: 21_000,
        to: `0x${"22".repeat(20)}`, value: 1
    });
    const endpoint = "https://user:password@rpc.invalid/fatal-test-secret";
    const methods = [];
    const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const payload = JSON.parse(body);
        const answer = ({ id, method }) => {
            methods.push(method);
            return { jsonrpc: "2.0", id, ...(method === "eth_chainId"
                ? { result: "0x61" }
                : { error: { code: -32000, message: `rejected ${signed} ${TEST_KEY} ${endpoint}` } }) };
        };
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(Array.isArray(payload) ? payload.map(answer) : answer(payload)));
    });
    t.after(() => { server.closeAllConnections(); server.close(); });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const directory = await mkdtemp(path.join(tmpdir(), "cook-fatal-error-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const manifestPath = path.join(directory, "uniswap-v4.json");
    const contracts = Object.fromEntries(
        ["poolManager", "permit2", "positionDescriptor", "positionManager", "stateView"].map((name, index) => [name, {
            status: "complete", address: `0x${String(index + 1).repeat(40)}`, runtimeCodeHash: `0x${"aa".repeat(32)}`
        }])
    );
    await writeFile(manifestPath, JSON.stringify({
        schemaVersion: 2, status: "complete", chainId: 97, contracts,
        poolManager: contracts.poolManager.address, poolManagerRuntimeHash: contracts.poolManager.runtimeCodeHash
    }));
    const configPath = path.join(directory, "config.yaml");
    await writeFile(configPath, stringify({
        schemaVersion: 2, chainId: 97, rpcUrlEnv: "BSC_TESTNET_RPC_URL", deployerPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
        confirmations: 2, rpcTimeoutMs: 30000, output: "deployments/core/test.json",
        v4: { poolManager: contracts.poolManager.address, poolManagerRuntimeHash: contracts.poolManager.runtimeCodeHash },
        initialization: { nativeIssuanceFee: "0.01", issuanceFeeRecipient: `0x${"66".repeat(20)}`, tradeFeeRecipient: `0x${"77".repeat(20)}` },
        stoveGateway: { enabled: true, router: `0x${"88".repeat(20)}`, initialAssetToken: `0x${"99".repeat(20)}`, owner: `0x${"aa".repeat(20)}` },
        forkTest: { uniswapDeployment: manifestPath, purchaseAssets: ["initial"] }
    }));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../script/fork-test-lifecycle.mjs", import.meta.url))], {
        env: {
            NO_PROXY: "*", no_proxy: "*", COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY, BSC_TESTNET_RPC_URL: endpoint,
            T02_RUN_DIR: directory, T02_DEPLOY_CONFIG: configPath,
            T02_LOCAL_RPC_URL: `http://127.0.0.1:${server.address().port}`,
            T02_DEPLOYMENT_OUTPUT: `deployments/fork-test/fatal-error-${process.pid}/deployment-manifest.json`, T02_FORK_BLOCK: "1"
        }
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const [exitCode, signal] = await once(child, "close");
    assert.equal(exitCode, 1, output);
    assert.equal(signal, null);
    const evidenceText = await readFile(path.join(directory, "evidence.json"), "utf8");
    const evidence = JSON.parse(evidenceText);
    assert.equal(evidence.result.status, "failed");
    assert.equal(evidence.result.code, "UNKNOWN_ERROR");
    assert.ok(!Object.hasOwn(evidence.result, "stack"));
    assert.ok(methods.includes("eth_blockNumber"));
    assert.ok(methods.every((method) => ["eth_chainId", "eth_blockNumber"].includes(method)));
    for (const value of [signed, TEST_KEY, endpoint]) {
        assert.ok(!output.includes(value));
        assert.ok(!evidenceText.includes(value));
    }
});
