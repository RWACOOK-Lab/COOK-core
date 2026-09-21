import assert from "node:assert/strict";
import test from "node:test";

import { normalizeRegistrationConfig } from "../script/register-stove-assets.mjs";

const KEY = `0x${"11".repeat(32)}`;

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
