import assert from "node:assert/strict";
import test from "node:test";
import {
  assertAddress,
  assertBlock,
  fromDeployment,
  normalizeConfig
} from "../scripts/render-manifest.mjs";

const ADDRESS = {
  registry: "0x0000000000000000000000000000000000000001",
  core: "0x0000000000000000000000000000000000000002",
  factory: "0x0000000000000000000000000000000000000003",
  poolManager: "0x0000000000000000000000000000000000000004"
};

function deployment(overrides = {}) {
  return {
    schemaVersion: 2,
    status: "complete",
    chainId: 56,
    configuration: { poolManager: ADDRESS.poolManager },
    contracts: {
      assetRegistry: { address: ADDRESS.registry, deployedAtBlock: 10 },
      cookCore: { address: ADDRESS.core, deployedAtBlock: 20 },
      cookFactory: { address: ADDRESS.factory, deployedAtBlock: 30 }
    },
    verification: {
      chainIdMatched: true,
      poolManagerRuntimeMatched: true,
      assetRegistryHasCode: true,
      assetRegistryAdminMatched: true,
      immutableBindingsMatched: true,
      hookPermissionsMatched: true
    },
    ...overrides
  };
}

test("normalizes a shared start block and optimizes PoolManager to Factory", () => {
  assert.deepEqual(
    normalizeConfig({ startBlock: 12, factoryStartBlock: 30 }),
    {
      startBlock: 12,
      factoryStartBlock: 30,
      coreStartBlock: 12,
      registryStartBlock: 12,
      poolManagerStartBlock: 30
    }
  );
});

test("extracts addresses and per-source blocks from a verified report", () => {
  assert.deepEqual(fromDeployment(deployment(), "bsc"), {
    network: "bsc",
    factory: ADDRESS.factory,
    core: ADDRESS.core,
    assetRegistry: ADDRESS.registry,
    poolManager: ADDRESS.poolManager,
    factoryStartBlock: 30,
    coreStartBlock: 20,
    registryStartBlock: 10,
    poolManagerStartBlock: 30
  });
});

test("rejects an unverified or wrong-chain deployment report", () => {
  assert.throws(
    () => fromDeployment(deployment({ verification: undefined }), "bsc"),
    /no verification record/
  );
  assert.throws(() => fromDeployment(deployment(), "sepolia"), /does not match sepolia/);
});

test("rejects zero addresses and invalid blocks", () => {
  assert.throws(
    () => assertAddress("0x0000000000000000000000000000000000000000", "factory"),
    /non-zero EVM address/
  );
  assert.throws(() => assertBlock(-1, "factoryStartBlock"), /non-negative safe integer/);
});
