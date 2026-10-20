import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, TypedDataEncoder, getAddress, keccak256, parseEther } from "ethers";

import { normalizeDeploymentConfig, readDeploymentConfig } from "../script/deploy-core.mjs";
import { assertFork, isLocalUrl } from "./stove-fork.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPONENTS = ["poolManager", "permit2", "positionDescriptor", "positionManager", "stateView"];

function check(value, message) {
    if (!value) throw new Error(message);
}

function sameAddress(actual, expected, label) {
    check(getAddress(actual) === getAddress(expected), `${label} binding mismatch`);
}

function sameHash(actual, expected, label) {
    check(/^0x[0-9a-fA-F]{64}$/.test(actual ?? "")
        && /^0x[0-9a-fA-F]{64}$/.test(expected ?? "")
        && actual.toLowerCase() === expected.toLowerCase(), `${label} hash mismatch`);
}

function manifestShape(manifest) {
    check(manifest?.schemaVersion === 2 && manifest.status === "complete" && manifest.chainId === 97,
        "forkTest.uniswapDeployment must be a complete schema 2 chain 97 manifest");
    for (const name of COMPONENTS) {
        check(manifest.contracts?.[name]?.status === "complete", `Uniswap deployment is missing completed ${name}`);
    }
    sameAddress(manifest.contracts.poolManager.address, manifest.poolManager, "manifest PoolManager");
    sameHash(manifest.contracts.poolManager.runtimeCodeHash, manifest.poolManagerRuntimeHash, "manifest PoolManager");
}

export function planForkStockFunding(settings, roleCount) {
    check(Number.isSafeInteger(roleCount) && roleCount > 0, "Invalid fork scenario role count");
    const perRole = parseEther(settings.rolePairedFunding);
    const maximum = parseEther(settings.maxStockAmount);
    const requested = perRole * BigInt(roleCount);
    check(perRole > 0n && requested <= maximum,
        "Cook scenario stock funding exceeds forkTest.maxStockAmount; reduce rolePairedFunding");
    return { perRole, requested, maximum, roleCount };
}

export function scaleForkTradeAmount(referenceWholeUnits, roleFunding) {
    // Preserve the original trade/funding ratios from the 500-stock-per-role scenario.
    check(typeof referenceWholeUnits === "bigint" && referenceWholeUnits > 0n
        && typeof roleFunding === "bigint" && roleFunding > 0n, "Invalid fork trade scale");
    const amount = referenceWholeUnits * roleFunding / 500n;
    check(amount > 0n, "Fork trade scale rounds to zero; increase rolePairedFunding");
    return amount;
}

export async function verifyForkRpcHistory(provider, assetToken, latestBlock) {
    const latest = BigInt(latestBlock);
    const historical = latest > 1024n ? latest - 1024n : 0n;
    try {
        const value = await provider.send("eth_getStorageAt", [assetToken, "0x0", `0x${historical.toString(16)}`]);
        check(/^0x[0-9a-fA-F]{64}$/.test(value ?? ""), "Invalid historical storage response");
    } catch (error) {
        const denied = error.code === "HTTP_403" ? "request denied (HTTP 403); check the provider's archive/API permissions. " : "";
        const failure = new Error(`Fork RPC cannot read historical state; ${denied}configure BSC_TESTNET_FORK_RPC_URL or forkTest.rpcUrlEnv with a historical-state-capable endpoint`);
        if (typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) failure.code = error.code;
        throw failure;
    }
    return historical;
}

export async function loadForkTestConfig(configPath = "deploy/config.yaml", env = process.env) {
    const { raw } = await readDeploymentConfig(configPath);
    check(raw.chainId === 97, "fork-test requires deployment chain ID 97");
    for (const name of [raw.rpcUrlEnv, raw.deployerPrivateKeyEnv]) {
        check(typeof name === "string" && /^[A-Z][A-Z0-9_]*$/.test(name), "RPC and deployer key settings must name environment variables");
    }
    check(raw.forkTest === undefined || (raw.forkTest !== null && typeof raw.forkTest === "object" && !Array.isArray(raw.forkTest)),
        "forkTest must be an object");
    const settings = {
        uniswapDeployment: "deployments/uniswap-v4/bsc-testnet.json",
        nativeBalance: "100", roleNativeFunding: "0.05", rolePairedFunding: "0.08", maxStockAmount: "3", ticker: "TSLAs",
        purchaseAssets: ["initial"],
        stoveConfig: "deploy/stove-fork.yaml", registrationConfig: "deploy/stove-assets.json",
        ...raw.forkTest
    };
    const upstreamRpcUrlEnv = settings.rpcUrlEnv !== undefined ? settings.rpcUrlEnv
        : typeof env.BSC_TESTNET_FORK_RPC_URL === "string" && env.BSC_TESTNET_FORK_RPC_URL.trim()
            ? "BSC_TESTNET_FORK_RPC_URL" : raw.rpcUrlEnv;
    check(typeof upstreamRpcUrlEnv === "string" && /^[A-Z][A-Z0-9_]*$/.test(upstreamRpcUrlEnv),
        "forkTest.rpcUrlEnv must name an environment variable");
    const upstreamRpcUrl = env[upstreamRpcUrlEnv];
    check(typeof upstreamRpcUrl === "string" && upstreamRpcUrl.trim().length > 0, `${upstreamRpcUrlEnv} must be configured`);
    let upstream;
    try { upstream = new URL(upstreamRpcUrl); } catch { throw new Error(`${upstreamRpcUrlEnv} must be a valid HTTP(S) URL`); }
    check(["http:", "https:"].includes(upstream.protocol), `${upstreamRpcUrlEnv} must be a valid HTTP(S) URL`);
    const { publicConfig, deployConfig } = normalizeDeploymentConfig(raw, { ...env, [raw.rpcUrlEnv]: upstreamRpcUrl });
    check(deployConfig.stoveGateway?.enabled === true, "fork-test requires stoveGateway.enabled: true");
    check(isLocalUrl(env.T02_LOCAL_RPC_URL), "T02_LOCAL_RPC_URL must point to localhost; refusing a public RPC");
    const output = path.normalize(env.T02_DEPLOYMENT_OUTPUT ?? "");
    check(!path.isAbsolute(output) && output.startsWith(`deployments${path.sep}fork-test${path.sep}`)
        && output.endsWith(".json"), "T02_DEPLOYMENT_OUTPUT must be a JSON file inside deployments/fork-test/");
    for (const name of ["nativeBalance", "roleNativeFunding", "rolePairedFunding", "maxStockAmount"]) {
        const value = settings[name];
        check(typeof value === "string" && /^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(value)
            && parseEther(value) > 0n, `forkTest.${name} must be a positive decimal string`);
    }
    check(typeof settings.ticker === "string" && /^[a-zA-Z0-9._-]{1,32}$/.test(settings.ticker), "Invalid forkTest.ticker");
    check(Array.isArray(settings.purchaseAssets) && settings.purchaseAssets.length > 0
        && settings.purchaseAssets.length <= 2 && new Set(settings.purchaseAssets).size === settings.purchaseAssets.length
        && settings.purchaseAssets.every(asset => ["initial", "additional"].includes(asset)),
    "forkTest.purchaseAssets must select distinct initial/additional settlement assets");
    check(!settings.purchaseAssets.includes("additional") || deployConfig.stoveGateway.additionalAssetToken,
        "Additional-asset purchases require stoveGateway.additionalAssetToken");
    for (const name of ["uniswapDeployment", "stoveConfig", "registrationConfig"]) {
        check(typeof settings[name] === "string" && settings[name].trim().length > 0, `forkTest.${name} must be a file path`);
    }
    const uniswapDeploymentPath = path.resolve(ROOT, settings.uniswapDeployment);
    const uniswapDeployment = JSON.parse(await readFile(uniswapDeploymentPath, "utf8"));
    manifestShape(uniswapDeployment);
    sameAddress(uniswapDeployment.poolManager, deployConfig.poolManager, "configured PoolManager");
    sameHash(uniswapDeployment.poolManagerRuntimeHash, deployConfig.poolManagerRuntimeHash, "configured PoolManager");
    return {
        raw, publicConfig, upstreamRpcUrlEnv,
        deployConfig: { ...deployConfig, rpcUrlEnv: "T02_LOCAL_RPC_URL", rpcUrl: env.T02_LOCAL_RPC_URL, confirmations: 1, output },
        uniswapDeployment, uniswapDeploymentPath, settings
    };
}

export async function verifyExistingUniswap(provider, manifest, forkBlockNumber) {
    manifestShape(manifest);
    check(isLocalUrl(provider._getConnection?.().url), "Existing Uniswap verification requires a localhost RPC");
    const forkBlock = BigInt(forkBlockNumber);
    check(forkBlock >= 0n && forkBlock <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid fork source block");
    const sourceBlock = await provider.getBlock(Number(forkBlock));
    check(sourceBlock?.number === Number(forkBlock), "Fork source block unavailable");
    await assertFork(provider, sourceBlock);
    const records = manifest.contracts;
    const receipts = [];
    for (const name of COMPONENTS) {
        const record = records[name];
        const receipt = await provider.getTransactionReceipt(record.transactionHash);
        const transaction = await provider.getTransaction(record.transactionHash);
        check(receipt?.status === 1 && Number.isSafeInteger(receipt.blockNumber) && receipt.blockNumber >= 0
            && BigInt(receipt.blockNumber) <= forkBlock && receipt.blockNumber === record.deployedAtBlock
            && receipt.contractAddress != null, `${name} deployment receipt must belong to the upstream fork history`);
        sameHash(receipt.hash, record.transactionHash, `${name} receipt transaction`);
        sameAddress(receipt.contractAddress, record.address, `${name} deployment address`);
        const block = await provider.getBlock(receipt.blockNumber);
        check(transaction !== null && transaction.chainId === 97n && transaction.to === null
            && transaction.blockNumber === receipt.blockNumber, `${name} deployment transaction mismatch`);
        sameHash(transaction.hash, record.transactionHash, `${name} deployment transaction`);
        sameHash(block?.hash, receipt.blockHash, `${name} canonical block`);
        sameHash(transaction.blockHash, block.hash, `${name} transaction block`);
        sameAddress(transaction.from, manifest.deployer, `${name} deployment signer`);
        sameHash(keccak256(transaction.data), record.creationCodeHash, `${name} creation code`);
        const code = await provider.getCode(record.address);
        check(code !== "0x", `${name} has no code at the fork source block`);
        sameHash(keccak256(code), record.runtimeCodeHash, `${name} runtime`);
        receipts.push({ name, address: record.address, hash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: block.hash });
    }
    const config = manifest.configuration;
    const wrappedCode = await provider.getCode(config?.wrappedNative);
    check(wrappedCode !== "0x", "Uniswap wrapped-native has no code");
    sameHash(keccak256(wrappedCode), config.wrappedNativeRuntimeHash, "Uniswap wrapped-native runtime");
    const bindings = [
        [manifest.poolManager, "owner", manifest.owner],
        [records.positionManager.address, "poolManager", manifest.poolManager],
        [records.positionManager.address, "permit2", records.permit2.address],
        [records.positionManager.address, "tokenDescriptor", records.positionDescriptor.address],
        [records.positionManager.address, "WETH9", config.wrappedNative],
        [records.stateView.address, "poolManager", manifest.poolManager],
        [records.positionDescriptor.address, "poolManager", manifest.poolManager],
        [records.positionDescriptor.address, "wrappedNative", config.wrappedNative]
    ];
    for (const [address, getter, expected] of bindings) {
        const contract = new Contract(address, [`function ${getter}() view returns (address)`], provider);
        sameAddress(await contract[getter](), expected, `Uniswap ${getter}`);
    }
    const descriptor = new Contract(records.positionDescriptor.address, ["function nativeCurrencyLabel() view returns (string)"], provider);
    check(await descriptor.nativeCurrencyLabel() === config.nativeCurrencyLabel, "Uniswap native currency label mismatch");
    const positionManager = new Contract(records.positionManager.address, ["function unsubscribeGasLimit() view returns (uint256)"], provider);
    check(await positionManager.unsubscribeGasLimit() === BigInt(config.unsubscribeGasLimit), "Uniswap unsubscribe gas limit mismatch");
    const permit2 = new Contract(records.permit2.address, ["function DOMAIN_SEPARATOR() view returns (bytes32)"], provider);
    sameHash(await permit2.DOMAIN_SEPARATOR(), TypedDataEncoder.hashDomain({
        name: "Permit2", chainId: 97, verifyingContract: records.permit2.address
    }), "Permit2 domain separator");
    return receipts;
}
