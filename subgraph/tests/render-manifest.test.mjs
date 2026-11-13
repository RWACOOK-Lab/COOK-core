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

test("binds BSC Mainnet to bsc and BSC Testnet to chapel", () => {
  for (const [chainId, network, expected] of [[56, "bsc", "bsc"], [97, "chapel", "chapel"], [97, "bsc-testnet", "chapel"]]) {
    assert.equal(fromDeployment(deployment({ chainId }), network).network, expected);
  }
  assert.throws(() => fromDeployment(deployment({ chainId: 97 }), "bsc"), /does not match bsc/);
  assert.throws(() => fromDeployment(deployment(), "chapel"), /does not match chapel/);
});

test("imports a Gateway with an additional asset and final owner from its constructor block", () => {
  const report = deployment();
  report.contracts.stoveGateway = {
    address: ADDRESS.registry,
    deployedAtBlock: 40,
    router: ADDRESS.poolManager,
    initialAssetToken: ADDRESS.core,
    initialAssetSupported: true,
    constructorOwner: ADDRESS.registry,
    additionalAssetToken: ADDRESS.factory,
    additionalAssetSupported: true,
    owner: ADDRESS.factory
  };
  report.verification.stoveGatewayBindingsMatched = true;
  const config = fromDeployment(report, "bsc");
  assert.equal(config.stoveGateway, ADDRESS.registry);
  assert.equal(config.stoveGatewayStartBlock, 40);
  assert.equal(config.factoryStartBlock, 30);
  report.verification.stoveGatewayBindingsMatched = false;
  assert.throws(() => fromDeployment(report, "bsc"), /stoveGatewayBindingsMatched/);
  delete report.verification.stoveGatewayBindingsMatched;
  assert.throws(() => fromDeployment(report, "bsc"), /stoveGatewayBindingsMatched/);
  report.verification.stoveGatewayBindingsMatched = true;
  report.contracts.stoveGateway.deployedAtBlock = -1;
  assert.throws(() => fromDeployment(report, "bsc"), /stoveGateway.deployedAtBlock/);
  report.contracts.stoveGateway.deployedAtBlock = 40;
  report.contracts.stoveGateway.owner = "0x0000000000000000000000000000000000000000";
  assert.throws(() => fromDeployment(report, "bsc"), /stoveGateway.owner/);
});

test("requires the initial Stove settlement asset and accepts its later removal", () => {
  const report = deployment();
  report.verification.stoveGatewayBindingsMatched = true;
  const gateway = report.contracts.stoveGateway = {
    address: ADDRESS.registry,
    deployedAtBlock: 40,
    router: ADDRESS.poolManager,
    owner: ADDRESS.factory,
    assetTokens: [ADDRESS.core, ADDRESS.factory],
    initialAssetSupported: true
  };
  for (const initialAssetToken of [undefined, "0x0000000000000000000000000000000000000000", "invalid"]) {
    gateway.initialAssetToken = initialAssetToken;
    assert.throws(() => fromDeployment(report, "bsc"), /stoveGateway.initialAssetToken/);
  }
  delete gateway.assetTokens;
  gateway.initialAssetToken = ADDRESS.core;
  assert.equal(fromDeployment(report, "bsc").stoveGateway, ADDRESS.registry);
  gateway.initialAssetSupported = false;
  assert.equal(fromDeployment(report, "bsc").stoveGateway, ADDRESS.registry);
  for (const initialAssetSupported of [undefined, "true", 0]) {
    gateway.initialAssetSupported = initialAssetSupported;
    assert.throws(() => fromDeployment(report, "bsc"), /stoveGateway.initialAssetSupported/);
  }
});

test("renders optional Stove datasource and preserves legacy configurations", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const fixture = JSON.parse(await readFile(new URL("manifest.fixture.json", import.meta.url), "utf8"));
    const config = join(directory, "config.json");
    const output = join(directory, "fixture.yaml");
    await writeFile(config, JSON.stringify(fixture));
    let result = await run(["--config", config, "--output", output]);
    assert.equal(result.status, 0, result.stderr);
    let manifest = parse(await readFile(output, "utf8"));
    const gateway = manifest.dataSources.find(({ name }) => name === "CookStoveGateway");
    assert.equal(gateway.source.address, fixture.stoveGateway);
    assert.equal(gateway.source.startBlock, fixture.stoveGatewayStartBlock);
    const quick = manifest.dataSources.find(({ name }) => name === "CookQuickTradeRouter");
    assert.equal(quick.source.address, fixture.quickTradeRouter);
    assert.equal(quick.mapping.eventHandlers[0].receipt, true);
    const core = manifest.dataSources.find(({ name }) => name === "CookCore");
    assert.equal(core.context.quickTradeRouter.data, fixture.quickTradeRouter);
    for (const key of Object.keys(fixture).filter(key => key.startsWith("quickTrade"))) delete fixture[key];
    delete fixture.stoveGateway;
    delete fixture.stoveGatewayStartBlock;
    await writeFile(config, JSON.stringify(fixture));
    result = await run(["--config", config, "--output", output]);
    assert.equal(result.status, 0, result.stderr);
    manifest = parse(await readFile(output, "utf8"));
    assert.deepEqual(manifest.dataSources.map(({ name }) => name), ["CookFactory", "CookCore", "CookAssetRegistry", "PoolManager"]);
    for (const optional of [
      { stoveGateway: ADDRESS.registry },
      { stoveGatewayStartBlock: 40 },
      { stoveGateway: ADDRESS.registry, stoveGatewayStartBlock: -1 }
    ]) {
      await writeFile(config, JSON.stringify({ ...fixture, ...optional }));
      result = await run(["--config", config, "--output", output]);
      assert.notEqual(result.status, 0, "incomplete/invalid gateway configuration must fail");
      assert.match(result.stderr, /stoveGateway/);
    }
  });
});

test("rejects an unverified or wrong-chain deployment report", () => {
  assert.throws(
    () => fromDeployment(deployment({ verification: undefined }), "bsc"),
    /no verification record/
  );
  assert.throws(() => fromDeployment(deployment(), "bsc-testnet"), /does not match chapel/);
  const invalidRecipients = deployment();
  invalidRecipients.verification.feeRecipientsVerified = false;
  assert.throws(() => fromDeployment(invalidRecipients, "bsc"), /feeRecipientsVerified/);
});

test("auto-imports the sibling QuickTrade manifest and rejects invalid evidence", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const report = deployment();
    report.contracts.cookSwapExecutor = { address: ADDRESS.poolManager, deployedAtBlock: 15 };
    report.contracts.stoveGateway = { address: ADDRESS.registry, deployedAtBlock: 40,
      router: ADDRESS.poolManager, owner: ADDRESS.factory, initialAssetToken: ADDRESS.core, initialAssetSupported: true };
    report.verification.stoveGatewayBindingsMatched = true;
    const source = join(directory, "deployment.json");
    const sibling = join(directory, "quick-trade.json");
    const output = join(directory, "auto.yaml");
    await writeFile(source, JSON.stringify(report));
    const quick = { schemaVersion: 1, status: "ready", chainId: 56, address: ADDRESS.factory, deployedAtBlock: 50,
      core: ADDRESS.core, gateway: ADDRESS.registry, registry: ADDRESS.registry,
      swapExecutor: ADDRESS.poolManager, stoveRouter: ADDRESS.poolManager, usdt: ADDRESS.core };
    const args = ["--deployment", source, "--network", "bsc", "--output", output];
    assert.equal((await run(args)).status, 0, "missing sibling preserves the existing Core-only behavior");
    assert.ok(!parse(await readFile(output, "utf8")).dataSources.some(s => s.name === "CookQuickTradeRouter"));
    await writeFile(sibling, JSON.stringify(quick));
    let result = await run(args);
    assert.equal(result.status, 0, result.stderr);
    const manifest = parse(await readFile(output, "utf8"));
    const added = manifest.dataSources.find(s => s.name === "CookQuickTradeRouter");
    assert.equal(added.source.address, quick.address);
    assert.equal(added.source.startBlock, 50);
    assert.equal(manifest.dataSources.find(s => s.name === "CookCore").context.quickTradeRouter.data, quick.address);
    for (const mutation of [{ status: "not_deployed" }, { chainId: 97 }, { core: ADDRESS.poolManager }]) {
      await writeFile(sibling, JSON.stringify({ ...quick, ...mutation }));
      result = await run(args);
      assert.notEqual(result.status, 0, "existing invalid QuickTrade file must fail, not silently omit the source");
      assert.match(result.stderr, /QuickTrade manifest/);
    }
    await writeFile(sibling, "{invalid");
    assert.notEqual((await run(args)).status, 0);
    const explicit = join(directory, "explicit.json");
    await writeFile(explicit, JSON.stringify(quick));
    result = await run([...args, "--quick-trade", explicit]);
    assert.equal(result.status, 0, result.stderr);
  });
});

test("requires a supported network for deployment reports", () => {
  assert.throws(() => fromDeployment(deployment()), /--network is required/);
  for (const network of ["mainnet", "bcs", "constructor"]) {
    assert.throws(() => fromDeployment(deployment(), network), /--network must be chapel or bsc/);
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
      assert.equal(parse(await readFile(output, "utf8")).dataSources[0].network, "chapel");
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

for (const mode of ["config", "deployment"]) {
  test(`${mode} writes canonical BSC networks to every data source and template`, async () => {
    await withTemporaryManifest(async (directory, run) => {
      const fixture = JSON.parse(await readFile(new URL("manifest.fixture.json", import.meta.url), "utf8"));
      const input = join(directory, "input.json");
      const output = join(directory, "fixture.yaml");
      for (const [chainId, network, expected] of [[56, "bsc", "bsc"], [97, "chapel", "chapel"], [97, "bsc-testnet", "chapel"]]) {
        await writeFile(input, JSON.stringify(mode === "config" ? { ...fixture, chainId, network } : deployment({ chainId })));
        const args = [`--${mode}`, input, "--output", output];
        if (mode === "deployment") args.push("--network", network);
        const result = await run(args);
        assert.equal(result.status, 0, result.stderr);
        const manifest = parse(await readFile(output, "utf8"));
        for (const source of [...manifest.dataSources, ...manifest.templates]) assert.equal(source.network, expected);
      }
    });
  });
}

test("rejects mismatched BSC config chain IDs without changing output", async () => {
  await withTemporaryManifest(async (directory, run) => {
    const fixture = JSON.parse(await readFile(new URL("manifest.fixture.json", import.meta.url), "utf8"));
    const input = join(directory, "input.json");
    const output = join(directory, "fixture.yaml");
    await writeFile(output, "output sentinel\n");
    for (const [chainId, network] of [[97, "bsc"], [56, "chapel"], [56, "bsc-testnet"]]) {
      await writeFile(input, JSON.stringify({ ...fixture, chainId, network }));
      const result = await run(["--config", input, "--output", output]);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /chainId.*does not match/);
      assert.equal(await readFile(output, "utf8"), "output sentinel\n");
    }
  });
});


test("default preparation includes the verified deployment Gateway", async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "cook-default-manifest-"));
  try {
    const root = join(directory, "subgraph");
    await mkdir(join(root, "scripts"), { recursive: true });
    await mkdir(join(directory, "deployments", "core"), { recursive: true });
    await copyFile(new URL("../scripts/render-manifest.mjs", import.meta.url), join(root, "scripts", "render-manifest.mjs"));
    await copyFile(new URL("../subgraph.template.yaml", import.meta.url), join(root, "subgraph.template.yaml"));
    const report = deployment({ chainId: 97 });
    report.contracts.stoveGateway = { address: ADDRESS.registry, deployedAtBlock: 40,
      router: ADDRESS.poolManager, owner: ADDRESS.factory, initialAssetToken: ADDRESS.core, initialAssetSupported: true };
    report.verification.stoveGatewayBindingsMatched = true;
    await writeFile(join(directory, "deployments", "core", "deployment.json"), JSON.stringify(report));
    execFileSync(process.execPath, [join(root, "scripts", "render-manifest.mjs")], { cwd: root });
    const manifest = parse(await readFile(join(root, "subgraph.yaml"), "utf8"));
    const gateway = manifest.dataSources.find(source => source.name === "CookStoveGateway");
    assert.equal(gateway.network, "chapel");
    assert.equal(gateway.source.address, ADDRESS.registry);
    assert.equal(gateway.source.startBlock, 40);
    assert.equal(gateway.mapping.eventHandlers.find(handler => handler.handler === "handleStoveTradeExecuted").receipt, true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
