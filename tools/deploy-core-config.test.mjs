import assert from "node:assert/strict";
import test from "node:test";
import { MaxUint256, formatEther, getAddress } from "ethers";

import {
    normalizeDeploymentConfig,
    readDeploymentConfig
} from "../script/deploy-core.mjs";

const TEST_KEY = `0x${"11".repeat(32)}`;

test("normalizes the one-chain YAML without exposing RPC or deployer secrets", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const selected = normalizeDeploymentConfig(raw, {
        BSC_TESTNET_RPC_URL: "https://rpc.invalid.example",
        COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    });

    assert.equal(selected.publicConfig.chainId, 97);
    assert.equal(raw.schemaVersion, 2);
    assert.equal(
        selected.deployConfig.issuanceFeeRecipient,
        selected.publicConfig.initialization.issuanceFeeRecipient
    );
    assert.equal(
        selected.deployConfig.tradeFeeRecipient,
        selected.publicConfig.initialization.tradeFeeRecipient
    );
    assert.notEqual(selected.deployConfig.issuanceFeeRecipient, selected.deployConfig.tradeFeeRecipient);
    assert.equal(selected.publicConfig.initialization.nativeIssuanceFee, "0.01");
    assert.equal(
        selected.publicConfig.initialization.nativeIssuanceFeeWei,
        "10000000000000000"
    );
    assert.equal(selected.deployConfig.deployTestAssets, false);
    assert.equal(selected.deployConfig.deployAssetRegistry, true);
    assert.equal(selected.deployConfig.assetRegistry, null);
    assert.equal(selected.deployConfig.stoveGateway.enabled, true, "make deploy-core must include the Gateway by default");
    assert.deepEqual(selected.publicConfig.stoveGateway, {
        enabled: true,
        router: selected.deployConfig.stoveGateway.router,
        initialAssetToken: selected.deployConfig.stoveGateway.initialAssetToken,
        ...(raw.stoveGateway.additionalAssetToken == null ? {} : {
            additionalAssetToken: getAddress(raw.stoveGateway.additionalAssetToken)
        }),
        owner: selected.deployConfig.stoveGateway.owner
    });
    assert.equal(selected.deployConfig.privateKey, TEST_KEY);
    assert.equal(
        selected.checkpoint,
        "deployments/core/.checkpoints/deployment.json"
    );
    assert.equal(selected.report, "deployments/core/deployment.json");
    const serializedPublicConfig = JSON.stringify(selected.publicConfig);
    assert.doesNotMatch(serializedPublicConfig, /rpc\.invalid/);
    assert.ok(!serializedPublicConfig.includes(TEST_KEY));
});

test("deployment YAML passes the optional additional asset into public and deployment configuration", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const additionalAssetToken = "0x00000000000000000000000000000000000000AB";
    const selected = normalizeDeploymentConfig({ ...raw,
        stoveGateway: { ...raw.stoveGateway, additionalAssetToken } }, {
        BSC_TESTNET_RPC_URL: "https://rpc.invalid.example", COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    });
    assert.equal(selected.deployConfig.stoveGateway.additionalAssetToken, getAddress(additionalAssetToken));
    assert.equal(selected.publicConfig.stoveGateway.additionalAssetToken, getAddress(additionalAssetToken));
    const withoutSecond = { ...raw, stoveGateway: { ...raw.stoveGateway } };
    delete withoutSecond.stoveGateway.additionalAssetToken;
    const legacy = normalizeDeploymentConfig(withoutSecond, {
        BSC_TESTNET_RPC_URL: "https://rpc.invalid.example", COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    });
    assert.equal(Object.hasOwn(legacy.deployConfig.stoveGateway, "additionalAssetToken"), false);
    assert.equal(Object.hasOwn(legacy.publicConfig.stoveGateway, "additionalAssetToken"), false);
});

test("the YAML contains exactly one explicit network configuration", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    assert.equal(raw.network, undefined);
    assert.equal(raw.chainId, 97);
    assert.equal(raw.networks, undefined);
});

test("rejects missing secrets before deployment", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    assert.throws(
        () => normalizeDeploymentConfig(raw, {}),
        /COOK_DEPLOYER_PRIVATE_KEY must be a non-empty string/
    );
});

test("YAML issuance fees inherit the shared uint256 validation", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const environment = {
        BSC_TESTNET_RPC_URL: "https://rpc.invalid.example",
        COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    };
    const boundary = structuredClone(raw);
    boundary.initialization.nativeIssuanceFee = formatEther(MaxUint256);
    assert.equal(normalizeDeploymentConfig(boundary, environment).deployConfig.nativeIssuanceFee, MaxUint256);
    boundary.initialization.nativeIssuanceFee = formatEther(MaxUint256 + 1n);
    assert.throws(
        () => normalizeDeploymentConfig(boundary, environment),
        /nativeIssuanceFee must fit uint256/
    );
});

test("allows shared recipients and rejects invalid or obsolete fee configuration", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const environment = {
        BSC_TESTNET_RPC_URL: "https://rpc.invalid.example",
        COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    };
    const shared = structuredClone(raw);
    shared.initialization.tradeFeeRecipient = shared.initialization.issuanceFeeRecipient;
    const selected = normalizeDeploymentConfig(shared, environment);
    assert.equal(selected.deployConfig.issuanceFeeRecipient, selected.deployConfig.tradeFeeRecipient);
    assert.throws(
        () => normalizeDeploymentConfig({ ...raw, schemaVersion: 1 }, environment),
        /unsupported config schema 1; expected 2/
    );
    for (const field of ["issuanceFeeRecipient", "tradeFeeRecipient"]) {
        const invalid = structuredClone(raw);
        invalid.initialization[field] = "0x0000000000000000000000000000000000000000";
        assert.throws(() => normalizeDeploymentConfig(invalid, environment), new RegExp(`${field} cannot be zero`));
        delete invalid.initialization[field];
        assert.throws(() => normalizeDeploymentConfig(invalid, environment), new RegExp(`${field} must be a non-empty string`));
    }
    const obsolete = structuredClone(raw);
    obsolete.initialization.platformBeneficiary = raw.initialization.issuanceFeeRecipient;
    assert.throws(() => normalizeDeploymentConfig(obsolete, environment), /configure issuanceFeeRecipient and tradeFeeRecipient independently/);
});


test("mainnet deployment ignores omitted or unfinished release evidence", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const environment = { BSC_RPC_URL: "https://rpc.invalid.example", COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY };
    const mainnet = { ...raw, chainId: 56, rpcUrlEnv: "BSC_RPC_URL",
        stoveGateway: { ...raw.stoveGateway } };
    delete mainnet.stoveGateway.releaseGate;
    const withoutEvidence = normalizeDeploymentConfig(mainnet, environment);
    assert.equal(withoutEvidence.deployConfig.chainId, 56n);
    assert.equal(withoutEvidence.deployConfig.stoveGateway.enabled, true);
    const unfinished = normalizeDeploymentConfig({ ...mainnet, stoveGateway: { ...mainnet.stoveGateway,
        releaseGate: { routerPullsGatewayInput: false, evidencePath: "missing.yaml" } } }, environment);
    assert.deepEqual(unfinished.deployConfig.stoveGateway, withoutEvidence.deployConfig.stoveGateway);
    assert.deepEqual(unfinished.publicConfig, withoutEvidence.publicConfig);
    assert.equal(Object.hasOwn(unfinished.deployConfig.stoveGateway, "releaseGate"), false);
});
