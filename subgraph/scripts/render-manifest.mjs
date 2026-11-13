import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const KNOWN_CHAIN_IDS = { chapel: "97", bsc: "56" };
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

function normalizeNetwork(network, chainId) {
  if (typeof network !== "string" || !/^[a-z0-9-]+$/.test(network)) {
    throw new Error("network must be a Graph network identifier such as chapel or bsc");
  }
  // Deployment config filenames may say bsc-testnet; hosted manifests use chapel.
  const normalized = network === "bsc-testnet" ? "chapel" : network;
  if (chainId !== undefined && Object.hasOwn(KNOWN_CHAIN_IDS, normalized)
    && String(chainId) !== KNOWN_CHAIN_IDS[normalized]) {
    throw new Error(`chainId ${chainId} does not match ${normalized} (${KNOWN_CHAIN_IDS[normalized]})`);
  }
  return normalized;
}

export function fromDeployment(report, networkOverride) {
  if (report.schemaVersion !== 3 || report.status !== "complete") {
    throw new Error("deployment report must be a completed schemaVersion 3 report");
  }
  if (!networkOverride) {
    throw new Error("--network is required when using --deployment (for example: chapel or bsc)");
  }
  networkOverride = normalizeNetwork(networkOverride);
  if (!Object.hasOwn(KNOWN_CHAIN_IDS, networkOverride)) {
    throw new Error("--network must be chapel or bsc when using --deployment");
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

  const config = {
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
  if (contracts.stoveGateway !== undefined) {
    const gateway = contracts.stoveGateway;
    if (report.verification.stoveGatewayBindingsMatched !== true) {
      throw new Error("deployment verification failed: stoveGatewayBindingsMatched");
    }
    config.stoveGateway = assertAddress(gateway?.address, "contracts.stoveGateway.address");
    config.stoveGatewayStartBlock = assertBlock(gateway?.deployedAtBlock, "contracts.stoveGateway.deployedAtBlock");
    for (const field of ["router", "owner"]) {
      assertAddress(gateway?.[field], `contracts.stoveGateway.${field}`);
    }
    assertAddress(gateway?.initialAssetToken, "contracts.stoveGateway.initialAssetToken");
    if (typeof gateway.initialAssetSupported !== "boolean") {
      throw new Error("contracts.stoveGateway.initialAssetSupported must be a boolean");
    }
  }
  return config;
}

async function main() {
  const { values: { config: configPath, deployment: deploymentPath, network, output, "quick-trade": quickTradePath } } = parseArgs({
    args: process.argv.length === 2
      ? ["--deployment", resolve(ROOT, "../deployments/core/deployment.json"), "--network", "chapel"]
      : process.argv.slice(2),
    options: {
      config: { type: "string" },
      deployment: { type: "string" },
      network: { type: "string" },
      "quick-trade": { type: "string" },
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

  config.network = normalizeNetwork(config.network, config.chainId);
  assertAddress(config.factory, "factory");
  assertAddress(config.core, "core");
  assertAddress(config.assetRegistry, "assetRegistry");
  assertAddress(config.poolManager, "poolManager");
  assertBlock(config.factoryStartBlock, "factoryStartBlock");
  assertBlock(config.coreStartBlock, "coreStartBlock");
  assertBlock(config.registryStartBlock, "registryStartBlock");
  assertBlock(config.poolManagerStartBlock, "poolManagerStartBlock");
  const hasStoveGateway = config.stoveGateway !== undefined || config.stoveGatewayStartBlock !== undefined;
  if (hasStoveGateway) {
    assertAddress(config.stoveGateway, "stoveGateway");
    assertBlock(config.stoveGatewayStartBlock, "stoveGatewayStartBlock");
  }
  let quickPath = quickTradePath;
  let quick;
  if (quickPath === undefined && deploymentPath) {
    quickPath = resolve(dirname(sourcePath), "quick-trade.json");
    try { quick = JSON.parse(await readFile(quickPath, "utf8")); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      quickPath = undefined;
    }
  }
  if (quickPath !== undefined) {
    if (!deploymentPath) throw new Error("--quick-trade requires --deployment");
    if (quick === undefined) quick = JSON.parse(await readFile(quickPath, "utf8"));
    if (quick.schemaVersion !== 1 || quick.status !== "ready" || quick.chainId !== raw.chainId) {
      throw new Error("QuickTrade manifest is not ready for this chain");
    }
    const bindings = { core: config.core, gateway: config.stoveGateway, registry: config.assetRegistry,
      swapExecutor: raw.contracts.cookSwapExecutor?.address, stoveRouter: raw.contracts.stoveGateway?.router,
      usdt: raw.contracts.stoveGateway?.initialAssetToken };
    for (const [key, expected] of Object.entries(bindings)) {
      if (assertAddress(quick[key], key).toLowerCase() !== expected?.toLowerCase()) {
        throw new Error(`QuickTrade manifest binding mismatch: ${key}`);
      }
    }
    Object.assign(config, { quickTradeRouter: quick.address, quickTradeStartBlock: quick.deployedAtBlock,
      quickTradeUSDT: quick.usdt, quickTradeStove: quick.stoveRouter });
  }
  const hasQuick = ["quickTradeRouter", "quickTradeStartBlock", "quickTradeUSDT", "quickTradeStove"].some((key) => config[key] !== undefined);
  if (hasQuick) {
    if (!hasStoveGateway) throw new Error("QuickTrade indexing requires a Stove Gateway");
    for (const key of ["quickTradeRouter", "quickTradeUSDT", "quickTradeStove"]) assertAddress(config[key], key);
    assertBlock(config.quickTradeStartBlock, "quickTradeStartBlock");
    if (config.quickTradeStartBlock < Math.max(config.stoveGatewayStartBlock, config.coreStartBlock)) {
      throw new Error("QuickTrade must start after its dependencies");
    }
  }

  let template = await readFile(resolve(ROOT, "subgraph.template.yaml"), "utf8");
  template = template.replace(/  # BEGIN STOVE_GATEWAY\n([\s\S]*?)  # END STOVE_GATEWAY\n/, (_, source) =>
    hasStoveGateway ? source : ""
  );
  for (const section of ["QUICK_CORE_CONTEXT", "QUICK_CORE_RECEIPT", "QUICK_GATEWAY_CONTEXT", "QUICK_TRADE"]) {
    template = template.replace(new RegExp(`^ +# BEGIN ${section}\\n([\\s\\S]*?)^ +# END ${section}\\n`, "m"), (_, source) =>
      hasQuick ? source : ""
    );
  }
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
