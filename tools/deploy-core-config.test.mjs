import assert from "node:assert/strict";
import test from "node:test";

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
