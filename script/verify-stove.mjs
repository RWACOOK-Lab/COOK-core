#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, getAddress, getCreateAddress, keccak256 } from "ethers";
import { parse as parseYaml } from "yaml";

import { readDeploymentConfig } from "./deploy-core.mjs";
import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";
import {
    normalizeStoveGateway, preflightStoveGateway, stoveGatewayIdentity, validateStoveEvidence
} from "../tools/stove-gateway.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const GATEWAY_ABI = [
    "function stoveRouter() view returns (address)",
    "function owner() view returns (address)",
    "function paused() view returns (bool)",
    "function isSupportedAsset(address) view returns (bool)"
];

function check(condition, message) {
    if (!condition) throw new Error(message);
}

function requiredString(value, field) {
    check(typeof value === "string" && value.trim() !== "", `${field} must be a non-empty string`);
    return value.trim();
}

export async function loadStoveVerificationConfig(configPath, environment = process.env) {
    const absolute = path.resolve(REPOSITORY_ROOT, configPath);
    const raw = parseYaml(await readFile(absolute, "utf8"));
    check(raw?.schemaVersion === 1, "unsupported Stove verification config schema; expected 1");
    const deploymentPath = path.resolve(path.dirname(absolute), requiredString(raw.deploymentConfig, "deploymentConfig"));
    const { raw: deployment } = await readDeploymentConfig(deploymentPath);
    check(deployment.chainId === 56, "Stove production verification requires chain ID 56");
    const gateway = normalizeStoveGateway(deployment.stoveGateway);
    check(gateway, "Stove verification requires an enabled Gateway in the deployment config");
    const evidencePath = path.resolve(path.dirname(absolute), requiredString(raw.releaseGate?.evidencePath, "releaseGate.evidencePath"));
    const output = path.normalize(requiredString(deployment.output, "output"));
    check(!path.isAbsolute(output) && output.startsWith(`deployments${path.sep}`) && output.endsWith(".json"),
        "output must be a JSON file inside deployments/");
    const rpcUrlEnv = requiredString(deployment.rpcUrlEnv, "rpcUrlEnv");
    return {
        gateway: { ...gateway, releaseGate: { ...raw.releaseGate, evidencePath } },
        reportPath: path.resolve(REPOSITORY_ROOT, output),
        checkpointPath: path.resolve(REPOSITORY_ROOT, path.dirname(output), ".checkpoints", path.basename(output)),
        rpcUrlEnv,
        rpcUrl: requiredString(environment[rpcUrlEnv], rpcUrlEnv),
        rpcTimeoutMs: normalizeRpcTimeout(deployment.rpcTimeoutMs)
    };
}

export async function verifyStoveDeployment({ configPath = "deploy/stove-verification.yaml", environment = process.env, provider: suppliedProvider } = {}) {
    const config = await loadStoveVerificationConfig(configPath, environment);
    const [report, checkpoint] = await Promise.all([config.reportPath, config.checkpointPath].map(async file =>
        JSON.parse(await readFile(file, "utf8"))));
    check(report.schemaVersion === 3 && report.status === "complete" && report.chainId === 56,
        "Stove verification requires a complete schema 3 mainnet deployment report");
    check(checkpoint.schemaVersion === 3 && checkpoint.status === "complete" && checkpoint.config?.chainId === "56",
        "Stove verification requires the complete mainnet deployment checkpoint");
    const record = checkpoint.contracts?.stoveGateway;
    const reported = report.contracts?.stoveGateway;
    check(record?.status === "confirmed" && reported, "Deployment has no confirmed Stove Gateway");
    const gatewayAddress = getAddress(reported.address);
    check(getAddress(record.address) === gatewayAddress, "Gateway report/checkpoint address mismatch");
    const deployer = getAddress(report.deployer);
    check(getAddress(checkpoint.config.deployer) === deployer, "Gateway report/checkpoint deployer mismatch");
    const identity = JSON.stringify(stoveGatewayIdentity(config.gateway));
    for (const stored of [report.configuration?.stoveGateway, checkpoint.config.stoveGateway]) {
        check(stored && JSON.stringify(stoveGatewayIdentity(normalizeStoveGateway(stored))) === identity,
            "Gateway deployment config/report/checkpoint binding mismatch");
    }
    check(Number.isSafeInteger(record.deployedAtBlock) && record.deployedAtBlock > 0
        && record.deployedAtBlock === reported.deployedAtBlock, "Gateway deployment block mismatch");

    const provider = suppliedProvider ?? createRpcProvider(config, { cacheTimeout: -1 });
    try {
        check((await provider.getNetwork()).chainId === 56n, "Stove verification RPC must return chain ID 56");
        const [transaction, receipt, runtime, hashes] = await Promise.all([
            provider.getTransaction(record.transactionHash), provider.getTransactionReceipt(record.transactionHash),
            provider.getCode(gatewayAddress), preflightStoveGateway(config.gateway, provider)
        ]);
        check(transaction && receipt?.status === 1 && transaction.to === null && transaction.chainId === 56n,
            "Gateway deployment transaction is missing, unconfirmed or invalid");
        check(transaction.hash === record.transactionHash && receipt.hash === record.transactionHash
            && getAddress(transaction.from) === deployer && getAddress(receipt.from) === deployer
            && getAddress(receipt.contractAddress) === gatewayAddress
            && receipt.blockNumber === record.deployedAtBlock
            && getCreateAddress({ from: deployer, nonce: transaction.nonce }) === gatewayAddress,
        "Gateway deployment transaction identity mismatch");
        check(runtime !== "0x" && keccak256(runtime) === record.runtimeCodeHash,
            "Gateway runtime code does not match the deployment checkpoint");
        const gateway = new Contract(gatewayAddress, GATEWAY_ABI, provider);
        const [router, owner, paused, initialSupported, additionalSupported] = await Promise.all([
            gateway.stoveRouter(), gateway.owner(), gateway.paused(), gateway.isSupportedAsset(config.gateway.initialAssetToken),
            ...(config.gateway.additionalAssetToken ? [gateway.isSupportedAsset(config.gateway.additionalAssetToken)] : [])
        ]);
        check(router === config.gateway.router && owner === config.gateway.owner && initialSupported
            && (!config.gateway.additionalAssetToken || additionalSupported), "Gateway current owner/router/asset bindings mismatch");
        await validateStoveEvidence(config.gateway, 56n, hashes, { gateway: gatewayAddress, deployer, nonce: transaction.nonce });
        return { status: "evidence-verified", chainId: 56, gateway: gatewayAddress, deployer,
            deploymentNonce: transaction.nonce, owner, paused, ...hashes };
    } finally {
        if (!suppliedProvider) await provider.destroy();
    }
}

async function main() {
    const args = process.argv.slice(2);
    check(args.length === 0 || (args.length === 2 && args[0] === "--config"),
        "usage: node script/verify-stove.mjs [--config <verification.yaml>]");
    const result = await verifyStoveDeployment({ configPath: args[1] });
    console.log("Stove deployment bindings and release evidence verified (read-only; business tests are not executed).");
    console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    main().catch(error => {
        console.error(`Stove verification failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    });
}
