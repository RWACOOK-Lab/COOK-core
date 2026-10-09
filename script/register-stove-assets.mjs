#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Contract, Wallet, getAddress } from "ethers";

import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ABI = [
    "function admin() view returns (address)",
    "function isRegistered(address asset) view returns (bool)",
    "function registerAssets(address[] assets) returns (uint256 added, uint256 skipped)",
    "function unregisterAssets(address[] assets) returns (uint256 removed, uint256 skipped)"
];

function requiredString(value, field) {
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${field} must be a non-empty string`);
    }
    return value.trim();
}

function positiveInteger(value, field, maximum = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
        throw new Error(`${field} must be an integer between 1 and ${maximum}`);
    }
    return value;
}

function address(value, field) {
    const normalized = getAddress(requiredString(value, field));
    if (normalized === ZERO_ADDRESS) throw new Error(`${field} cannot be zero`);
    return normalized;
}

export function normalizeRegistrationConfig(raw, environment = process.env) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("registration config must be a JSON object");
    }
    if (raw.schemaVersion !== 1) throw new Error("unsupported registration schema");
    if (!Array.isArray(raw.assets)) throw new Error("assets must be an array");

    const rpcUrlEnv = requiredString(raw.rpcUrlEnv, "rpcUrlEnv");
    const adminPrivateKeyEnv = requiredString(
        raw.adminPrivateKeyEnv,
        "adminPrivateKeyEnv"
    );
    const rpcUrl = requiredString(environment[rpcUrlEnv], rpcUrlEnv);
    const privateKey = requiredString(environment[adminPrivateKeyEnv], adminPrivateKeyEnv);
    if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
        throw new Error(`${adminPrivateKeyEnv} must be a 32-byte hex private key`);
    }

    const normalizedAssets = raw.assets.map((asset, index) =>
        address(asset, `assets[${index}]`)
    );
    const uniqueAssets = [...new Map(
        normalizedAssets.map((asset_) => [asset_.toLowerCase(), asset_])
    ).values()];
    const operation = raw.operation ?? "register";
    if (operation !== "register" && operation !== "unregister") {
        throw new Error("operation must be register or unregister");
    }

    return {
        chainId: positiveInteger(raw.chainId, "chainId"),
        rpcUrlEnv,
        rpcTimeoutMs: normalizeRpcTimeout(raw.rpcTimeoutMs),
        adminPrivateKeyEnv,
        rpcUrl,
        privateKey,
        assetRegistry: address(raw.assetRegistry, "assetRegistry"),
        confirmations: positiveInteger(raw.confirmations ?? 1, "confirmations", 100),
        batchSize: positiveInteger(raw.batchSize ?? 100, "batchSize", 500),
        operation,
        assets: normalizedAssets,
        uniqueAssets
    };
}

function batches(items, batchSize) {
    const result = [];
    for (let offset = 0; offset < items.length; offset += batchSize) {
        result.push(items.slice(offset, offset + batchSize));
    }
    return result;
}

export async function manageConfiguredAssets(config) {
    const provider = createRpcProvider(config, {
        cacheTimeout: -1,
        pollingInterval: 100
    });
    try {
        const network = await provider.getNetwork();
        if (network.chainId !== BigInt(config.chainId)) {
            throw new Error(`expected chain ${config.chainId}, RPC returned ${network.chainId}`);
        }
        if ((await provider.getCode(config.assetRegistry)) === "0x") {
            throw new Error(`assetRegistry has no code at ${config.assetRegistry}`);
        }

        const wallet = new Wallet(config.privateKey, provider);
        const registry = new Contract(config.assetRegistry, ABI, wallet);
        const admin = getAddress(await registry.admin());
        if (admin !== wallet.address) {
            throw new Error(`signer ${wallet.address} is not registry admin ${admin}`);
        }

        const registered = [];
        const unregistered = [];
        for (const queryBatch of batches(config.uniqueAssets, 100)) {
            const results = await Promise.all(
                queryBatch.map((asset_) => registry.isRegistered(asset_))
            );
            for (let index = 0; index < queryBatch.length; ++index) {
                (results[index] ? registered : unregistered).push(queryBatch[index]);
            }
        }

        const pending = config.operation === "register" ? unregistered : registered;
        const alreadyInRequestedState =
            config.operation === "register" ? registered : unregistered;

        const inputDuplicates = config.assets.length - config.uniqueAssets.length;
        console.log(`Chain ID: ${config.chainId}`);
        console.log(`AssetRegistry: ${config.assetRegistry}`);
        console.log(`Admin: ${admin}`);
        console.log(`Operation: ${config.operation}`);
        console.log(`Input: ${config.assets.length}`);
        console.log(`Duplicate input entries skipped locally: ${inputDuplicates}`);
        console.log(`Already in requested state skipped: ${alreadyInRequestedState.length}`);
        console.log(`Assets to change: ${pending.length}`);

        let changed = 0;
        const assetBatches = batches(pending, config.batchSize);
        for (let index = 0; index < assetBatches.length; ++index) {
            const assetBatch = assetBatches[index];
            const transaction = config.operation === "register"
                ? await registry.registerAssets(assetBatch)
                : await registry.unregisterAssets(assetBatch);
            const receipt = await transaction.wait(config.confirmations);
            if (receipt.status !== 1) throw new Error(`asset batch ${index + 1} reverted`);
            const verified = await Promise.all(
                assetBatch.map((asset_) => registry.isRegistered(asset_))
            );
            const expectedState = config.operation === "register";
            if (verified.some((actualState) => actualState !== expectedState)) {
                throw new Error(`asset batch ${index + 1} failed post-write verification`);
            }
            changed += assetBatch.length;
            console.log(
                `Batch ${index + 1}/${assetBatches.length}: `
                    + `${assetBatch.length} ${config.operation === "register" ? "added" : "removed"} `
                    + `at block ${receipt.blockNumber}`
            );
        }

        const result = {
            chainId: config.chainId,
            assetRegistry: config.assetRegistry,
            admin,
            operation: config.operation,
            input: config.assets.length,
            inputDuplicates,
            alreadyInRequestedState: alreadyInRequestedState.length,
            changed
        };
        console.log(`Asset update complete: ${JSON.stringify(result)}`);
        return result;
    } finally {
        await provider.destroy();
    }
}

async function readConfig(configPath) {
    const absolute = path.resolve(REPOSITORY_ROOT, configPath);
    return JSON.parse(await readFile(absolute, "utf8"));
}

function parseArguments(argv) {
    let configPath = "deploy/stove-assets.json";
    for (let index = 0; index < argv.length; ++index) {
        const argument = argv[index];
        if (argument === "--config") configPath = argv[++index];
        else throw new Error(`unknown argument ${argument}`);
    }
    return configPath;
}

async function main() {
    const configPath = parseArguments(process.argv.slice(2));
    const config = normalizeRegistrationConfig(await readConfig(configPath));
    await manageConfiguredAssets(config);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    main().catch((error) => {
        console.error(error.stack ?? error.message);
        process.exitCode = 1;
    });
}
