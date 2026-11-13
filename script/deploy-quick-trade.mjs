import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, open, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { AbiCoder, Contract, ContractFactory, getAddress, getCreateAddress, id, keccak256 } from "ethers";
import { createRpcProvider } from "../tools/rpc-provider.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const sourcePath = "src/CookQuickTradeRouter.sol";
const routerBindings = ["core", "gateway", "swapExecutor", "registry", "usdt"];
const bindingFields = [...routerBindings, "stoveRouter"];
const constructorTypes = ["address", "address", "address", "address", "uint16[]"];
const hashPattern = /^0x[0-9a-f]{64}$/;
const abiCoder = AbiCoder.defaultAbiCoder();
const exec = promisify(execFile);
const sha256 = value => createHash("sha256").update(value).digest("hex");
function sourceIdentity(build) {
    const sources = Object.entries(build.sources).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
    return `solc:${build.compiler};input-sha256:${build.inputSHA256};sources-sha256:${sha256(JSON.stringify(sources))};creation:${build.creationHash}`;
}

async function buildQuickRouter(projectRoot) {
    const directory = await mkdtemp(join(tmpdir(), "cook-quick-router-"));
    const infoPath = join(directory, "build-info");
    try {
        // Build in fresh directories so a concurrent build or old out/ cannot supply our bytecode.
        try {
            await exec("forge", ["build", sourcePath, "--no-cache", "--no-lint", "--quiet",
                "--out", join(directory, "out"), "--build-info", "--build-info-path", infoPath],
            { cwd: projectRoot, timeout: 120_000 });
        } catch {
            throw new Error("QuickTrade Router Forge build failed");
        }
        const files = await readdir(infoPath);
        if (files.length !== 1) throw new Error("Expected one QuickTrade Router compiler build record");
        const info = JSON.parse(await readFile(join(infoPath, files[0]), "utf8"));
        const compiled = info.output?.contracts?.[sourcePath]?.CookQuickTradeRouter;
        const bytecode = "0x" + (compiled?.evm?.bytecode?.object ?? "");
        if (!/^0x(?:[0-9a-f]{2})+$/i.test(bytecode) || !info.solcLongVersion || !Array.isArray(compiled.abi)) {
            throw new Error("QuickTrade Router compiler output is missing creation bytecode or ABI");
        }
        const { language, sources, settings } = info.input;
        const metadata = JSON.parse(compiled.metadata);
        const sourceHashes = Object.fromEntries(Object.entries(metadata.sources).map(([path, source]) => {
            if (typeof sources[path]?.content !== "string" || id(sources[path].content) !== source.keccak256) {
                throw new Error(`QuickTrade Router compiler source mismatch: ${path}`);
            }
            return [path, source.keccak256];
        }));
        if (!sourceHashes[sourcePath]) throw new Error("QuickTrade Router missing from compiler inputs");
        const build = {
            compiler: info.solcLongVersion,
            inputSHA256: sha256(JSON.stringify({ language, sources, settings })),
            creationHash: keccak256(bytecode),
            sources: sourceHashes
        };
        return { build, router: new ContractFactory(compiled.abi, bytecode) };
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

function constructorArgs(bindings, owner, exchanges) {
    if (!Array.isArray(exchanges) || exchanges.length > 32 || exchanges.some((code, i) => !Number.isInteger(code) || code < 0
        || code > 65535 || (i > 0 && exchanges[i - 1] >= code))) throw new Error("Invalid ordered exchange list");
    const args = [bindings.core, bindings.gateway, bindings.usdt, getAddress(owner), exchanges];
    if (BigInt(args[3]) === 0n) throw new Error("Owner must be nonzero");
    return args;
}

export async function verifyQuickTradeDependencies(provider, report) {
    const chainId = Number((await provider.getNetwork()).chainId);
    if (report.schemaVersion !== 3 || report.status !== "complete" || report.chainId !== chainId
        || ![56, 97].includes(chainId)) throw new Error("Cook deployment does not match the RPC chain");
    const contracts = report.contracts;
    const bindings = {
        core: getAddress(contracts.cookCore.address),
        gateway: getAddress(contracts.stoveGateway.address),
        swapExecutor: getAddress(contracts.cookSwapExecutor.address),
        registry: getAddress(contracts.assetRegistry.address),
        stoveRouter: getAddress(contracts.stoveGateway.router),
        usdt: getAddress(contracts.stoveGateway.initialAssetToken)
    };
    const factory = getAddress(contracts.cookFactory.address);
    const requireCode = async (address) => {
        if (await provider.getCode(address) === "0x") throw new Error("Expected dependency has no code");
    };
    await Promise.all([...Object.values(bindings), factory].map(requireCode));
    const core = new Contract(bindings.core, ["function factory() view returns(address)", "function swapExecutor() view returns(address)"], provider);
    const cookFactory = new Contract(factory, ["function core() view returns(address)", "function assetRegistry() view returns(address)"], provider);
    const gateway = new Contract(bindings.gateway, ["function stoveRouter() view returns(address)", "function isSupportedAsset(address) view returns(bool)"], provider);
    const executor = new Contract(bindings.swapExecutor, ["function core() view returns(address)"], provider);
    const [coreFactory, coreExecutor, factoryCore, factoryRegistry, stoveRouter, supported, executorCore] = await Promise.all([
        core.factory(), core.swapExecutor(), cookFactory.core(), cookFactory.assetRegistry(),
        gateway.stoveRouter(), gateway.isSupportedAsset(bindings.usdt), executor.core()
    ]);
    if (coreFactory !== factory || coreExecutor !== bindings.swapExecutor || factoryCore !== bindings.core
        || factoryRegistry !== bindings.registry || stoveRouter !== bindings.stoveRouter || !supported
        || executorCore !== bindings.core) throw new Error("Cook or Stove bindings differ from the deployment");

    return bindings;
}

export async function quickTradeDeployment(provider, report, owner, exchanges, projectRoot = root) {
    const bindings = await verifyQuickTradeDependencies(provider, report);
    const chainId = report.chainId;
    const args = constructorArgs(bindings, owner, exchanges);
    const { build, router } = await buildQuickRouter(projectRoot);
    const transaction = await router.getDeployTransaction(...args);
    return {
        schemaVersion: 1, chainId, bindings, owner: args[3], exchanges, source: sourceIdentity(build),
        build, calldataHash: keccak256(transaction.data), transaction: { data: transaction.data, value: "0" }
    };
}

export function validateQuickTradePlan(plan) {
    if (plan?.schemaVersion !== 1 || ![56, 97].includes(plan.chainId)) {
        throw new Error("Reviewed QuickTrade plan or receipt does not match the RPC chain");
    }
    const { build, transaction } = plan;
    const bindings = Object.fromEntries(bindingFields.map(field => {
        const address = getAddress(plan.bindings?.[field]);
        if (BigInt(address) === 0n) throw new Error(`QuickTrade ${field} binding must be nonzero`);
        return [field, address];
    }));
    const args = constructorArgs(bindings, plan.owner, plan.exchanges);
    const suffix = abiCoder.encode(constructorTypes, args).slice(2);
    const data = transaction?.data;
    if (typeof data !== "string" || !/^0x(?:[0-9a-f]{2})+$/.test(data) || transaction.value !== "0" || !data.endsWith(suffix)
        || !/^0\.8\.26(?:[+\-][\w.\-]+)?$/.test(build?.compiler) || !/^[0-9a-f]{64}$/.test(build?.inputSHA256)
        || !hashPattern.test(build?.sources?.[sourcePath]) || !Object.values(build.sources).every(value => hashPattern.test(value))
        || plan.source !== sourceIdentity(build) || keccak256(data) !== plan.calldataHash
        || keccak256(data.slice(0, -suffix.length)) !== build.creationHash) {
        throw new Error("Reviewed QuickTrade plan does not bind its creation calldata and compiler evidence");
    }
    return { bindings, args, data };
}

export async function quickTradeManifest(provider, plan, hash) {
    const { bindings, args, data } = validateQuickTradePlan(plan);
    if (!hashPattern.test(hash) || (await provider.getNetwork()).chainId !== BigInt(plan.chainId)) {
        throw new Error("Reviewed QuickTrade plan or receipt does not match the RPC chain");
    }
    const [tx, receipt] = await Promise.all([provider.getTransaction(hash), provider.getTransactionReceipt(hash)]);
    if (tx?.hash !== hash || receipt?.hash !== hash || tx.chainId !== BigInt(plan.chainId) || tx.to !== null || tx.value !== 0n
        || tx.data !== data || receipt.status !== 1 || !receipt.contractAddress
        || !Number.isSafeInteger(receipt.blockNumber) || receipt.blockNumber < 0 || !hashPattern.test(receipt.blockHash)
        || tx.blockNumber !== receipt.blockNumber || tx.blockHash !== receipt.blockHash
        || receipt.contractAddress !== getCreateAddress({ from: tx.from, nonce: tx.nonce })) {
        throw new Error("Receipt does not match the reviewed QuickTrade deployment");
    }
    const header = await provider.getBlock(receipt.blockNumber);
    if (header?.hash !== receipt.blockHash) throw new Error("Deployment receipt is outside the canonical block");
    const address = receipt.contractAddress;
    const runtime = await provider.getCode(address, receipt.blockNumber);
    if (runtime === "0x") throw new Error("QuickTrade Router has no runtime code");
    const contract = new Contract(address, [
        ...routerBindings.map(field => `function ${field}() view returns(address)`),
        "function owner() view returns(address)", "function paused() view returns(bool)",
        "function allowedExchanges() view returns(uint16[])"
    ], provider);
    for (const field of routerBindings) {
        if (await contract[field]({ blockTag: receipt.blockNumber }) !== bindings[field]) throw new Error(`QuickTrade ${field} binding mismatch`);
    }
    const gateway = new Contract(bindings.gateway, ["function stoveRouter() view returns(address)"], provider);
    const atDeployment = { blockTag: receipt.blockNumber };
    if (await gateway.stoveRouter(atDeployment) !== bindings.stoveRouter) throw new Error("QuickTrade stoveRouter binding mismatch");
    if (await contract.owner(atDeployment) !== args[3] || await contract.paused(atDeployment)
        || String(await contract.allowedExchanges(atDeployment)) !== String(args[4])) {
        throw new Error("QuickTrade owner or initial policy mismatch");
    }
    if ((await provider.getBlock(receipt.blockNumber))?.hash !== header.hash) {
        throw new Error("QuickTrade deployment block changed while verifying the receipt");
    }
    return { schemaVersion: 1, chainId: plan.chainId, status: "ready", address,
        deployedAtBlock: receipt.blockNumber, ...bindings, runtimeHash: keccak256(runtime),
        transactionHash: receipt.hash, source: plan.source };
}

async function main() {
    const { values } = parseArgs({ options: {
        deployment: { type: "string" }, "rpc-env": { type: "string" }, owner: { type: "string" },
        exchanges: { type: "string" }, plan: { type: "string" }, receipt: { type: "string" }, output: { type: "string" }
    } });
    if (!values["rpc-env"]) throw new Error("Required option: --rpc-env");
    if (values.plan || values.receipt) {
        if (!values.plan || !values.receipt || values.deployment || values.owner || values.exchanges !== undefined) {
            throw new Error("Receipt import requires --plan and --receipt");
        }
    } else if (!values.deployment || !values.owner || !/^(?:[0-9]+(?:,[0-9]+)*)?$/.test(values.exchanges ?? "undefined")) {
        throw new Error("Plan generation requires --deployment, --owner and --exchanges (comma-separated, or empty)");
    }
    const provider = createRpcProvider({ rpcUrl: process.env[values["rpc-env"]], rpcUrlEnv: values["rpc-env"] }, { cacheTimeout: -1 });
    try {
        const result = values.receipt
            ? await quickTradeManifest(provider, JSON.parse(await readFile(values.plan, "utf8")), values.receipt.toLowerCase())
            : await quickTradeDeployment(provider, JSON.parse(await readFile(values.deployment, "utf8")),
                values.owner, values.exchanges === "" ? [] : values.exchanges.split(",").map(Number));
        const content = JSON.stringify(result, null, 2) + "\n";
        if (values.output) {
            const file = await open(values.output, "wx", 0o600);
            try {
                await file.writeFile(content);
                // Set the final mode on the new file, independently of umask.
                await file.chmod(values.receipt ? 0o644 : 0o600);
            } finally {
                await file.close();
            }
        } else {
            process.stdout.write(content);
        }
    } finally {
        await provider.destroy();
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    main().catch((error) => {
        console.error(error.shortMessage ?? error.message);
        process.exitCode = 1;
    });
}
