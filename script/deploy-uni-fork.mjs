#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Wallet, parseEther, toQuantity } from "ethers";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { createRpcProvider } from "../tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";
import { deployUni } from "./deploy-uni.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localRpcUrl = process.env.T02_LOCAL_RPC_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(localRpcUrl ?? "")) {
    throw new Error("T02_LOCAL_RPC_URL must point to localhost; refusing a public RPC");
}
const runDirectory = path.resolve(process.env.T02_RUN_DIR ?? "");
const outputRoot = path.join(ROOT, "deployments/fork-test");
if (!runDirectory.startsWith(`${outputRoot}${path.sep}`)) {
    throw new Error("T02_RUN_DIR must be inside deployments/fork-test/");
}
const provider = createRpcProvider({
    rpcUrl: localRpcUrl,
    rpcUrlEnv: "T02_LOCAL_RPC_URL"
}, { cacheTimeout: -1 });
try {
    if (BigInt(await provider.send("eth_chainId", [])) !== 97n) {
        throw new Error("local fork must have chain ID 97");
    }
    let deployer;
    try {
        if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.COOK_DEPLOYER_PRIVATE_KEY ?? "")) {
            throw new Error();
        }
        deployer = new Wallet(process.env.COOK_DEPLOYER_PRIVATE_KEY);
    } catch {
        throw new Error("COOK_DEPLOYER_PRIVATE_KEY must be a valid 32-byte hex private key");
    }
    await provider.send("anvil_setBalance", [deployer.address, toQuantity(parseEther("100"))]);
    console.log(`Local fork deployer: ${deployer.address} (funded with 100 test BNB)`);

    const config = parseYaml(await readFile(path.join(ROOT, "deploy/uniswap-v4.yaml"), "utf8"));
    Object.assign(config, {
        rpcUrlEnv: "T02_LOCAL_RPC_URL",
        deployerPrivateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
        confirmations: 1,
        output: path.relative(ROOT, path.join(runDirectory, "uniswap-v4.json"))
    });
    const configPath = path.join(runDirectory, "uniswap-v4.yaml");
    await writeFile(configPath, stringifyYaml(config), { mode: 0o600 });
    await deployUni({ configPath, environment: process.env });
} catch (error) {
    console.error(`Local Uniswap deployment failed: ${deploymentErrorSummary(error).message}`);
    process.exitCode = 1;
} finally {
    await provider.destroy();
}
