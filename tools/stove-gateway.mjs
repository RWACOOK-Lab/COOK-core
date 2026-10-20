import { readFile } from "node:fs/promises";
import { Contract, ContractFactory, Wallet, getAddress, getCreateAddress, keccak256 } from "ethers";
import { parse as parseYaml } from "yaml";

export const STOVE_RELEASE_CHECKS = [
    "routerPullsGatewayInput", "userReceivesBothDirections", "noSecondFeeAsset",
    "stableAssetAndAccountingVerified", "routerImplementationReviewed",
    "realQuoteReplayAndRollbackTested", "productionAccessApproved"
];

function address(value, label) {
    let result;
    try { result = getAddress(value); } catch { throw new Error(`${label} must be an EVM address`); }
    if (BigInt(result) === 0n) throw new Error(`${label} cannot be zero`);
    return result;
}

export function normalizeStoveGateway(raw, chainId) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw) || typeof raw.enabled !== "boolean") {
        throw new Error("stoveGateway.enabled must be a boolean");
    }
    if (!raw.enabled) return null;
    if (Object.hasOwn(raw, "assetToken") || Object.hasOwn(raw, "assetTokens")) {
        throw new Error("Use stoveGateway.initialAssetToken for the chain's default settlement asset");
    }
    const result = {
        enabled: true,
        router: address(raw.router, "stoveGateway.router"),
        initialAssetToken: address(raw.initialAssetToken, "stoveGateway.initialAssetToken"),
        owner: address(raw.owner, "stoveGateway.owner")
    };
    if (result.initialAssetToken === result.router) throw new Error("Stove router and initialAssetToken must differ");
    if (raw.additionalAssetToken !== undefined && raw.additionalAssetToken !== null) {
        result.additionalAssetToken = address(raw.additionalAssetToken, "stoveGateway.additionalAssetToken");
        if ([result.router, result.initialAssetToken].includes(result.additionalAssetToken)) {
            throw new Error("Stove additionalAssetToken must differ from router and initialAssetToken");
        }
    }
    if (BigInt(chainId) === 56n) {
        for (const key of STOVE_RELEASE_CHECKS) {
            if (raw.releaseGate?.[key] !== true) throw new Error(`Stove production release gate is unverified: ${key}`);
        }
        if (typeof raw.releaseGate.evidencePath !== "string" || !raw.releaseGate.evidencePath.trim()) {
            throw new Error("Stove production release gate requires evidencePath");
        }
        result.releaseGate = { ...raw.releaseGate };
    }
    return result;
}

// Deployment inputs stay fixed even when the owner later changes the allowlist.
// Evidence can be completed without changing those contract addresses.
export function stoveGatewayIdentity(config) {
    if (!config) return {};
    const { enabled, router, initialAssetToken, owner, additionalAssetToken } = config;
    return { stoveGateway: { enabled, router, initialAssetToken, owner,
        ...(additionalAssetToken ? { additionalAssetToken } : {}) } };
}

export async function preflightStoveGateway(config, provider) {
    if (!config) return null;
    const [routerCode, assetCode, additionalCode] = await Promise.all([
        provider.getCode(config.router), provider.getCode(config.initialAssetToken),
        ...(config.additionalAssetToken ? [provider.getCode(config.additionalAssetToken)] : [])
    ]);
    if (routerCode === "0x") throw new Error("Stove router has no deployed code");
    if (assetCode === "0x") throw new Error("Stove initialAssetToken has no deployed code");
    if (additionalCode === "0x") throw new Error("Stove additionalAssetToken has no deployed code");
    return { routerCodeHash: keccak256(routerCode), initialAssetTokenCodeHash: keccak256(assetCode),
        ...(config.additionalAssetToken ? { additionalAssetTokenCodeHash: keccak256(additionalCode) } : {}) };
}

export async function validateStoveEvidence(config, chainId, codeHashes, expected) {
    if (BigInt(chainId) !== 56n) return;
    for (const key of STOVE_RELEASE_CHECKS) {
        if (config.releaseGate?.[key] !== true) throw new Error(`Stove production release gate is unverified: ${key}`);
    }
    let evidence;
    try { evidence = parseYaml(await readFile(config.releaseGate.evidencePath, "utf8")); }
    catch { throw new Error("Cannot read Stove production evidence YAML"); }
    if (evidence?.chainId !== 56) throw new Error("Stove evidence chainId mismatch");
    for (const [key, value] of Object.entries({
        router: config.router, initialAssetToken: config.initialAssetToken,
        ...(config.additionalAssetToken ? { additionalAssetToken: config.additionalAssetToken } : {}),
        ...(expected ? { gateway: expected.gateway, deployer: expected.deployer } : {})
    })) {
        if (address(evidence[key], `evidence.${key}`) !== value) throw new Error(`Stove evidence ${key} mismatch`);
    }
    if (expected && evidence.deploymentNonce !== expected.nonce) throw new Error("Stove evidence deploymentNonce mismatch");
    if (config.additionalAssetToken && !/^0x[0-9a-fA-F]{64}$/.test(codeHashes.additionalAssetTokenCodeHash ?? "")) {
        throw new Error("Stove additionalAssetToken requires explicit code hash evidence");
    }
    for (const [key, value] of Object.entries(codeHashes)) {
        if (JSON.stringify(evidence[key]) !== JSON.stringify(value)) throw new Error(`Stove evidence ${key} mismatch`);
    }
    if (typeof evidence.verifiedAt !== "string" || Number.isNaN(Date.parse(evidence.verifiedAt))) {
        throw new Error("Stove evidence requires verifiedAt");
    }
    for (const key of STOVE_RELEASE_CHECKS) {
        if (evidence.checks?.[key]?.verified !== true || typeof evidence.checks[key].evidence !== "string"
            || evidence.checks[key].evidence.trim().length < 10) {
            throw new Error(`Missing substantive Stove evidence for ${key}`);
        }
    }
}

async function ensureGatewayTransaction({ config, provider, state, record, wallet, key, label, data, save }) {
    let step = record[key];
    if (step?.status === "confirmed") return;
    const call = { to: record.address, data, value: 0n, chainId: config.chainId, type: 0 };
    if (!step) {
        const transaction = await wallet.populateTransaction(call);
        const signed = await wallet.signTransaction(transaction);
        step = { status: "submitted", transactionHash: keccak256(signed), transactionRequest: {
            nonce: transaction.nonce, gasLimit: transaction.gasLimit.toString(), gasPrice: transaction.gasPrice.toString()
        } };
        record[key] = step;
        // Save only the unsigned fields needed to reconstruct this exact administrative transaction.
        await save();
    }
    const request = step.transactionRequest;
    if (!request) throw new Error(`${label} checkpoint is missing its transaction request`);
    const signed = await wallet.signTransaction({ ...call, nonce: request.nonce, gasLimit: request.gasLimit, gasPrice: request.gasPrice });
    if (keccak256(signed) !== step.transactionHash) throw new Error(`${label} recorded transaction does not match configuration`);
    if (await provider.getTransaction(step.transactionHash) === null) await provider.broadcastTransaction(signed);
    const receipt = await provider.waitForTransaction(step.transactionHash, config.confirmations);
    if (!receipt) throw new Error(`${label} not confirmed; rerun with the same checkpoint to resume`);
    if (receipt.status !== 1) throw new Error(`${label} reverted; inspect the checkpoint transactionHash before retrying`);
    if (receipt.hash !== step.transactionHash || getAddress(receipt.to) !== record.address || getAddress(receipt.from) !== wallet.address) {
        throw new Error(`${label} receipt does not match the recorded Gateway operation`);
    }
    Object.assign(step, { status: "confirmed", blockNumber: receipt.blockNumber });
    if (!state.transactions.some(item => item.hash === receipt.hash)) {
        state.transactions.push({ label, hash: receipt.hash, blockNumber: receipt.blockNumber, status: receipt.status });
    }
    await save();
}

export async function ensureStoveGateway(context, artifact, save) {
    const { config, provider, state } = context;
    const gatewayConfig = config.stoveGateway;
    const wallet = new Wallet(config.privateKey, provider);
    const additionalAssetToken = gatewayConfig.additionalAssetToken;
    const constructorOwner = additionalAssetToken ? wallet.address : gatewayConfig.owner;
    const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, wallet);
    const transaction = await factory.getDeployTransaction(
        gatewayConfig.router, gatewayConfig.initialAssetToken, constructorOwner
    );
    const creationCodeHash = keccak256(transaction.data);
    let record = state.contracts.stoveGateway;
    if (record && record.creationCodeHash !== creationCodeHash) throw new Error("CookStoveGateway creation code changed");
    const previouslyConfirmed = record?.status === "confirmed";
    if (!record) {
        const nonce = await provider.getTransactionCount(wallet.address, "pending");
        const predicted = getCreateAddress({ from: wallet.address, nonce });
        const check = async () => {
            const hashes = await preflightStoveGateway(gatewayConfig, provider);
            await validateStoveEvidence(gatewayConfig, config.chainId, hashes, {
                gateway: predicted, deployer: wallet.address, nonce
            });
            if (await provider.getTransactionCount(wallet.address, "pending") !== nonce) {
                throw new Error("Stove deployment nonce changed; redo preflight before broadcasting");
            }
        };
        await check();
        const populated = await wallet.populateTransaction({ ...transaction, nonce });
        const signed = await wallet.signTransaction(populated);
        await check();
        record = { address: predicted, creationCodeHash, transactionHash: keccak256(signed), status: "submitted", constructorOwner,
            ...(additionalAssetToken ? { additionalAssetToken } : {}) };
        state.contracts.stoveGateway = record;
        // Persist the identity before broadcasting so a lost RPC response cannot cause
        // another Gateway to be deployed on the next run. Never persist signed payloads.
        await save();
        await provider.broadcastTransaction(signed);
    }
    if (!previouslyConfirmed && record.deployedAtBlock === undefined) {
        const receipt = await provider.waitForTransaction(record.transactionHash, config.confirmations);
        if (!receipt) throw new Error("Stove deployment not confirmed; inspect the checkpoint transactionHash before retrying");
        if (receipt.status !== 1) throw new Error("Stove deployment reverted; inspect the checkpoint before retrying");
        if (getAddress(receipt.contractAddress) !== record.address) throw new Error("Stove deployment address mismatch");
        record.deployedAtBlock = receipt.blockNumber;
        if (!state.transactions.some((item) => item.hash === receipt.hash)) {
            state.transactions.push({ label: "CookStoveGateway", hash: receipt.hash, blockNumber: receipt.blockNumber, status: receipt.status });
        }
    }
    const runtime = await provider.getCode(record.address);
    if (runtime === "0x") throw new Error("CookStoveGateway has no runtime code");
    const runtimeCodeHash = keccak256(runtime);
    if (record.runtimeCodeHash && record.runtimeCodeHash !== runtimeCodeHash) throw new Error("CookStoveGateway runtime changed");
    const gateway = new Contract(record.address, artifact.abi, provider);
    let [router, initialAssetSupported, owner, paused, additionalAssetSupported] = await Promise.all([
        gateway.stoveRouter(), gateway.isSupportedAsset(gatewayConfig.initialAssetToken), gateway.owner(), gateway.paused(),
        ...(additionalAssetToken ? [gateway.isSupportedAsset(additionalAssetToken)] : [])
    ]);
    if (router !== gatewayConfig.router) throw new Error("CookStoveGateway immutable bindings mismatch");
    if (!previouslyConfirmed) {
        if (paused || !initialAssetSupported || (!additionalAssetToken && owner !== gatewayConfig.owner)) {
            throw new Error("CookStoveGateway initial owner/paused/allowlist mismatch");
        }
        if (additionalAssetToken) {
            if (owner !== wallet.address && owner !== gatewayConfig.owner) throw new Error("CookStoveGateway initialization has an unexpected owner");
            if (owner !== wallet.address && (!record.assetSupportTransaction || !additionalAssetSupported)) {
                throw new Error("CookStoveGateway additional asset setup requires deployer ownership; cannot recover missing initialization permission");
            }
            Object.assign(record, { runtimeCodeHash, router, constructorOwner, initialAssetToken: gatewayConfig.initialAssetToken,
                initialAssetSupported, additionalAssetToken, additionalAssetSupported, owner, paused });
            await save();
            await ensureGatewayTransaction({ config, provider, state, record, wallet, save,
                key: "assetSupportTransaction", label: "CookStoveGateway:setAssetSupported",
                data: gateway.interface.encodeFunctionData("setAssetSupported", [additionalAssetToken, true]) });
            if (!await gateway.isSupportedAsset(additionalAssetToken)) throw new Error("CookStoveGateway additional asset initialization was not preserved");
            owner = await gateway.owner();
            if (owner !== wallet.address && owner !== gatewayConfig.owner) throw new Error("CookStoveGateway initialization has an unexpected owner");
            if (owner !== gatewayConfig.owner || record.ownershipTransferTransaction) {
                await ensureGatewayTransaction({ config, provider, state, record, wallet, save,
                    key: "ownershipTransferTransaction", label: "CookStoveGateway:transferOwnership",
                    data: gateway.interface.encodeFunctionData("transferOwnership", [gatewayConfig.owner]) });
            }
            [initialAssetSupported, additionalAssetSupported, owner, paused] = await Promise.all([
                gateway.isSupportedAsset(gatewayConfig.initialAssetToken), gateway.isSupportedAsset(additionalAssetToken), gateway.owner(), gateway.paused()
            ]);
            if (!initialAssetSupported || !additionalAssetSupported || owner !== gatewayConfig.owner || paused) {
                throw new Error("CookStoveGateway final owner/paused/allowlist mismatch");
            }
        }
    }
    Object.assign(record, { status: "confirmed", runtimeCodeHash, router, constructorOwner,
        initialAssetToken: gatewayConfig.initialAssetToken, initialAssetSupported, owner, paused,
        ...(additionalAssetToken ? { additionalAssetToken, additionalAssetSupported } : {}) });
    await save();
    console.log(`CookStoveGateway: ${record.address}`);
    return record;
}
