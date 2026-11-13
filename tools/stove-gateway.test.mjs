import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ContractFactory, Wallet, keccak256 } from "ethers";

import { normalizeDeploymentConfig, readDeploymentConfig } from "../script/deploy-core.mjs";
import { loadOrCreateState } from "./deploy-cook.mjs";
import {
    STOVE_RELEASE_CHECKS, ensureStoveGateway, normalizeStoveGateway, preflightStoveGateway, stoveGatewayIdentity, validateStoveEvidence
} from "./stove-gateway.mjs";

const ROUTER = "0x0000000000000000000000000000000000000001";
const ASSET = "0x0000000000000000000000000000000000000002";
const SECOND_ASSET = "0x0000000000000000000000000000000000000005";
const OWNER = "0x0000000000000000000000000000000000000003";
const GATEWAY = "0x0000000000000000000000000000000000000004";
const GATEWAY_CONFIG = { enabled: true, router: ROUTER, initialAssetToken: ASSET, owner: OWNER };
const ENV = { BSC_TESTNET_RPC_URL: "https://example.invalid", COOK_DEPLOYER_PRIVATE_KEY: `0x${"11".repeat(32)}` };

test("gateway is opt-in and validates every independent binding", () => {
    assert.equal(normalizeStoveGateway(undefined), null);
    assert.equal(normalizeStoveGateway({ enabled: false }), null);
    assert.deepEqual(normalizeStoveGateway(GATEWAY_CONFIG), GATEWAY_CONFIG);
    assert.throws(() => normalizeStoveGateway({ enabled: "false" }), /must be a boolean/);
    for (const field of ["router", "initialAssetToken", "owner"]) {
        assert.throws(() => normalizeStoveGateway({ ...GATEWAY_CONFIG, [field]: undefined }), /must be an EVM address/);
        assert.throws(() => normalizeStoveGateway({ ...GATEWAY_CONFIG, [field]: `0x${"0".repeat(40)}` }), /cannot be zero/);
    }
    assert.throws(() => normalizeStoveGateway({ ...GATEWAY_CONFIG, initialAssetToken: ROUTER }), /must differ/);
    for (const legacy of [{ assetToken: ASSET }, { assetTokens: [ASSET, SECOND_ASSET] }]) {
        assert.throws(() => normalizeStoveGateway({ ...GATEWAY_CONFIG, ...legacy }), /initialAssetToken/);
    }
});

test("optional second asset has its own validated identity and preserves the legacy shape when omitted", () => {
    const config = { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET };
    assert.deepEqual(normalizeStoveGateway(config), config);
    assert.deepEqual(stoveGatewayIdentity(config), { stoveGateway: config });
    assert.deepEqual(stoveGatewayIdentity(GATEWAY_CONFIG), { stoveGateway: GATEWAY_CONFIG });
    assert.deepEqual(normalizeStoveGateway({ ...GATEWAY_CONFIG, additionalAssetToken: null }), GATEWAY_CONFIG);
    for (const additionalAssetToken of ["invalid", `0x${"0".repeat(40)}`, ASSET, ROUTER]) {
        assert.throws(() => normalizeStoveGateway({ ...GATEWAY_CONFIG, additionalAssetToken }), /additionalAssetToken|differ|zero/);
    }
});

test("YAML gateway configuration reaches shared deployment without changing core inputs", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const original = normalizeDeploymentConfig(raw, ENV);
    const enabled = normalizeDeploymentConfig({ ...raw, stoveGateway: GATEWAY_CONFIG }, ENV);
    assert.deepEqual(enabled.deployConfig.stoveGateway, GATEWAY_CONFIG);
    assert.deepEqual(enabled.publicConfig.stoveGateway, GATEWAY_CONFIG);
    assert.deepEqual(enabled.publicConfig.initialization, original.publicConfig.initialization);
    assert.equal(enabled.deployConfig.poolManager, original.deployConfig.poolManager);
    assert.equal(enabled.checkpoint, original.checkpoint);
    const withSecond = normalizeDeploymentConfig({ ...raw, stoveGateway: { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET } }, ENV);
    assert.equal(withSecond.deployConfig.stoveGateway.additionalAssetToken, SECOND_ASSET);
    assert.equal(withSecond.publicConfig.stoveGateway.additionalAssetToken, SECOND_ASSET);
    assert.deepEqual(withSecond.publicConfig.initialization, original.publicConfig.initialization);
});

test("legacy core checkpoint accepts an appended gateway but rejects changes to any prior binding", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-stove-checkpoint-"));
    try {
        const { raw } = await readDeploymentConfig("deploy/config.yaml");
        const base = normalizeDeploymentConfig({ ...raw, stoveGateway: { enabled: false } }, ENV).deployConfig;
        base.output = path.join(directory, "checkpoint.json");
        const { state } = await loadOrCreateState(base, OWNER);
        state.status = "complete";
        state.contracts.core = { address: ROUTER };
        await writeFile(base.output, JSON.stringify(state));
        const appended = { ...base, stoveGateway: GATEWAY_CONFIG };
        const loaded = await loadOrCreateState(appended, OWNER);
        assert.deepEqual(loaded.state.contracts, state.contracts);
        assert.deepEqual(loaded.state.config.stoveGateway, GATEWAY_CONFIG);
        assert.notEqual(loaded.state.configFingerprint, state.configFingerprint);
        await assert.rejects(() => loadOrCreateState({ ...appended, poolManager: ASSET }, OWNER), /different configuration/);
        await writeFile(base.output, JSON.stringify(loaded.state));
        const resumed = await loadOrCreateState(appended, OWNER);
        assert.equal(resumed.state.configFingerprint, loaded.state.configFingerprint);
        await assert.rejects(() => loadOrCreateState({ ...appended, stoveGateway: { ...GATEWAY_CONFIG, owner: ASSET } }, OWNER), /different configuration/);
        await assert.rejects(() => loadOrCreateState({ ...appended, stoveGateway: { ...GATEWAY_CONFIG, initialAssetToken: SECOND_ASSET } }, OWNER), /different configuration/);
        await assert.rejects(() => loadOrCreateState({ ...appended, stoveGateway: { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET } }, OWNER), /different configuration/);
        await assert.rejects(() => loadOrCreateState(base, OWNER), /different configuration/);
        const withSecond = { ...appended, output: path.join(directory, "second-asset.json"),
            stoveGateway: { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET } };
        const second = await loadOrCreateState(withSecond, OWNER);
        await writeFile(withSecond.output, JSON.stringify(second.state));
        assert.equal((await loadOrCreateState(withSecond, OWNER)).state.configFingerprint, second.state.configFingerprint);
        await assert.rejects(() => loadOrCreateState({ ...withSecond, stoveGateway: GATEWAY_CONFIG }, OWNER), /different configuration/);
        await assert.rejects(() => loadOrCreateState({ ...withSecond,
            stoveGateway: { ...withSecond.stoveGateway, additionalAssetToken: OWNER } }, OWNER), /different configuration/);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("preflight rejects missing Router/asset code", async () => {
    for (const missing of [ROUTER, ASSET]) {
        await assert.rejects(() => preflightStoveGateway(GATEWAY_CONFIG, {
            getCode: async (account) => account === missing ? "0x" : "0x6000"
        }), /has no deployed code/);
    }
    assert.deepEqual(await preflightStoveGateway(GATEWAY_CONFIG, { getCode: async () => "0x6000" }), {
        routerCodeHash: keccak256("0x6000"), initialAssetTokenCodeHash: keccak256("0x6000")
    });
    const withSecond = { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET };
    await assert.rejects(() => preflightStoveGateway(withSecond, {
        getCode: async account => account === SECOND_ASSET ? "0x" : "0x6000"
    }), /additionalAssetToken.*no deployed code|additional.*no deployed code/i);
    assert.deepEqual(await preflightStoveGateway(withSecond, {
        getCode: async account => account === SECOND_ASSET ? "0x6001" : "0x6000"
    }), {
        routerCodeHash: keccak256("0x6000"), initialAssetTokenCodeHash: keccak256("0x6000"),
        additionalAssetTokenCodeHash: keccak256("0x6001")
    });
});

test("mainnet evidence binds the additional asset address and runtime hash", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-stove-second-evidence-"));
    try {
        const releaseGate = { ...Object.fromEntries(STOVE_RELEASE_CHECKS.map(key => [key, true])),
            evidencePath: path.join(directory, "evidence.json") };
        const config = { ...GATEWAY_CONFIG, additionalAssetToken: SECOND_ASSET, releaseGate };
        const hashes = { routerCodeHash: keccak256("0x6000"), initialAssetTokenCodeHash: keccak256("0x6001"),
            additionalAssetTokenCodeHash: keccak256("0x6002") };
        const expected = { gateway: GATEWAY, deployer: OWNER, nonce: 42 };
        const evidence = { chainId: 56, gateway: GATEWAY, deployer: OWNER, deploymentNonce: 42,
            router: ROUTER, initialAssetToken: ASSET, additionalAssetToken: SECOND_ASSET, ...hashes,
            verifiedAt: "2026-10-15T00:00:00Z", checks: Object.fromEntries(STOVE_RELEASE_CHECKS.map(key =>
                [key, { verified: true, evidence: "Fixture independently verifying this release check" }])) };
        await writeFile(releaseGate.evidencePath, JSON.stringify(evidence));
        await validateStoveEvidence(config, 56n, hashes, expected);
        for (const changes of [{ additionalAssetToken: ASSET }, { additionalAssetToken: undefined },
            { additionalAssetTokenCodeHash: hashes.initialAssetTokenCodeHash }, { additionalAssetTokenCodeHash: undefined }]) {
            await writeFile(releaseGate.evidencePath, JSON.stringify({ ...evidence, ...changes }));
            await assert.rejects(() => validateStoveEvidence(config, 56n, hashes, expected), /additionalAssetToken/);
        }
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("gateway confirmation wait does not reuse the HTTP request timeout", async () => {
    const artifact = { abi: ["constructor(address,address,address)"], bytecode: { object: "0x6000" } };
    const transaction = await new ContractFactory(artifact.abi, artifact.bytecode.object)
        .getDeployTransaction(ROUTER, ASSET, OWNER);
    const transactionHash = keccak256("0x01");
    const context = {
        config: {
            privateKey: ENV.COOK_DEPLOYER_PRIVATE_KEY, stoveGateway: GATEWAY_CONFIG,
            confirmations: 2, rpcTimeoutMs: 1
        },
        state: { contracts: { stoveGateway: {
            address: GATEWAY, creationCodeHash: keccak256(transaction.data), transactionHash, status: "submitted"
        } } },
        provider: { waitForTransaction: async (...args) => {
            assert.deepEqual(args, [transactionHash, 2]);
            return null;
        } }
    };
    await assert.rejects(() => ensureStoveGateway(context, artifact, async () => {}), /Stove deployment not confirmed/);
});

test("BSC production retains all original release checks and exact deployment evidence", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-stove-evidence-"));
    try {
        const releaseGate = Object.fromEntries(STOVE_RELEASE_CHECKS.map((key) => [key, true]));
        releaseGate.evidencePath = path.join(directory, "evidence.yaml");
        const config = { ...GATEWAY_CONFIG, releaseGate };
        const hashes = { routerCodeHash: keccak256("0x6000"), initialAssetTokenCodeHash: keccak256("0x6001") };
        const expected = { gateway: GATEWAY, deployer: OWNER, nonce: 42 };
        const evidence = {
            chainId: 56, gateway: GATEWAY, deployer: OWNER, deploymentNonce: 42,
            router: ROUTER, initialAssetToken: ASSET, ...hashes, verifiedAt: "2026-10-15T00:00:00Z",
            checks: Object.fromEntries(STOVE_RELEASE_CHECKS.map((key) => [key, { verified: true, evidence: "Fixture covering this required release check" }]))
        };
        await writeFile(releaseGate.evidencePath, JSON.stringify(evidence));
        await validateStoveEvidence(config, 56n, hashes, expected);
        for (const key of STOVE_RELEASE_CHECKS) {
            await assert.rejects(() => validateStoveEvidence({ ...config,
                releaseGate: { ...releaseGate, [key]: false } }, 56n, hashes, expected), new RegExp(key));
        }
        for (const evidencePath of [undefined, "", "   "]) {
            await assert.rejects(() => validateStoveEvidence({ ...config,
                releaseGate: { ...releaseGate, evidencePath } }, 56n, hashes, expected), /requires evidencePath/);
        }
        await assert.rejects(() => validateStoveEvidence(config, 56n, hashes), /deployment nonce/);
        for (const nonce of [undefined, null, -1, 0.1, Number.MAX_SAFE_INTEGER + 1, "42"]) {
            await assert.rejects(() => validateStoveEvidence(config, 56n, hashes, { ...expected, nonce }), /deployment nonce/);
        }
        await writeFile(releaseGate.evidencePath, JSON.stringify({ ...evidence, deploymentNonce: 0 }));
        await validateStoveEvidence(config, 56n, hashes, { ...expected, nonce: 0 });
        for (const [key, value] of Object.entries({ chainId: 97, gateway: ROUTER, deployer: ASSET, deploymentNonce: 43, router: ASSET,
            initialAssetToken: SECOND_ASSET, routerCodeHash: hashes.initialAssetTokenCodeHash,
            initialAssetTokenCodeHash: hashes.routerCodeHash, verifiedAt: "invalid", checks: {} })) {
            await writeFile(releaseGate.evidencePath, JSON.stringify({ ...evidence, [key]: value }));
            await assert.rejects(() => validateStoveEvidence(config, 56n, hashes, expected), /Stove/);
        }
        for (const initialAssetToken of [undefined, `0x${"0".repeat(40)}`]) {
            await writeFile(releaseGate.evidencePath, JSON.stringify({ ...evidence, initialAssetToken }));
            await assert.rejects(() => validateStoveEvidence(config, 56n, hashes, expected), /initialAssetToken/);
        }
    } finally { await rm(directory, { recursive: true, force: true }); }
});


test("mainnet Gateway broadcasts without release evidence and still checks nonce before broadcast", async (t) => {
    const artifact = { abi: ["constructor(address,address,address)"], bytecode: { object: "0x6000" } };
    t.mock.method(Wallet.prototype, "populateTransaction", async transaction => ({
        ...transaction, chainId: 56n, type: 0, gasLimit: 100000n, gasPrice: 1n, value: 0n
    }));
    for (const nonceChanges of [false, true]) {
        let nonceReads = 0;
        let codeReads = 0;
        let broadcasts = 0;
        const context = {
            config: { privateKey: ENV.COOK_DEPLOYER_PRIVATE_KEY, chainId: 56n,
                stoveGateway: GATEWAY_CONFIG, confirmations: 2 },
            state: { contracts: {}, transactions: [] },
            provider: {
                getTransactionCount: async () => ++nonceReads === 3 && nonceChanges ? 1 : 0,
                getCode: async () => { codeReads += 1; return "0x6000"; },
                broadcastTransaction: async () => { broadcasts += 1; },
                waitForTransaction: async () => null
            }
        };
        await assert.rejects(() => ensureStoveGateway(context, artifact, async () => {}),
            nonceChanges ? /deployment nonce changed/ : /Stove deployment not confirmed/);
        assert.equal(nonceReads, 3, "Nonce is checked before signing and broadcasting");
        assert.equal(codeReads, 4, "Router and asset code are checked before signing and broadcasting");
        assert.equal(broadcasts, nonceChanges ? 0 : 1);
        assert.equal(Boolean(context.state.contracts.stoveGateway), !nonceChanges);
    }
});
