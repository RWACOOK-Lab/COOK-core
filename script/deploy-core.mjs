#!/usr/bin/env node

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Contract, Wallet, getAddress, parseEther } from "ethers";
import { parse as parseYaml } from "yaml";

import { deployCook, normalizeConfig, validateAssetRegistryAdmin } from "../tools/deploy-cook.mjs";
import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";
import { stoveGatewayIdentity } from "../tools/stove-gateway.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const CONFIG_SCHEMA_VERSION = 2;
const REPORT_SCHEMA_VERSION = 3;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function requiredString(value, field) {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${field} must be a non-empty string`);
    }
    return value.trim();
}

function checkedAddress(value, field) {
    const normalized = getAddress(requiredString(value, field));
    if (normalized === ZERO_ADDRESS) throw new Error(`${field} cannot be zero`);
    return normalized;
}

function checkedInteger(value, field) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
        return value;
    }
    throw new Error(`${field} must be a positive safe integer`);
}

function checkedNativeAmount(value, field) {
    if (
        typeof value !== "string"
        || !/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(value)
    ) {
        throw new Error(`${field} must be a non-negative native-token decimal string`);
    }
    const wei = parseEther(value);
    return { value, wei: wei.toString() };
}

function checkedOutput(value) {
    const output = path.normalize(requiredString(value, "output"));
    if (
        path.isAbsolute(output) ||
        !output.startsWith(`deployments${path.sep}`) ||
        !output.endsWith(".json")
    ) {
        throw new Error("output must be a JSON file inside deployments/");
    }
    return output;
}

function jsonValue(value) {
    return JSON.stringify(
        value,
        (_key, item) => (typeof item === "bigint" ? item.toString() : item),
        2
    );
}

async function writeJsonAtomic(filePath, value) {
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp`;
    await writeFile(temporary, `${jsonValue(value)}\n`, { mode: 0o600 });
    await rename(temporary, filePath);
}

export async function readDeploymentConfig(configPath) {
    const absolute = path.resolve(REPOSITORY_ROOT, configPath);
    const raw = parseYaml(await readFile(absolute, "utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("deployment YAML must contain an object");
    }
    if (raw.schemaVersion !== CONFIG_SCHEMA_VERSION) {
        throw new Error(
            `unsupported config schema ${raw.schemaVersion}; expected ${CONFIG_SCHEMA_VERSION}`
        );
    }
    return { absolute, raw };
}

export function normalizeDeploymentConfig(raw, environment = process.env) {
    if (raw.schemaVersion !== CONFIG_SCHEMA_VERSION) {
        throw new Error(`unsupported config schema ${raw.schemaVersion}; expected ${CONFIG_SCHEMA_VERSION}`);
    }
    if (Object.hasOwn(raw.initialization ?? {}, "platformBeneficiary")) {
        throw new Error("configure issuanceFeeRecipient and tradeFeeRecipient independently");
    }
    const chainId = checkedInteger(raw.chainId, "chainId");
    const deploymentName = `chain-${chainId}`;
    const deployerPrivateKeyEnv = requiredString(
        raw.deployerPrivateKeyEnv,
        "deployerPrivateKeyEnv"
    );
    const rpcUrlEnv = requiredString(raw.rpcUrlEnv, "rpcUrlEnv");
    requiredString(environment[deployerPrivateKeyEnv], deployerPrivateKeyEnv);
    requiredString(environment[rpcUrlEnv], rpcUrlEnv);

    const output = checkedOutput(raw.output);
    const initialization = raw.initialization ?? {};
    const v4 = raw.v4 ?? {};
    const nativeIssuanceFee = checkedNativeAmount(
        initialization.nativeIssuanceFee,
        "initialization.nativeIssuanceFee"
    );
    const publicConfig = {
        chainId,
        rpcUrlEnv,
        rpcTimeoutMs: normalizeRpcTimeout(raw.rpcTimeoutMs),
        deployerPrivateKeyEnv,
        confirmations: checkedInteger(raw.confirmations, "confirmations"),
        v4: {
            poolManager: checkedAddress(v4.poolManager, "v4.poolManager"),
            poolManagerRuntimeHash: requiredString(
                v4.poolManagerRuntimeHash,
                "v4.poolManagerRuntimeHash"
            ).toLowerCase()
        },
        initialization: {
            issuanceFeeRecipient: checkedAddress(
                initialization.issuanceFeeRecipient,
                "initialization.issuanceFeeRecipient"
            ),
            tradeFeeRecipient: checkedAddress(
                initialization.tradeFeeRecipient,
                "initialization.tradeFeeRecipient"
            ),
            nativeIssuanceFee: nativeIssuanceFee.value,
            nativeIssuanceFeeWei: nativeIssuanceFee.wei
        },
        output
    };

    const outputDirectory = path.dirname(output);
    const checkpoint = `${outputDirectory}/.checkpoints/${path.basename(output)}`;
    const report = output;
    const deployConfig = normalizeConfig(
        {
            schemaVersion: CONFIG_SCHEMA_VERSION,
            network: deploymentName,
            chainId: publicConfig.chainId,
            rpcUrlEnv,
            rpcTimeoutMs: publicConfig.rpcTimeoutMs,
            privateKeyEnv: deployerPrivateKeyEnv,
            poolManager: publicConfig.v4.poolManager,
            poolManagerRuntimeHash: publicConfig.v4.poolManagerRuntimeHash,
            deployTestAssets: false,
            deployAssetRegistry: true,
            nativeIssuanceFee: publicConfig.initialization.nativeIssuanceFeeWei,
            issuanceFeeRecipient: publicConfig.initialization.issuanceFeeRecipient,
            tradeFeeRecipient: publicConfig.initialization.tradeFeeRecipient,
            confirmations: publicConfig.confirmations,
            stoveGateway: raw.stoveGateway,
            output: checkpoint
        },
        environment
    );
    Object.assign(publicConfig, stoveGatewayIdentity(deployConfig.stoveGateway));
    return { deploymentName, publicConfig, deployConfig, checkpoint, report };
}

function blockRecord(block) {
    return {
        number: block.number,
        timestamp: block.timestamp
    };
}

function deploymentBlockByLabel(result, label) {
    return result.transactions.find((transaction) => transaction.label === label)?.blockNumber ?? null;
}

function contractRecord(result, key, label) {
    const record = result.contracts[key];
    return {
        address: record.address,
        deployedAtBlock: deploymentBlockByLabel(result, label)
    };
}

export async function deployConfiguredNetwork({ configPath, build = true }) {
    const { raw } = await readDeploymentConfig(configPath);
    const selected = normalizeDeploymentConfig(raw);
    if (selected.deployConfig.stoveGateway?.releaseGate) {
        selected.deployConfig.stoveGateway.releaseGate.evidencePath = path.resolve(
            path.dirname(path.resolve(REPOSITORY_ROOT, configPath)),
            selected.deployConfig.stoveGateway.releaseGate.evidencePath
        );
    }
    const provider = createRpcProvider(selected.deployConfig, {
        cacheTimeout: -1
    });
    try {
        const networkInfo = await provider.getNetwork();
        if (networkInfo.chainId !== BigInt(selected.publicConfig.chainId)) {
            throw new Error(
                `expected chain ${selected.publicConfig.chainId}, RPC returned ${networkInfo.chainId}`
            );
        }
        const deployer = new Wallet(selected.deployConfig.privateKey).address;
        const startedAt = new Date().toISOString();
        const startBlock = await provider.getBlock("latest");
        const result = await deployCook(selected.deployConfig, { build, provider });
        const endBlock = await provider.getBlock("latest");
        const assetRegistry = result.contracts.assetRegistry.address;
        const registryCode = await provider.getCode(assetRegistry);
        const registry = new Contract(
            assetRegistry,
            ["function admin() view returns (address)"],
            provider
        );
        const registryAdmin = validateAssetRegistryAdmin(await registry.admin(), deployer, result.status);
        const report = {
            schemaVersion: REPORT_SCHEMA_VERSION,
            status: result.status,
            startedAt,
            completedAt: new Date().toISOString(),
            chainId: selected.publicConfig.chainId,
            blocks: {
                startBlock: blockRecord(startBlock),
                completionBlock: blockRecord(endBlock)
            },
            deployer,
            configuration: {
                confirmations: selected.publicConfig.confirmations,
                poolManager: selected.publicConfig.v4.poolManager,
                issuanceFeeRecipient: selected.publicConfig.initialization.issuanceFeeRecipient,
                tradeFeeRecipient: selected.publicConfig.initialization.tradeFeeRecipient,
                nativeIssuanceFee: selected.publicConfig.initialization.nativeIssuanceFee,
                nativeIssuanceFeeWei: selected.publicConfig.initialization.nativeIssuanceFeeWei,
                ...(result.contracts.stoveGateway ? {
                    stoveGateway: selected.publicConfig.stoveGateway
                } : {})
            },
            currentFeeRecipients: result.currentFeeRecipients,
            contracts: {
                assetRegistry: {
                    ...contractRecord(result, "assetRegistry", "CookAssetRegistry"),
                    admin: registryAdmin
                },
                cookSwapExecutor: contractRecord(result, "executor", "CookSwapExecutor"),
                cookCore: contractRecord(result, "core", "CookCore"),
                cookFactory: contractRecord(result, "factory", "CookFactory"),
                ...(result.contracts.stoveGateway ? {
                    stoveGateway: {
                        ...contractRecord(result, "stoveGateway", "CookStoveGateway"),
                        router: result.contracts.stoveGateway.router,
                        initialAssetToken: result.contracts.stoveGateway.initialAssetToken,
                        initialAssetSupported: result.contracts.stoveGateway.initialAssetSupported,
                        constructorOwner: result.contracts.stoveGateway.constructorOwner,
                        ...(result.contracts.stoveGateway.additionalAssetToken ? {
                            additionalAssetToken: result.contracts.stoveGateway.additionalAssetToken,
                            additionalAssetSupported: result.contracts.stoveGateway.additionalAssetSupported
                        } : {}),
                        owner: result.contracts.stoveGateway.owner,
                        paused: result.contracts.stoveGateway.paused
                    }
                } : {})
            },
            verification: {
                chainIdMatched: true,
                poolManagerRuntimeMatched: true,
                assetRegistryHasCode: registryCode !== "0x",
                assetRegistryAdminVerified: true,
                immutableBindingsMatched: true,
                feeRecipientsVerified: true,
                hookPermissionsMatched: result.hookFlags === "0x2fcc",
                ...(result.contracts.stoveGateway ? { stoveGatewayBindingsMatched: true } : {})
            }
        };

        const reportPath = path.resolve(REPOSITORY_ROOT, selected.report);
        await writeJsonAtomic(reportPath, report);
        console.log(`COOK core deployment complete on chain ${selected.publicConfig.chainId}`);
        console.log(`Start block: ${startBlock.number}`);
        console.log(`Completion block: ${endBlock.number}`);
        console.log(`AssetRegistry: ${report.contracts.assetRegistry.address}`);
        console.log(`Executor: ${report.contracts.cookSwapExecutor.address}`);
        console.log(`Core: ${report.contracts.cookCore.address}`);
        console.log(`Factory: ${report.contracts.cookFactory.address}`);
        if (report.contracts.stoveGateway) console.log(`StoveGateway: ${report.contracts.stoveGateway.address}`);
        console.log(`Final report (no transaction records): ${reportPath}`);
        return { report, reportPath, checkpointPath: path.resolve(REPOSITORY_ROOT, selected.checkpoint) };
    } finally {
        await provider.destroy();
    }
}

function parseArguments(argv) {
    let configPath = "deploy/config.yaml";
    let build = true;
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "--config") configPath = argv[++index];
        else if (argument === "--no-build") build = false;
        else throw new Error(`unknown argument ${argument}`);
    }
    return { configPath, build };
}

async function main() {
    await deployConfiguredNetwork(parseArguments(process.argv.slice(2)));
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    main().catch((error) => {
        console.error(`COOK core deployment failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    });
}
