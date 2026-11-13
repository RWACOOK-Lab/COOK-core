#!/usr/bin/env node

import { link, open, readFile, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { Transaction, Wallet, getAddress, keccak256 } from "ethers";
import { parse as parseYaml } from "yaml";
import { readDeploymentConfig } from "./deploy-core.mjs";
import { quickTradeDeployment, quickTradeManifest, validateQuickTradePlan, verifyQuickTradeDependencies } from "./deploy-quick-trade.mjs";
import { createRpcProvider, normalizeRpcTimeout } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

async function readOptional(file) {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function syncDirectory(directory) {
    const handle = await open(directory, "r");
    try { await handle.sync(); }
    finally { await handle.close(); }
}

// Publish complete JSON without overwriting an existing plan, journal or receipt.
async function publishJSON(file, value, mode) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
        try {
            await handle.writeFile(JSON.stringify(value, null, 2) + "\n");
            await handle.chmod(mode);
            await handle.sync();
        } finally { await handle.close(); }
        await link(temporary, file);
    } finally { await unlink(temporary); }
    // File fsync alone does not persist the new directory entry after a crash.
    await syncDirectory(dirname(file));
}

export async function readQuickDeploymentConfig(file, projectRoot = ROOT) {
    const raw = parseYaml(await readFile(resolve(projectRoot, file), "utf8"));
    const fields = ["schemaVersion", "coreConfig", "deploymentFile", "owner", "exchanges", "receiptTimeoutMs"];
    if (!raw || raw.schemaVersion !== 1 || Object.keys(raw).some(key => !fields.includes(key))
        || typeof raw.coreConfig !== "string" || typeof raw.deploymentFile !== "string") {
        throw new Error("QuickTrade config requires schemaVersion 1, coreConfig and deploymentFile");
    }
    const reportFile = resolve(projectRoot, raw.deploymentFile);
    const local = relative(resolve(projectRoot, "deployments"), reportFile);
    if (!local || local.startsWith(`..${sep}`) || local === ".." || local.startsWith(sep) || !local.endsWith(".json")) {
        throw new Error("QuickTrade deploymentFile must be inside deployments/");
    }
    const { raw: core } = await readDeploymentConfig(resolve(projectRoot, raw.coreConfig));
    const report = JSON.parse(await readFile(reportFile, "utf8"));
    if (![56, 97].includes(core.chainId) || report.chainId !== core.chainId || report.schemaVersion !== 3 || report.status !== "complete") {
        throw new Error("QuickTrade config must reference a completed deployment on the configured chain");
    }
    const exchanges = raw.exchanges;
    if (!Array.isArray(exchanges) || exchanges.length > 32 || exchanges.some((value, i) => !Number.isInteger(value)
        || value < 0 || value > 65535 || (i > 0 && exchanges[i - 1] >= value))) {
        throw new Error("QuickTrade exchanges must be sorted distinct uint16 values (at most 32)");
    }
    for (const name of ["rpcUrlEnv", "deployerPrivateKeyEnv"]) {
        if (typeof core[name] !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(core[name])) throw new Error(`Invalid ${name}`);
    }
    if (!Number.isSafeInteger(core.confirmations) || core.confirmations < 1) throw new Error("Invalid confirmations");
    const owner = getAddress(raw.owner ?? core.stoveGateway?.owner);
    if (BigInt(owner) === 0n) throw new Error("QuickTrade owner must be nonzero");
    const directory = dirname(reportFile);
    return {
        report, reportFile, owner, exchanges, chainId: core.chainId,
        rpcUrlEnv: core.rpcUrlEnv, privateKeyEnv: core.deployerPrivateKeyEnv,
        rpcTimeoutMs: normalizeRpcTimeout(core.rpcTimeoutMs), confirmations: core.confirmations,
        receiptTimeoutMs: normalizeRpcTimeout(raw.receiptTimeoutMs ?? 120_000),
        planFile: join(directory, "quick-trade-plan.json"),
        journalFile: join(directory, ".quick-trade-transaction.json"),
        manifestFile: join(directory, "quick-trade.json"),
        lockFile: join(directory, ".quick-trade.lock")
    };
}

function assertPlanConfig(plan, config, bindings) {
    validateQuickTradePlan(plan);
    if (plan.chainId !== config.chainId || getAddress(plan.owner) !== config.owner || String(plan.exchanges) !== String(config.exchanges)
        || Object.entries(bindings).some(([key, value]) => getAddress(plan.bindings[key]) !== value)) {
        throw new Error("Existing QuickTrade plan differs from current config; recover the original deployment before changing it");
    }
}

export async function deployConfiguredQuickTrade({ configPath, broadcast = false, projectRoot = ROOT, environment = process.env, provider: supplied }) {
    const config = await readQuickDeploymentConfig(configPath, projectRoot);
    const provider = supplied ?? createRpcProvider({ rpcUrl: environment[config.rpcUrlEnv], rpcUrlEnv: config.rpcUrlEnv,
        rpcTimeoutMs: config.rpcTimeoutMs }, { cacheTimeout: -1 });
    let lock;
    try {
        try { lock = await open(config.lockFile, "wx", 0o600); }
        catch (error) {
            if (error.code === "EEXIST") throw new Error("QuickTrade deployment is locked; check the running process before removing .quick-trade.lock");
            throw error;
        }
        await lock.writeFile(JSON.stringify({ pid: process.pid, chainId: config.chainId }) + "\n");
        const bindings = await verifyQuickTradeDependencies(provider, config.report);
        let plan = await readOptional(config.planFile);
        const manifest = await readOptional(config.manifestFile);
        let journal = await readOptional(config.journalFile);
        if (!plan) {
            if (manifest || journal) throw new Error("QuickTrade deployment evidence exists without its reviewed plan; refusing a second deployment");
            if (broadcast) throw new Error("Run make quick-trade-plan first and review its owner, chain and bindings");
            plan = await quickTradeDeployment(provider, config.report, config.owner, config.exchanges, projectRoot);
            await publishJSON(config.planFile, plan, 0o600);
        }
        assertPlanConfig(plan, config, bindings);
        if (manifest) {
            const verified = await quickTradeManifest(provider, plan, manifest.transactionHash);
            if (Object.keys(manifest).length !== Object.keys(verified).length
                || Object.entries(verified).some(([key, value]) => manifest[key] !== value)) {
                throw new Error("Saved QuickTrade manifest differs from its verified deployment");
            }
            return { ...verified, action: "already_deployed", manifestFile: config.manifestFile };
        }
        if (!broadcast) {
            return { status: journal ? "transaction_recorded" : "planned", chainId: config.chainId, owner: plan.owner,
                exchanges: plan.exchanges, bindings: plan.bindings, calldataHash: plan.calldataHash,
                planFile: config.planFile, manifestFile: config.manifestFile, transactionHash: journal?.hash };
        }
        if (!journal) {
            const key = environment[config.privateKeyEnv];
            if (typeof key !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`Invalid or missing ${config.privateKeyEnv}`);
            const wallet = new Wallet(key, provider);
            const request = await wallet.populateTransaction({ ...plan.transaction, chainId: config.chainId });
            const signedTransaction = await wallet.signTransaction(request);
            journal = { chainId: config.chainId, calldataHash: plan.calldataHash, hash: keccak256(signedTransaction), signedTransaction };
            // Persist the exact signed transaction before the first network write.
            await publishJSON(config.journalFile, journal, 0o600);
        }
        const tx = Transaction.from(journal.signedTransaction);
        if (!tx.isSigned() || tx.chainId !== BigInt(config.chainId) || tx.to !== null || tx.value !== 0n
            || tx.data !== plan.transaction.data || tx.hash !== journal.hash || journal.calldataHash !== plan.calldataHash
            || journal.chainId !== config.chainId) throw new Error("Saved QuickTrade transaction does not match its reviewed plan");
        // Also covers a retry after the prior directory sync failed before broadcasting.
        const recorded = await open(config.journalFile, "r");
        try { await recorded.sync(); }
        finally { await recorded.close(); }
        await syncDirectory(dirname(config.journalFile));
        let receipt = await provider.getTransactionReceipt(tx.hash);
        if (!receipt) {
            const visible = await provider.getTransaction(tx.hash);
            if (!visible) {
                if (await provider.getTransactionCount(tx.from, "latest") > tx.nonce) {
                    throw new Error("Deployment nonce was consumed without a visible matching receipt; inspect the recorded transaction, do not redeploy");
                }
                // Re-running only re-broadcasts these exact bytes: never choose a new nonce.
                await provider.broadcastTransaction(journal.signedTransaction);
            }
        }
        receipt = await provider.waitForTransaction(tx.hash, config.confirmations, config.receiptTimeoutMs);
        if (!receipt) throw new Error("Deployment is still pending; rerun the same command to recover the recorded transaction");
        if (receipt.status !== 1) throw new Error("Recorded deployment reverted; inspect its receipt before starting a different deployment");
        const verified = await quickTradeManifest(provider, plan, tx.hash);
        await publishJSON(config.manifestFile, verified, 0o644);
        return { ...verified, action: "deployed", manifestFile: config.manifestFile };
    } finally {
        try {
            if (lock) {
                await lock.close();
                await unlink(config.lockFile);
            }
        } finally { if (!supplied) await provider.destroy(); }
    }
}

async function main() {
    const { values } = parseArgs({ options: { config: { type: "string" }, broadcast: { type: "boolean", default: false } } });
    if (!values.config) throw new Error("--config is required");
    const result = await deployConfiguredQuickTrade({ configPath: values.config, broadcast: values.broadcast });
    console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(`QuickTrade deployment failed: ${deploymentErrorSummary(error).message}`);
        process.exitCode = 1;
    });
}
