import assert from "node:assert/strict";
import test from "node:test";
import { MaxUint256, formatEther } from "ethers";

import {
    normalizeDeploymentConfig,
    readDeploymentConfig
} from "../script/deploy-core.mjs";

const TEST_KEY = `0x${"11".repeat(32)}`;

test("normalizes the one-chain YAML without exposing RPC or deployer secrets", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    const selected = normalizeDeploymentConfig(raw, {
        SEPOLIA_RPC_URL: "https://rpc.invalid.example",
        COOK_DEPLOYER_PRIVATE_KEY: TEST_KEY
    });

    assert.equal(selected.publicConfig.chainId, 11_155_111);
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

test("the YAML contains exactly one explicit network configuration", async () => {
    const { raw } = await readDeploymentConfig("deploy/config.yaml");
    assert.equal(raw.network, undefined);
    assert.equal(raw.chainId, 11_155_111);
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
        SEPOLIA_RPC_URL: "https://rpc.invalid.example",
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
        SEPOLIA_RPC_URL: "https://rpc.invalid.example",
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
