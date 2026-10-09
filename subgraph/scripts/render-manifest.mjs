import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const KNOWN_CHAIN_IDS = { sepolia: "11155111", bsc: "56" };
const REQUIRED_VERIFICATIONS = [
  "chainIdMatched",
  "poolManagerRuntimeMatched",
  "assetRegistryHasCode",
  "assetRegistryAdminVerified",
  "immutableBindingsMatched",
  "feeRecipientsVerified",
  "hookPermissionsMatched"
];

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

export function fromDeployment(report, networkOverride) {
  if (report.schemaVersion !== 3 || report.status !== "complete") {
    throw new Error("deployment report must be a completed schemaVersion 3 report");
  }
  if (!networkOverride) {
    throw new Error("--network is required when using --deployment (for example: sepolia or bsc)");
  }
  if (!Object.hasOwn(KNOWN_CHAIN_IDS, networkOverride)) {
    throw new Error("--network must be sepolia or bsc when using --deployment");
  }
  const reportChainId = String(report.chainId ?? "");
  const expectedChainId = KNOWN_CHAIN_IDS[networkOverride];
  if (reportChainId !== expectedChainId) {
    throw new Error(
      `deployment chainId ${reportChainId || "missing"} does not match ${networkOverride} (${expectedChainId})`
    );
  }
  if (report.verification) {
    const failed = REQUIRED_VERIFICATIONS.filter((name) => report.verification[name] !== true);
    if (failed.length) throw new Error(`deployment verification failed: ${failed.join(", ")}`);
  } else {
    throw new Error("deployment report has no verification record");
  }

  const contracts = report.contracts ?? {};
  const factory = contracts.cookFactory;
  const core = contracts.cookCore;
  const registry = contracts.assetRegistry;
  const factoryStartBlock = factory?.deployedAtBlock;
  const coreStartBlock = core?.deployedAtBlock;
  const registryStartBlock = registry?.deployedAtBlock;
  const configuration = report.configuration ?? {};
  assertAddress(configuration.issuanceFeeRecipient, "configuration.issuanceFeeRecipient");
  assertAddress(configuration.tradeFeeRecipient, "configuration.tradeFeeRecipient");
  assertAddress(report.currentFeeRecipients?.issuanceFeeRecipient, "currentFeeRecipients.issuanceFeeRecipient");
  assertAddress(report.currentFeeRecipients?.tradeFeeRecipient, "currentFeeRecipients.tradeFeeRecipient");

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
  assertAddress(registry.admin, "contracts.assetRegistry.admin");

  return {
    network: networkOverride,
    factory: factory.address,
    core: core.address,
    assetRegistry: registry.address,
    poolManager: configuration.poolManager,
    factoryStartBlock,
    coreStartBlock,
    registryStartBlock,
    poolManagerStartBlock: factoryStartBlock
  };
}

async function main() {
  const { values: { config: configPath, deployment: deploymentPath, network, output } } = parseArgs({
    options: {
      config: { type: "string" },
      deployment: { type: "string" },
      network: { type: "string" },
      output: { type: "string" }
    }
  });
  if ((configPath !== undefined ? 1 : 0) + (deploymentPath !== undefined ? 1 : 0) !== 1
    || configPath === "" || deploymentPath === "") {
    throw new Error("provide exactly one of --config <json> or --deployment <deployment.json>");
  }
  if (configPath && network !== undefined) {
    throw new Error("--network is only supported with --deployment; set network in --config JSON");
  }
  if (output !== undefined && (!output || output.startsWith("--"))) {
    throw new Error("--output requires a file path");
  }
  const outputPath = resolve(ROOT, output ?? "subgraph.yaml");
  if (dirname(outputPath) !== ROOT) {
    throw new Error(`--output must be a file in the subgraph root directory: ${ROOT}`);
  }

  const sourcePath = resolve(process.cwd(), configPath ?? deploymentPath);
  const raw = JSON.parse(await readFile(sourcePath, "utf8"));
  const config = deploymentPath ? fromDeployment(raw, network) : raw;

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

  await writeFile(outputPath, template);
  console.log(`wrote ${outputPath} for ${config.network}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
