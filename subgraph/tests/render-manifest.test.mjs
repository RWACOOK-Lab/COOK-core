import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  assertAddress,
  assertBlock,
  fromDeployment
} from "../scripts/render-manifest.mjs";

const ADDRESS = {
  registry: "0x0000000000000000000000000000000000000001",
  core: "0x0000000000000000000000000000000000000002",
  factory: "0x0000000000000000000000000000000000000003",
  poolManager: "0x0000000000000000000000000000000000000004"
};

function deployment(overrides = {}) {
  return {
    schemaVersion: 3,
    status: "complete",
    chainId: 56,
    configuration: { poolManager: ADDRESS.poolManager, issuanceFeeRecipient: ADDRESS.factory, tradeFeeRecipient: ADDRESS.core },
    currentFeeRecipients: { issuanceFeeRecipient: ADDRESS.factory, tradeFeeRecipient: ADDRESS.core },
    contracts: {
      assetRegistry: { address: ADDRESS.registry, admin: ADDRESS.registry, deployedAtBlock: 10 },
      cookCore: { address: ADDRESS.core, deployedAtBlock: 20 },
      cookFactory: { address: ADDRESS.factory, deployedAtBlock: 30 }
    },
    verification: {
      chainIdMatched: true,
      poolManagerRuntimeMatched: true,
      assetRegistryHasCode: true,
      assetRegistryAdminVerified: true,
      immutableBindingsMatched: true,
      feeRecipientsVerified: true,
      hookPermissionsMatched: true
    },
    ...overrides
  };
}

async function withTemporaryManifest(run) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "cook-manifest-options-"));
  const scripts = join(directory, "scripts");
  const script = join(scripts, "render-manifest.mjs");
  const production = join(directory, "subgraph.yaml");
  try {
    await mkdir(scripts);
    await copyFile(new URL("../scripts/render-manifest.mjs", import.meta.url), script);
    await copyFile(new URL("../subgraph.template.yaml", import.meta.url), join(directory, "subgraph.template.yaml"));
    await writeFile(production, "production sentinel\n");
    await run(directory, async (args) => {
      const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
      assert.ok((await readFile(production, "utf8")) === "production sentinel\n", "deployment manifest changed");
      return result;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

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
  const invalidRecipients = deployment();
  invalidRecipients.verification.feeRecipientsVerified = false;
  assert.throws(() => fromDeployment(invalidRecipients, "bsc"), /feeRecipientsVerified/);
});

test("requires a supported network for deployment reports", () => {
  assert.throws(() => fromDeployment(deployment()), /--network is required/);
  for (const network of ["mainnet", "bcs", "constructor"]) {
    assert.throws(() => fromDeployment(deployment(), network), /--network must be sepolia or bsc/);
  }
});

test("rejects zero addresses and invalid blocks", () => {
  assert.throws(
    () => assertAddress("0x0000000000000000000000000000000000000000", "factory"),
    /non-zero EVM address/
  );
  assert.throws(() => assertBlock(-1, "factoryStartBlock"), /non-negative safe integer/);
});

test("rejects obsolete schema and configuration fields", () => {
  assert.throws(() => fromDeployment(deployment({ schemaVersion: 2 }), "bsc"), /schemaVersion 3/);
  assert.throws(() => fromDeployment(deployment({ configuration: undefined, config: { poolManager: ADDRESS.poolManager } }), "bsc"), /configuration.issuanceFeeRecipient/);
  assert.throws(() => fromDeployment(deployment({ contracts: { factory: { address: ADDRESS.factory, deployedAtBlock: 30 } } }), "bsc"), /contract addresses/);
  assert.throws(() => fromDeployment(deployment({ configuration: { poolManager: ADDRESS.poolManager, issuanceFeeRecipient: ADDRESS.factory } }), "bsc"), /configuration.tradeFeeRecipient/);
});

test("accepts one recipient for both fee types", () => {
  const report = deployment();
  report.configuration.tradeFeeRecipient = report.configuration.issuanceFeeRecipient;
  assert.equal(fromDeployment(report, "bsc").factory, ADDRESS.factory);
});

test("accepts verified rotations and rejects missing current recipients", () => {
  const report = deployment();
  report.currentFeeRecipients.issuanceFeeRecipient = ADDRESS.registry;
  report.currentFeeRecipients.tradeFeeRecipient = ADDRESS.poolManager;
  assert.equal(fromDeployment(report, "bsc").factory, ADDRESS.factory);
  assert.throws(() => fromDeployment(deployment({ currentFeeRecipients: undefined }), "bsc"), /currentFeeRecipients.issuanceFeeRecipient/);
});

test("accepts a verified current registry admin and rejects absent or zero admin", () => {
  const report = deployment();
  report.deployer = ADDRESS.factory;
  report.contracts.assetRegistry.admin = ADDRESS.core;
  assert.equal(fromDeployment(report, "bsc").assetRegistry, ADDRESS.registry);
  report.verification.assetRegistryAdminVerified = false;
  assert.throws(() => fromDeployment(report, "bsc"), /assetRegistryAdminVerified/);
  report.verification.assetRegistryAdminVerified = true;
  delete report.contracts.assetRegistry.admin;
  assert.throws(() => fromDeployment(report, "bsc"), /contracts.assetRegistry.admin/);
  report.contracts.assetRegistry.admin = "0x0000000000000000000000000000000000000000";
  assert.throws(() => fromDeployment(report, "bsc"), /contracts.assetRegistry.admin/);
});

test("renders a separate fixture without changing the deployment manifest", async () => {
  const production = new URL("../subgraph.yaml", import.meta.url);
  const readProduction = () => readFile(production, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const before = await readProduction();
  await withTemporaryManifest(async (directory, run) => {
    const output = join(directory, "fixture.yaml");
    const result = await run([
      "--config", fileURLToPath(new URL("manifest.fixture.json", import.meta.url)),
      "--output", "fixture.yaml"
    ]);
    assert.equal(result.status, 0, result.stderr);
    const fixture = parse(await readFile(output, "utf8"));
    assert.equal(fixture.dataSources[0].source.address, "0x0000000000000000000000000000000000000003");
  });
  assert.equal(await readProduction(), before);
});

test("rejects an incomplete output option instead of overwriting the deployment manifest", () => {
  assert.throws(() => execFileSync(process.execPath, [
    fileURLToPath(new URL("../scripts/render-manifest.mjs", import.meta.url)),
    "--config", fileURLToPath(new URL("manifest.fixture.json", import.meta.url)),
    "--output"
  ], { stdio: "pipe" }), /--output.*(?:requires a file path|argument missing)/);
});

test("supports equals-style output and config options without changing production", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const config = fileURLToPath(new URL("manifest.fixture.json", import.meta.url));
    const output = join(directory, "fixture.yaml");
    for (const configArgs of [["--config", config], [`--config=${config}`]]) {
      const result = await run([...configArgs, `--output=${output}`]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(parse(await readFile(output, "utf8")).dataSources[0].network, "sepolia");
    }
  });
});

for (const location of ["nested", "external"]) {
  test(`rejects ${location} output directories without changing existing files`, async () => {
    await withTemporaryManifest(async (directory, run) => {
      const outputDirectory = location === "nested"
        ? join(directory, "nested")
        : await mkdtemp(join(await realpath(tmpdir()), "cook-manifest-external-"));
      const output = join(outputDirectory, "fixture.yaml");
      try {
        await mkdir(outputDirectory, { recursive: true });
        await writeFile(output, "output sentinel\n");
        const result = await run([
          "--config", fileURLToPath(new URL("manifest.fixture.json", import.meta.url)),
          "--output", location === "nested" ? "nested/fixture.yaml" : output
        ]);
        assert.notEqual(result.status, 0, "output outside the renderer root must fail");
        assert.match(result.stderr, /--output must be a file in the subgraph root directory/);
        assert.equal(await readFile(output, "utf8"), "output sentinel\n");
      } finally {
        if (location === "external") await rm(outputDirectory, { recursive: true, force: true });
      }
    });
  });
}

test("rejects invalid CLI options before reading inputs or overwriting production", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const config = fileURLToPath(new URL("manifest.fixture.json", import.meta.url));
    const output = join(directory, "fixture.yaml");
    for (const [args, error] of [
      [["--config", config, "--ouput", output], /Unknown option/],
      [["--config", config, "--unknown"], /Unknown option/],
      [["--config", config, "unexpected"], /Unexpected argument/],
      [["--config", config, "--network", "bsc"], /--network.*--deployment/],
      [["--config", "missing.json", "--output"], /--output.*argument missing/],
      [["--config", "missing.json", "--output", "--network", "bsc"], /--output.*ambiguous/],
      [["--config", "missing.json", "--output="], /--output requires a file path/],
      [["--config"], /--config.*argument missing/],
      [["--deployment"], /--deployment.*argument missing/],
      [["--network"], /--network.*argument missing/],
      [[], /provide exactly one/],
      [["--config", config, "--deployment", "missing.json"], /provide exactly one/],
      [["--config", config, "--deployment="], /provide exactly one/],
      [["--config=", "--deployment", config], /provide exactly one/]
    ]) {
      const result = await run(args);
      assert.notEqual(result.status, 0, args.join(" "));
      assert.match(result.stderr, error, args.join(" "));
    }
  });
});

test("renders config network identifiers as YAML strings", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const fixture = JSON.parse(await readFile(new URL("manifest.fixture.json", import.meta.url), "utf8"));
    const config = join(directory, "config.json");
    const output = join(directory, "fixture.yaml");
    for (const network of ["mainnet", "null", "true", "123"]) {
      await writeFile(config, JSON.stringify({ ...fixture, network }));
      const result = await run(["--config", config, "--output", output]);
      assert.equal(result.status, 0, result.stderr);
      const manifest = parse(await readFile(output, "utf8"));
      for (const source of [...manifest.dataSources, ...manifest.templates]) {
        assert.equal(source.network, network);
      }
    }
  });
});
