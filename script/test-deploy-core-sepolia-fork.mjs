#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Contract, Wallet, getAddress } from "ethers";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { deployConfiguredNetwork } from "./deploy-core.mjs";
import {
    manageConfiguredAssets,
    normalizeRegistrationConfig
} from "./register-stove-assets.mjs";
import { createRpcProvider } from "../tools/rpc-provider.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localRpcUrl = requiredEnv("COOK_FORK_RPC_URL");
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(localRpcUrl)) {
    throw new Error("COOK_FORK_RPC_URL must point to localhost; refusing a public RPC");
}
const privateKey = requiredEnv("COOK_DEPLOYER_PRIVATE_KEY");
const runDirectory = requiredEnv("COOK_CORE_FORK_RUN_DIR");
const relativeRunDirectory = path.relative(repositoryRoot, runDirectory);

function requiredEnv(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} must be configured`);
    return value;
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

async function assertUnauthorized(operation, message) {
    try {
        await operation();
    } catch (error) {
        assert(error.revert?.name === "Unauthorized", `${message}: unexpected revert`);
        return;
    }
    throw new Error(message);
}

function containsTransactionRecord(value) {
    if (Array.isArray(value)) return value.some(containsTransactionRecord);
    if (value === null || typeof value !== "object") return false;
    return Object.entries(value).some(
        ([key, item]) => key.toLowerCase().includes("transaction") || containsTransactionRecord(item)
    );
}

async function main() {
    await mkdir(runDirectory, { recursive: true });
    const provider = createRpcProvider(
        { rpcUrl: localRpcUrl, rpcUrlEnv: "COOK_FORK_RPC_URL" },
        { cacheTimeout: -1, pollingInterval: 50 }
    );
    try {
        const network = await provider.getNetwork();
        assert(network.chainId === 11_155_111n, `expected Sepolia, got ${network.chainId}`);

        const wallet = new Wallet(privateKey, provider);
        // Deterministic test roles are used only against the guarded local Anvil fork.
        const tradeRecipient = new Wallet(`0x${"44".repeat(32)}`, provider);
        const nextIssuanceRecipient = new Wallet(`0x${"55".repeat(32)}`, provider);
        const nextTradeRecipient = new Wallet(`0x${"66".repeat(32)}`, provider);
        assert(
            new Set([wallet.address, tradeRecipient.address, nextIssuanceRecipient.address, nextTradeRecipient.address]).size === 4,
            "deployer must differ from the local test roles"
        );
        for (const role of [tradeRecipient, nextIssuanceRecipient, nextTradeRecipient]) {
            await provider.send("anvil_setBalance", [role.address, "0xde0b6b3a7640000"]);
        }

        const baseConfig = parseYaml(
            await readFile(path.join(repositoryRoot, "deploy/config.yaml"), "utf8")
        );
        baseConfig.deployerPrivateKeyEnv = "COOK_DEPLOYER_PRIVATE_KEY";
        baseConfig.output = `${relativeRunDirectory}/output/sepolia.json`;
        baseConfig.rpcUrlEnv = "COOK_FORK_RPC_URL";
        baseConfig.confirmations = 1;
        baseConfig.initialization.issuanceFeeRecipient = wallet.address;
        baseConfig.initialization.tradeFeeRecipient = tradeRecipient.address;
        baseConfig.initialization.nativeIssuanceFee = "0.001";

        const runtimeConfigPath = path.join(runDirectory, "config.yaml");
        await writeFile(runtimeConfigPath, stringifyYaml(baseConfig), { mode: 0o600 });
        const relativeConfigPath = path.relative(repositoryRoot, runtimeConfigPath);
        const { report, reportPath, checkpointPath } = await deployConfiguredNetwork({
            configPath: relativeConfigPath,
            build: false
        });

        assert(report.schemaVersion === 3, "deployment report schema mismatch");
        assert(report.status === "complete", "core deployment did not complete");
        assert(report.configuration.issuanceFeeRecipient === wallet.address, "issuance recipient mismatch");
        assert(
            report.configuration.tradeFeeRecipient === baseConfig.initialization.tradeFeeRecipient,
            "trade recipient mismatch"
        );
        assert(report.verification.feeRecipientsVerified, "fee recipients were not verified");
        assert(report.currentFeeRecipients.issuanceFeeRecipient === wallet.address, "current issuance recipient mismatch");
        assert(report.currentFeeRecipients.tradeFeeRecipient === baseConfig.initialization.tradeFeeRecipient, "current trade recipient mismatch");
        assert(report.chainId === 11_155_111, "report chain ID mismatch");
        assert(report.deployer === wallet.address, "report deployer mismatch");
        assert(
            report.configuration.nativeIssuanceFee === "0.001",
            "human-readable native issuance fee mismatch"
        );
        assert(
            report.configuration.nativeIssuanceFeeWei === "1000000000000000",
            "native issuance fee wei conversion mismatch"
        );
        assert(report.verification.assetRegistryHasCode, "registry code was not verified");
        assert(report.verification.assetRegistryAdminVerified, "registry admin was not verified");
        assert(report.verification.immutableBindingsMatched, "immutable bindings were not verified");
        assert(report.verification.hookPermissionsMatched, "hook permissions were not verified");
        assert(!containsTransactionRecord(report), "final report contains transaction records");

        for (const [name, record] of Object.entries(report.contracts)) {
            if (typeof record !== "object" || record.address === undefined) continue;
            assert((await provider.getCode(record.address)) !== "0x", `${name} has no runtime code`);
        }
        const registryAddress = report.contracts.assetRegistry.address;
        const registry = new Contract(
            registryAddress,
            [
                "function admin() view returns (address)",
                "function isRegistered(address) view returns (bool)",
                "function registerAssets(address[]) returns (uint256,uint256)",
                "function unregisterAssets(address[]) returns (uint256,uint256)",
                "function transferAdmin(address)",
                "error Unauthorized()"
            ],
            wallet
        );
        assert(getAddress(await registry.admin()) === wallet.address, "initial registry admin mismatch");
        const assetOne = "0x0000000000000000000000000000000000001001";
        const assetTwo = "0x0000000000000000000000000000000000001002";
        const assetThree = "0x0000000000000000000000000000000000001003";
        const [added, registerSkipped] = await registry.registerAssets.staticCall(
            [assetOne, assetTwo, assetOne]
        );
        assert(added === 2n && registerSkipped === 1n, "duplicate registration was not skipped");
        await (await registry.registerAssets([assetOne, assetTwo, assetOne])).wait(1);
        assert(await registry.isRegistered(assetOne), "asset one was not registered");
        assert(await registry.isRegistered(assetTwo), "asset two was not registered");

        const [removed, unregisterSkipped] = await registry.unregisterAssets.staticCall(
            [assetOne, assetOne, assetThree]
        );
        assert(removed === 1n && unregisterSkipped === 2n, "duplicate removal was not skipped");
        await (await registry.unregisterAssets([assetOne, assetOne, assetThree])).wait(1);
        assert(!(await registry.isRegistered(assetOne)), "asset one was not removed");
        assert(await registry.isRegistered(assetTwo), "asset two should remain registered");

        const registrationEnvironment = {
            COOK_FORK_RPC_URL: localRpcUrl,
            COOK_DEPLOYER_PRIVATE_KEY: privateKey
        };
        const registerResult = await manageConfiguredAssets(
            normalizeRegistrationConfig(
                {
                    schemaVersion: 1,
                    chainId: 11_155_111,
                    rpcUrlEnv: "COOK_FORK_RPC_URL",
                    adminPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
                    assetRegistry: registryAddress,
                    operation: "register",
                    confirmations: 1,
                    batchSize: 2,
                    assets: [assetOne, assetTwo, assetOne]
                },
                registrationEnvironment
            )
        );
        assert(registerResult.changed === 1, "management script register count mismatch");
        const unregisterResult = await manageConfiguredAssets(
            normalizeRegistrationConfig(
                {
                    schemaVersion: 1,
                    chainId: 11_155_111,
                    rpcUrlEnv: "COOK_FORK_RPC_URL",
                    adminPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
                    assetRegistry: registryAddress,
                    operation: "unregister",
                    confirmations: 1,
                    batchSize: 2,
                    assets: [assetOne, assetTwo, assetTwo]
                },
                registrationEnvironment
            )
        );
        assert(unregisterResult.changed === 2, "management script unregister count mismatch");
        assert(!(await registry.isRegistered(assetOne)), "script did not remove asset one");
        assert(!(await registry.isRegistered(assetTwo)), "script did not remove asset two");

        const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
        assert(checkpoint.schemaVersion === 3, "checkpoint schema mismatch");
        assert(checkpoint.contracts.mockSPCX18 === undefined, "core deployer deployed mockSPCX18");
        assert(checkpoint.contracts.mockSPCX8 === undefined, "core deployer deployed mockSPCX8");
        assert(checkpoint.contracts.mockSPCX6 === undefined, "core deployer deployed mockSPCX6");

        const factory = new Contract(
            report.contracts.cookFactory.address,
            [
                "function issuanceFeeRecipient() view returns (address)",
                "function tradeFeeRecipient() view returns (address)",
                "function setIssuanceFeeRecipient(address)",
                "function setTradeFeeRecipient(address)",
                "error Unauthorized()"
            ],
            wallet
        );
        await (await factory.setIssuanceFeeRecipient(nextIssuanceRecipient.address)).wait(1);
        assert(await factory.issuanceFeeRecipient() === nextIssuanceRecipient.address, "issuance recipient did not change");
        assert(await factory.tradeFeeRecipient() === tradeRecipient.address, "issuance transfer changed the trade recipient");
        await assertUnauthorized(
            () => factory.setIssuanceFeeRecipient.staticCall(wallet.address),
            "old issuance recipient retained authority"
        );
        await factory.connect(nextIssuanceRecipient).setIssuanceFeeRecipient.staticCall(wallet.address);
        await (await factory.connect(tradeRecipient).setTradeFeeRecipient(nextTradeRecipient.address)).wait(1);
        assert(await factory.tradeFeeRecipient() === nextTradeRecipient.address, "trade recipient did not change");
        assert(await factory.issuanceFeeRecipient() === nextIssuanceRecipient.address, "trade transfer changed the issuance recipient");
        await assertUnauthorized(
            () => factory.connect(tradeRecipient).setTradeFeeRecipient.staticCall(tradeRecipient.address),
            "old trade recipient retained authority"
        );
        await factory.connect(nextTradeRecipient).setTradeFeeRecipient.staticCall(tradeRecipient.address);
        await (await registry.transferAdmin(nextIssuanceRecipient.address)).wait(1);
        await assertUnauthorized(
            () => registry.transferAdmin.staticCall(wallet.address),
            "old registry admin retained authority"
        );
        await registry.connect(nextIssuanceRecipient).transferAdmin.staticCall(wallet.address);

        const roles = [wallet, tradeRecipient, nextIssuanceRecipient, nextTradeRecipient];
        const noncesBeforeResume = await Promise.all(roles.map((role) => provider.getTransactionCount(role.address, "pending")));
        const { report: resumedReport } = await deployConfiguredNetwork({
            configPath: relativeConfigPath,
            build: false
        });
        const resumedCheckpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
        assert(resumedCheckpoint.transactions.length === checkpoint.transactions.length, "resume recorded new deployment transactions");
        assert(JSON.stringify(resumedCheckpoint.system) === JSON.stringify(checkpoint.system), "resume changed the system addresses");
        assert(JSON.stringify(resumedReport.configuration) === JSON.stringify(report.configuration), "resume changed initial deployment configuration");
        assert(resumedReport.deployer === report.deployer, "resume changed the original deployer");
        for (const [name, record] of Object.entries(report.contracts)) {
            assert(resumedReport.contracts[name].address === record.address, `resume changed ${name} address`);
            assert(resumedReport.contracts[name].deployedAtBlock === record.deployedAtBlock, `resume changed ${name} deployment block`);
        }
        const rotatedRecipients = {
            issuanceFeeRecipient: nextIssuanceRecipient.address,
            tradeFeeRecipient: nextTradeRecipient.address
        };
        assert(JSON.stringify(resumedReport.currentFeeRecipients) === JSON.stringify(rotatedRecipients), "resume report missed recipient transfers");
        assert(JSON.stringify(resumedCheckpoint.currentFeeRecipients) === JSON.stringify(rotatedRecipients), "resume checkpoint missed recipient transfers");
        assert(resumedCheckpoint.config.issuanceFeeRecipient === wallet.address, "checkpoint changed the initial issuance recipient");
        assert(resumedCheckpoint.config.tradeFeeRecipient === tradeRecipient.address, "checkpoint changed the initial trade recipient");
        assert(resumedReport.contracts.assetRegistry.admin === nextIssuanceRecipient.address, "resume report missed registry admin transfer");
        assert(resumedReport.verification.assetRegistryAdminVerified, "resume did not verify the current registry admin");
        assert(!containsTransactionRecord(resumedReport), "resumed final report contains transaction records");
        const noncesAfterResume = await Promise.all(roles.map((role) => provider.getTransactionCount(role.address, "pending")));
        assert(JSON.stringify(noncesAfterResume) === JSON.stringify(noncesBeforeResume), "completed resume broadcast a transaction");

        const verification = {
            status: "passed",
            chainId: network.chainId.toString(),
            forkBlockAtStart: report.blocks.startBlock,
            completionBlock: resumedReport.blocks.completionBlock,
            assetRegistry: registryAddress,
            deployer: wallet.address,
            contracts: resumedReport.contracts,
            currentFeeRecipients: resumedReport.currentFeeRecipients,
            finalReport: reportPath,
            checkpoint: checkpointPath,
            finalReportContainsTransactions: false,
            mockTokensDeployedByCoreScript: false,
            registryBatchAddRemoveVerified: true,
            registryManagementScriptVerified: true,
            independentFeeRecipientsVerified: true,
            feeRecipientTransfersVerified: true,
            feeRecipientTransferPermissionsVerified: true,
            registryAdminTransferVerified: true,
            completedDeploymentResumeVerified: true
        };
        await writeFile(
            path.join(runDirectory, "verification.json"),
            `${JSON.stringify(verification, null, 2)}\n`,
            { mode: 0o600 }
        );
        console.log(JSON.stringify(verification, null, 2));
    } finally {
        await provider.destroy();
    }
}

main().catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
});
