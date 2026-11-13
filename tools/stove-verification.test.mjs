import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Interface, getCreateAddress, keccak256 } from "ethers";

import { loadStoveVerificationConfig, verifyStoveDeployment } from "../script/verify-stove.mjs";
import { STOVE_RELEASE_CHECKS } from "./stove-gateway.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROUTER = "0x0000000000000000000000000000000000000001";
const ASSET = "0x0000000000000000000000000000000000000002";
const DEPLOYER = "0x0000000000000000000000000000000000000003";
const OWNER = "0x0000000000000000000000000000000000000004";
const SECOND_ASSET = "0x0000000000000000000000000000000000000005";
const GATEWAY = getCreateAddress({ from: DEPLOYER, nonce: 0 });
const TRANSACTION_HASH = keccak256("0x01");
const GATEWAY_CODE = "0x6004";
const ENVIRONMENT = { MAINNET_RPC_URL: "https://rpc.invalid.example" };
const ABI = new Interface([
    "function stoveRouter() view returns (address)",
    "function owner() view returns (address)",
    "function paused() view returns (bool)",
    "function isSupportedAsset(address) view returns (bool)"
]);

async function fixture(t) {
    const directory = await mkdtemp(path.join(ROOT, "deployments/stove-verification-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await Promise.all([mkdir(path.join(directory, "acceptance")), mkdir(path.join(directory, ".checkpoints"))]);
    const gateway = { enabled: true, router: ROUTER, initialAssetToken: ASSET, additionalAssetToken: SECOND_ASSET, owner: OWNER };
    const hashes = { routerCodeHash: keccak256("0x6000"), initialAssetTokenCodeHash: keccak256("0x6001"),
        additionalAssetTokenCodeHash: keccak256("0x6002") };
    const deployment = { schemaVersion: 2, chainId: 56, rpcUrlEnv: "MAINNET_RPC_URL",
        deployerPrivateKeyEnv: "UNAVAILABLE_DEPLOYER_KEY", output: path.relative(ROOT, path.join(directory, "deployment.json")),
        stoveGateway: gateway };
    const verification = { schemaVersion: 1, deploymentConfig: "../deployment.yaml", releaseGate: {
        ...Object.fromEntries(STOVE_RELEASE_CHECKS.map(key => [key, true])), evidencePath: "evidence.yaml"
    } };
    const report = { schemaVersion: 3, status: "complete", chainId: 56, deployer: DEPLOYER,
        configuration: { stoveGateway: gateway }, contracts: { stoveGateway: { address: GATEWAY, deployedAtBlock: 123 } } };
    const checkpoint = { schemaVersion: 3, status: "complete", config: { chainId: "56", deployer: DEPLOYER, stoveGateway: gateway },
        contracts: { stoveGateway: { status: "confirmed", address: GATEWAY, deployedAtBlock: 123,
            transactionHash: TRANSACTION_HASH, runtimeCodeHash: keccak256(GATEWAY_CODE) } } };
    const evidence = { chainId: 56, gateway: GATEWAY, deployer: DEPLOYER, deploymentNonce: 0,
        router: ROUTER, initialAssetToken: ASSET, additionalAssetToken: SECOND_ASSET, ...hashes,
        verifiedAt: "2026-10-27T00:00:00Z", checks: Object.fromEntries(STOVE_RELEASE_CHECKS.map(key =>
            [key, { verified: true, evidence: "Test fixture with a concrete independent acceptance record" }])) };
    const transaction = { hash: TRANSACTION_HASH, from: DEPLOYER, to: null, chainId: 56n, nonce: 0 };
    const receipt = { hash: TRANSACTION_HASH, status: 1, from: DEPLOYER, contractAddress: GATEWAY, blockNumber: 123 };
    const calls = [];
    const state = { network: 56n, code: GATEWAY_CODE, owner: OWNER, router: ROUTER, supported: true, paused: false };
    const provider = {
        getNetwork: async () => { calls.push("getNetwork"); return { chainId: state.network }; },
        getTransaction: async hash => { calls.push("getTransaction"); assert.equal(hash, TRANSACTION_HASH); return transaction; },
        getTransactionReceipt: async hash => { calls.push("getTransactionReceipt"); assert.equal(hash, TRANSACTION_HASH); return receipt; },
        getCode: async account => {
            calls.push("getCode");
            return new Map([[GATEWAY, state.code], [ROUTER, "0x6000"], [ASSET, "0x6001"], [SECOND_ASSET, "0x6002"]]).get(account) ?? "0x";
        },
        call: async request => {
            calls.push("call");
            assert.equal(await request.to, GATEWAY);
            const parsed = ABI.parseTransaction({ data: request.data });
            const value = { stoveRouter: state.router, owner: state.owner, paused: state.paused, isSupportedAsset: state.supported }[parsed.name];
            return ABI.encodeFunctionResult(parsed.fragment, [value]);
        },
        broadcastTransaction: () => assert.fail("Independent verification must not broadcast"),
        sendTransaction: () => assert.fail("Independent verification must not send transactions"),
        getSigner: () => assert.fail("Independent verification must not request a signer")
    };
    const files = { deployment: path.join(directory, "deployment.yaml"), verification: path.join(directory, "acceptance/verify.yaml"),
        report: path.join(directory, "deployment.json"), checkpoint: path.join(directory, ".checkpoints/deployment.json"),
        evidence: path.join(directory, "acceptance/evidence.yaml") };
    const save = () => Promise.all(Object.entries({ deployment, verification, report, checkpoint, evidence })
        .map(([key, value]) => writeFile(files[key], JSON.stringify(value))));
    await save();
    const verify = () => verifyStoveDeployment({ configPath: files.verification, environment: ENVIRONMENT, provider });
    return { deployment, verification, report, checkpoint, evidence, transaction, receipt, state, calls, files, save, verify };
}

test("loads relative acceptance paths without deployer or API secrets and verifies an actual nonce-zero deployment read-only", async t => {
    const setup = await fixture(t);
    const loaded = await loadStoveVerificationConfig(setup.files.verification, ENVIRONMENT);
    assert.equal(loaded.reportPath, setup.files.report);
    assert.equal(loaded.checkpointPath, setup.files.checkpoint);
    assert.equal(loaded.gateway.releaseGate.evidencePath, setup.files.evidence);
    assert.equal(loaded.rpcUrl, ENVIRONMENT.MAINNET_RPC_URL);
    assert.equal(Object.hasOwn(loaded, "privateKey"), false);
    const result = await setup.verify();
    assert.equal(result.status, "evidence-verified");
    assert.equal(result.gateway, GATEWAY);
    assert.equal(result.deployer, DEPLOYER);
    assert.equal(result.deploymentNonce, 0);
    assert.equal(result.owner, OWNER);
    assert.deepEqual(new Set(setup.calls), new Set(["getNetwork", "getTransaction", "getTransactionReceipt", "getCode", "call"]));
    setup.state.paused = true;
    assert.equal((await setup.verify()).paused, true, "Read-only acceptance reports pause state without changing it");
});

test("requires completed schema-3 mainnet records and every release check with substantive matching evidence", async t => {
    const setup = await fixture(t);
    for (const record of [setup.report, setup.checkpoint]) {
        for (const [field, invalid] of [["schemaVersion", 2], ["status", "in-progress"]]) {
            const original = record[field];
            record[field] = invalid;
            await setup.save();
            await assert.rejects(setup.verify, /complete.*schema 3|complete mainnet/);
            record[field] = original;
        }
    }
    for (const key of STOVE_RELEASE_CHECKS) {
        setup.verification.releaseGate[key] = false;
        await setup.save();
        await assert.rejects(setup.verify, new RegExp(key));
        delete setup.verification.releaseGate[key];
        await setup.save();
        await assert.rejects(setup.verify, new RegExp(key));
        setup.verification.releaseGate[key] = true;
        const check = setup.evidence.checks[key];
        delete setup.evidence.checks[key];
        await setup.save();
        await assert.rejects(setup.verify, new RegExp(key));
        setup.evidence.checks[key] = { ...check, verified: false };
        await setup.save();
        await assert.rejects(setup.verify, new RegExp(key));
        setup.evidence.checks[key] = check;
    }
    setup.evidence.checks.routerPullsGatewayInput.evidence = "checked";
    await setup.save();
    await assert.rejects(setup.verify, /Missing substantive Stove evidence/);
    setup.evidence.checks.routerPullsGatewayInput.evidence = "Test fixture with a concrete independent acceptance record";
    for (const [field, invalid] of [["gateway", OWNER], ["deployer", OWNER], ["deploymentNonce", 1],
        ["routerCodeHash", keccak256("0x6003")]]) {
        const original = setup.evidence[field];
        setup.evidence[field] = invalid;
        await setup.save();
        await assert.rejects(setup.verify, new RegExp(field));
        setup.evidence[field] = original;
    }
});

test("rejects a mismatched creation transaction or receipt rather than accepting a supplied Gateway address", async t => {
    const setup = await fixture(t);
    for (const [record, field, invalid] of [
        [setup.transaction, "to", ROUTER], [setup.transaction, "chainId", 97n],
        [setup.transaction, "from", OWNER], [setup.transaction, "hash", keccak256("0x02")],
        [setup.transaction, "nonce", 1], [setup.receipt, "from", OWNER],
        [setup.receipt, "contractAddress", OWNER], [setup.receipt, "blockNumber", 124],
        [setup.receipt, "status", 0], [setup.receipt, "hash", keccak256("0x02")]
    ]) {
        const original = record[field];
        record[field] = invalid;
        await assert.rejects(setup.verify, /deployment transaction.*invalid|deployment transaction identity mismatch/);
        record[field] = original;
    }
});

test("rejects wrong-chain RPC, missing or changed Gateway code, and changed deployment/current bindings", async t => {
    const setup = await fixture(t);
    for (const [field, invalid, message] of [
        ["network", 97n, /RPC must return chain ID 56/],
        ["code", "0x", /runtime code/], ["code", "0x6005", /runtime code/],
        ["owner", DEPLOYER, /current owner\/router\/asset bindings/],
        ["router", OWNER, /current owner\/router\/asset bindings/],
        ["supported", false, /current owner\/router\/asset bindings/]
    ]) {
        const original = setup.state[field];
        setup.state[field] = invalid;
        await assert.rejects(setup.verify, message);
        setup.state[field] = original;
    }
    const original = setup.report.contracts.stoveGateway.address;
    setup.report.contracts.stoveGateway.address = OWNER;
    await setup.save();
    await assert.rejects(setup.verify, /report\/checkpoint address mismatch/);
    setup.report.contracts.stoveGateway.address = original;
    setup.report.configuration.stoveGateway = { ...setup.report.configuration.stoveGateway, owner: DEPLOYER };
    await setup.save();
    await assert.rejects(setup.verify, /config\/report\/checkpoint binding mismatch/);
});
