#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Contract, Wallet, getAddress } from "ethers";
import { EnvHttpProxyAgent, fetch } from "undici";

import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ABI = [
    "function admin() view returns (address)",
    "function isRegistered(address asset) view returns (bool)",
    "function registerAssets(address[] assets) returns (uint256 added, uint256 skipped)",
    "function unregisterAssets(address[] assets) returns (uint256 removed, uint256 skipped)",
    "event AssetsRegistered(uint256 requested, uint256 added, uint256 skipped)",
    "event AssetsUnregistered(uint256 requested, uint256 removed, uint256 skipped)"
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
    let normalized;
    try { normalized = getAddress(requiredString(value, field)); }
    catch { throw new Error(`${field} must be a valid token address`); }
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
        tokensApiTimeoutMs: positiveInteger(raw.tokensApiTimeoutMs ?? 15000, "tokensApiTimeoutMs", 2_147_483_647),
        tokensApiMaxAttempts: positiveInteger(raw.tokensApiMaxAttempts ?? 3, "tokensApiMaxAttempts", 5),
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

async function registryContext(config, provider) {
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
    return { registry, admin };
}

async function validateRegistrationAssets(assets, provider) {
    for (const assetBatch of batches(assets, 20)) {
        await Promise.all(assetBatch.map(async asset => {
            if (await provider.getCode(asset) === "0x") {
                throw new Error(`stock token has no code at ${asset}`);
            }
            let decimals;
            try { decimals = await new Contract(asset, ["function decimals() view returns (uint8)"], provider).decimals(); }
            catch { throw new Error(`cannot read stock token decimals at ${asset}`); }
            if (decimals !== 18n) throw new Error(`stock token decimals must be 18 at ${asset}`);
        }));
    }
}

async function updateRegistry(config, provider, { registry, admin }) {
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
    let skippedDuringWrite = 0;
    const assetBatches = batches(pending, config.batchSize);
    for (let index = 0; index < assetBatches.length; ++index) {
        const assetBatch = assetBatches[index];
        const transaction = config.operation === "register"
            ? await registry.registerAssets(assetBatch)
            : await registry.unregisterAssets(assetBatch);
        console.log(`Batch ${index + 1}/${assetBatches.length} submitted: ${transaction.hash}`);
        const receipt = await transaction.wait(config.confirmations);
        if (receipt?.status !== 1) throw new Error(`asset batch ${index + 1} reverted or has no receipt`);
        const verified = await Promise.all(
            assetBatch.map((asset_) => registry.isRegistered(asset_, { blockTag: receipt.blockNumber }))
        );
        const expectedState = config.operation === "register";
        if (verified.some((actualState) => actualState !== expectedState)) {
            throw new Error(`asset batch ${index + 1} failed post-write verification`);
        }
        const eventName = config.operation === "register" ? "AssetsRegistered" : "AssetsUnregistered";
        const events = receipt.logs.filter(log => log.address.toLowerCase() === config.assetRegistry.toLowerCase())
            .flatMap(log => { try { const event = registry.interface.parseLog(log); return event?.name === eventName ? [event] : []; } catch { return []; } });
        if (events.length !== 1 || events[0].args.requested !== BigInt(assetBatch.length)) {
            throw new Error(`asset batch ${index + 1} is missing its registry summary event`);
        }
        const actualChanged = config.operation === "register" ? events[0].args.added : events[0].args.removed;
        const actualSkipped = events[0].args.skipped;
        if (actualChanged + actualSkipped !== BigInt(assetBatch.length)) {
            throw new Error(`asset batch ${index + 1} has inconsistent registry counts`);
        }
        changed += Number(actualChanged);
        skippedDuringWrite += Number(actualSkipped);
        console.log(
            `Batch ${index + 1}/${assetBatches.length}: `
                + `${actualChanged} ${config.operation === "register" ? "added" : "removed"}, ${actualSkipped} skipped `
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
        skippedDuringWrite,
        changed
    };
    console.log(`Asset update complete: ${JSON.stringify(result)}`);
    return result;
}

export async function manageConfiguredAssets(config) {
    const provider = createRpcProvider(config, { cacheTimeout: -1, pollingInterval: 100 });
    try {
        const context = await registryContext(config, provider);
        if (config.operation === "register") await validateRegistrationAssets(config.uniqueAssets, provider);
        return await updateRegistry(config, provider, context);
    } finally {
        await provider.destroy();
    }
}

export function extractStoveShareAssets(payload, chainId) {
    const data = payload?.data;
    if (payload?.code !== 0 || data?.chain_id !== chainId) {
        throw new Error("Stove tokens API did not return success for the configured chain ID");
    }
    if (!Array.isArray(data.tokens) || data.tokens.length === 0
        || !Number.isSafeInteger(data.total) || data.total !== data.tokens.length) {
        throw new Error("Stove tokens API must return a complete non-empty token list matching total");
    }
    const addresses = [];
    for (const [index, token] of data.tokens.entries()) {
        if (token?.token_type !== "share" || !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255) {
            throw new Error(`Stove tokens[${index}] must be a share token with integer decimals`);
        }
        if (token.decimals === 18) addresses.push(address(token.token_address, `Stove tokens[${index}].token_address`));
    }
    if (addresses.length === 0) throw new Error("Stove tokens API returned no 18-decimal share tokens");
    return { total: data.total, matched: addresses.length,
        assets: [...new Map(addresses.map(asset => [asset.toLowerCase(), asset])).values()] };
}

function tokensApiConfig(raw, environment) {
    const urlEnv = requiredString(raw.tokensApiUrlEnv ?? "STOVE_TOKENS_API_URL", "tokensApiUrlEnv");
    let url;
    try { url = new URL(requiredString(environment[urlEnv], urlEnv)); }
    catch { throw new Error(`${urlEnv} must contain the full Stove tokens API URL`); }
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.hash) {
        throw new Error(`${urlEnv} must be HTTPS (or localhost HTTP) without embedded credentials or fragment`);
    }
    return { url, timeoutMs: positiveInteger(raw.tokensApiTimeoutMs ?? 15000, "tokensApiTimeoutMs", 2_147_483_647),
        attempts: positiveInteger(raw.tokensApiMaxAttempts ?? 3, "tokensApiMaxAttempts", 5) };
}

async function fetchTokens(api, request) {
    let dispatcher;
    try { dispatcher = new EnvHttpProxyAgent(); }
    catch { throw new Error("Invalid HTTP_PROXY or HTTPS_PROXY configuration"); }
    try {
        for (let attempt = 1; attempt <= api.attempts; attempt++) {
            let response;
            try { response = await request(api.url, { method: "GET", dispatcher, redirect: "error", signal: AbortSignal.timeout(api.timeoutMs) }); }
            catch { /* A failed GET may be retried; raw network errors can contain credentials. */ }
            if (response?.ok) {
                try { return await response.json(); }
                catch (error) {
                    if (error instanceof SyntaxError) throw new Error("Stove tokens API response is not valid JSON");
                    // A timeout or connection failure while reading the body is also a failed GET.
                    response = undefined;
                }
            }
            // A disconnected error response can reject cancellation; retain its HTTP retry decision.
            try { await response?.body?.cancel(); } catch { /* Best-effort response cleanup. */ }
            const status = response?.status;
            const retryable = response === undefined || status === 429 || status >= 500;
            if (!retryable || attempt === api.attempts) {
                throw new Error(`Stove tokens API request failed after ${attempt} attempt(s)${status === undefined ? "; check network, proxy and timeout" : ` (HTTP ${status})`}`);
            }
            console.warn(`WARN Stove tokens API GET attempt ${attempt}/${api.attempts} failed; retrying`);
            await delay(250 * 2 ** (attempt - 1));
        }
    } finally { await dispatcher.close(); }
}

async function appendAssets(configPath, original, assets) {
    if (await readFile(configPath, "utf8") !== original) throw new Error("Asset config changed during sync; retry with the latest file");
    const updated = `${JSON.stringify({ ...JSON.parse(original), assets }, null, 2)}\n`;
    const temporary = `${configPath}.${randomUUID()}.tmp`;
    try {
        const mode = (await stat(configPath)).mode & 0o777;
        await writeFile(temporary, updated, { flag: "wx", mode });
        await rename(temporary, configPath);
    } finally { await rm(temporary, { force: true }); }
    return updated;
}

export async function runRegistration(configPath = "deploy/stove-assets.json", environment = process.env, { request = fetch } = {}) {
    const absolute = path.resolve(REPOSITORY_ROOT, configPath);
    const lockPath = `${absolute}.lock`;
    let lock;
    try { lock = openSync(lockPath, "wx", 0o600); }
    catch (error) {
        if (error.code === "EEXIST") throw new Error("Asset sync already locked; check the config .lock PID before retrying or removing a stale lock");
        throw new Error("Cannot create asset config lock; check the config path and directory permissions");
    }
    const cleanupLock = () => {
        try { unlinkSync(lockPath); }
        catch (error) {
            if (error.code !== "ENOENT") throw new Error("Cannot remove asset config lock; check directory permissions");
        }
    };
    const cleanupOnExit = () => {
        try { cleanupLock(); } catch (error) { console.error(error.message); }
    };
    process.once("exit", cleanupOnExit);
    // ponytail: one registration per config; SIGKILL requires checking the PID before removing a stale lock.
    try {
        writeFileSync(lock, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`);
        const original = await readFile(absolute, "utf8");
        const raw = JSON.parse(original);
        const config = normalizeRegistrationConfig(raw, environment);
        if (config.operation !== "register") throw new Error("Registration entry only accepts operation register; use unregister-stove-assets.mjs for manual removals");
        const extracted = extractStoveShareAssets(await fetchTokens(tokensApiConfig(raw, environment), request), config.chainId);
        const known = new Set(config.uniqueAssets.map(asset => asset.toLowerCase()));
        const addedAssets = extracted.assets.filter(asset => !known.has(asset.toLowerCase()));
        const assets = [...raw.assets, ...addedAssets];
        const merged = normalizeRegistrationConfig({ ...raw, assets }, environment);
        const provider = createRpcProvider(config, { cacheTimeout: -1, pollingInterval: 100 });
        try {
            const context = await registryContext(config, provider);
            await validateRegistrationAssets(merged.uniqueAssets, provider);
            const expected = addedAssets.length ? await appendAssets(absolute, original, assets) : original;
            const persisted = await readFile(absolute, "utf8");
            if (persisted !== expected) throw new Error("Asset config changed during sync; refusing to submit transactions");
            const sync = { apiTotal: extracted.total, matched: extracted.matched, previousCount: config.uniqueAssets.length,
                addedCount: addedAssets.length, totalCount: merged.uniqueAssets.length, addedAssets };
            console.log(`Stove asset sync complete: ${JSON.stringify(sync)}`);
            // Re-read the saved list so registration always uses the reviewable JSON artifact.
            const registration = await updateRegistry(normalizeRegistrationConfig(JSON.parse(persisted), environment), provider, context);
            return { sync, registration };
        } finally { await provider.destroy(); }
    } finally {
        try { closeSync(lock); } finally {
            try { cleanupLock(); }
            finally { process.removeListener("exit", cleanupOnExit); }
        }
    }
}

export function parseArguments(argv) {
    let configPath = "deploy/stove-assets.json";
    let provided = false;
    for (let index = 0; index < argv.length; ++index) {
        const argument = argv[index];
        if (argument !== "--config" || provided || !argv[index + 1]?.trim() || argv[index + 1].startsWith("--")) {
            throw new Error("Use --config FILE once; unknown or incomplete argument");
        }
        configPath = argv[++index]; provided = true;
    }
    return configPath;
}

async function main() {
    const configPath = parseArguments(process.argv.slice(2));
    await runRegistration(configPath);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
        process.once(signal, () => {
            console.error(`Asset registration interrupted (${signal}); check submitted transactions before rerunning`);
            process.exit(exitCode);
        });
    }
    main().catch((error) => {
        console.error(`Asset registration failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    });
}
