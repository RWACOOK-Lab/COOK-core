import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const KNOWN_CHAIN_IDS = { sepolia: "11155111", bsc: "56" };
const REQUIRED_VERIFICATIONS = [
  "chainIdMatched",
  "poolManagerRuntimeMatched",
  "assetRegistryHasCode",
  "assetRegistryAdminMatched",
  "immutableBindingsMatched",
  "hookPermissionsMatched"
];

function readArgument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

export function assertAddress(value, label) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value ?? "") || value.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`${label} must be a non-zero EVM address`);
  }
  return value;
}

export function assertBlock(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
}

export function fromDeployment(report, networkOverride, allowUnverified = false) {
  if (report.schemaVersion !== 2 || report.status !== "complete") {
    throw new Error("deployment report must be a completed schemaVersion 2 report");
  }
  const reportChainId = String(report.chainId ?? report.config?.chainId ?? "");
  const expectedChainId = KNOWN_CHAIN_IDS[networkOverride];
  if (expectedChainId && reportChainId !== expectedChainId) {
    throw new Error(
      `deployment chainId ${reportChainId || "missing"} does not match ${networkOverride} (${expectedChainId})`
    );
  }
  if (report.verification) {
    const failed = REQUIRED_VERIFICATIONS.filter((name) => report.verification[name] !== true);
    if (failed.length) throw new Error(`deployment verification failed: ${failed.join(", ")}`);
  } else if (!allowUnverified) {
    throw new Error("deployment report has no verification record; pass --allow-unverified only for local fixtures");
  }

  const contracts = report.contracts ?? {};
  const factory = contracts.cookFactory ?? contracts.factory;
  const core = contracts.cookCore ?? contracts.core;
  const registry = contracts.assetRegistry;
  const transactionBlock = (label) =>
    report.transactions?.find((transaction) => transaction.label === label)?.blockNumber;
  const factoryStartBlock = factory?.deployedAtBlock ?? transactionBlock("CookFactory");
  const coreStartBlock = core?.deployedAtBlock ?? transactionBlock("CookCore");
  const registryStartBlock =
    registry?.deployedAtBlock ??
    transactionBlock("CookAssetRegistry") ??
    transactionBlock("MockAssetRegistry");

  if (
    !factory?.address ||
    !core?.address ||
    !registry?.address ||
    !Number.isSafeInteger(factoryStartBlock) ||
    !Number.isSafeInteger(coreStartBlock) ||
    !Number.isSafeInteger(registryStartBlock)
  ) {
    throw new Error("deployment report does not contain COOK contract addresses/deployment blocks");
  }
  if (!networkOverride) {
    throw new Error("--network is required when using --deployment (for example: sepolia or bsc)");
  }

  return {
    network: networkOverride,
    factory: factory.address,
    core: core.address,
    assetRegistry: registry.address,
    poolManager: report.configuration?.poolManager ?? report.config?.poolManager,
    factoryStartBlock,
    coreStartBlock,
    registryStartBlock,
    poolManagerStartBlock: factoryStartBlock
  };
}

export function normalizeConfig(raw) {
  const common = raw.startBlock;
  const factoryStartBlock = raw.factoryStartBlock ?? common;
  return {
    ...raw,
    factoryStartBlock,
    coreStartBlock: raw.coreStartBlock ?? common,
    registryStartBlock: raw.registryStartBlock ?? common,
    poolManagerStartBlock: raw.poolManagerStartBlock ?? factoryStartBlock
  };
}

async function main() {
  const configPath = readArgument("--config");
  const deploymentPath = readArgument("--deployment");
  if ((configPath ? 1 : 0) + (deploymentPath ? 1 : 0) !== 1) {
    throw new Error("provide exactly one of --config <json> or --deployment <deployment.json>");
  }

  const sourcePath = resolve(process.cwd(), configPath ?? deploymentPath);
  const raw = JSON.parse(await readFile(sourcePath, "utf8"));
  const config = normalizeConfig(
    deploymentPath
      ? fromDeployment(raw, readArgument("--network"), process.argv.includes("--allow-unverified"))
      : raw
  );

  if (typeof config.network !== "string" || !/^[a-z0-9-]+$/.test(config.network)) {
    throw new Error("network must be a Graph network identifier such as sepolia or bsc");
  }
  assertAddress(config.factory, "factory");
  assertAddress(config.core, "core");
  assertAddress(config.assetRegistry, "assetRegistry");
  assertAddress(config.poolManager, "poolManager");
  assertBlock(config.factoryStartBlock, "factoryStartBlock");
  assertBlock(config.coreStartBlock, "coreStartBlock");
  assertBlock(config.registryStartBlock, "registryStartBlock");
  assertBlock(config.poolManagerStartBlock, "poolManagerStartBlock");

  let template = await readFile(resolve(ROOT, "subgraph.template.yaml"), "utf8");
  for (const [key, value] of Object.entries(config)) {
    template = template.replaceAll(`{{${key}}}`, String(value));
  }
  const unresolved = template.match(/{{[^}]+}}/g);
  if (unresolved) throw new Error(`unresolved manifest values: ${unresolved.join(", ")}`);

  await writeFile(resolve(ROOT, "subgraph.yaml"), template);
  console.log(`wrote ${resolve(ROOT, "subgraph.yaml")} for ${config.network}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
