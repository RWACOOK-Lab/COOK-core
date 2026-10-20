import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Interface, TypedDataEncoder, getAddress, keccak256, parseEther } from "ethers";
import { stringify } from "yaml";

import { loadForkTestConfig, planForkStockFunding, scaleForkTradeAmount, verifyExistingUniswap, verifyForkRpcHistory } from "./fork-test-config.mjs";

const account = number => getAddress(`0x${number.toString(16).padStart(40, "0")}`);
const hash = number => `0x${number.toString(16).padStart(64, "0")}`;
const COMPONENTS = ["poolManager", "permit2", "positionDescriptor", "positionManager", "stateView"];
const CODE = "0x6000";
const KEY = `0x${"11".repeat(32)}`;
const BINDINGS = new Interface([
    ...["owner", "poolManager", "permit2", "tokenDescriptor", "WETH9", "wrappedNative"].map(name => `function ${name}() view returns(address)`),
    "function nativeCurrencyLabel() view returns(string)",
    "function unsubscribeGasLimit() view returns(uint256)",
    "function DOMAIN_SEPARATOR() view returns(bytes32)"
]);

function upstream() {
    const contracts = Object.fromEntries(COMPONENTS.map((name, index) => [name, {
        status: "complete", address: account(index + 1), creationCodeHash: keccak256(CODE),
        transactionHash: hash(index + 10), runtimeCodeHash: keccak256(CODE), deployedAtBlock: index + 10
    }]));
    const manifest = {
        schemaVersion: 2, status: "complete", chainId: 97, deployer: account(50), owner: account(50),
        configuration: { wrappedNative: account(60), wrappedNativeRuntimeHash: keccak256(CODE), nativeCurrencyLabel: "BNB", unsubscribeGasLimit: 300000 },
        contracts, poolManager: contracts.poolManager.address, poolManagerRuntimeHash: keccak256(CODE)
    };
    const recordsByHash = new Map(Object.entries(contracts).map(([name, record]) => [record.transactionHash, { ...record, name }]));
    const values = {
        [contracts.poolManager.address]: { owner: manifest.owner },
        [contracts.positionDescriptor.address]: { poolManager: manifest.poolManager, wrappedNative: account(60), nativeCurrencyLabel: "BNB" },
        [contracts.positionManager.address]: { poolManager: manifest.poolManager, permit2: contracts.permit2.address,
            tokenDescriptor: contracts.positionDescriptor.address, WETH9: account(60), unsubscribeGasLimit: 300000n },
        [contracts.stateView.address]: { poolManager: manifest.poolManager },
        [contracts.permit2.address]: { DOMAIN_SEPARATOR: TypedDataEncoder.hashDomain({ name: "Permit2", chainId: 97, verifyingContract: contracts.permit2.address }) }
    };
    const provider = {
        _getConnection: () => ({ url: "http://127.0.0.1:8557" }),
        getNetwork: async () => ({ chainId: 97n }),
        getBlock: async number => ({ number, hash: hash(number + 100) }),
        send: async method => {
            assert.equal(method, "anvil_metadata");
            return { instanceId: "local-fork", chainId: 97, forkedNetwork: { chainId: 97, forkBlockNumber: 20, forkBlockHash: hash(120) } };
        },
        getCode: async () => CODE,
        getTransactionReceipt: async transactionHash => {
            const record = recordsByHash.get(transactionHash);
            return { hash: transactionHash, status: 1, blockNumber: record.deployedAtBlock,
                blockHash: hash(record.deployedAtBlock + 100), contractAddress: record.address };
        },
        getTransaction: async transactionHash => {
            const record = recordsByHash.get(transactionHash);
            return { hash: transactionHash, chainId: 97n, from: manifest.deployer, to: null, data: CODE,
                blockNumber: record.deployedAtBlock, blockHash: hash(record.deployedAtBlock + 100) };
        },
        call: async transaction => {
            const parsed = BINDINGS.parseTransaction(transaction);
            return BINDINGS.encodeFunctionResult(parsed.name, [values[getAddress(transaction.to)][parsed.name]]);
        }
    };
    return { manifest, provider, values };
}

async function fixture(t) {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-fork-config-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const { manifest } = upstream();
    const manifestPath = path.join(directory, "uniswap-v4.json");
    const configPath = path.join(directory, "config.yaml");
    const raw = {
        schemaVersion: 2, chainId: 97, rpcUrlEnv: "CUSTOM_UPSTREAM", deployerPrivateKeyEnv: "CUSTOM_DEPLOYER",
        confirmations: 2, rpcTimeoutMs: 15000, output: "deployments/core/test.json",
        v4: { poolManager: manifest.poolManager, poolManagerRuntimeHash: manifest.poolManagerRuntimeHash },
        initialization: { nativeIssuanceFee: "0.01", issuanceFeeRecipient: account(70), tradeFeeRecipient: account(71) },
        stoveGateway: { enabled: true, router: account(80), initialAssetToken: account(81), additionalAssetToken: account(83), owner: account(82) },
        forkTest: { uniswapDeployment: manifestPath, ticker: "AAPLs" }
    };
    const env = { CUSTOM_UPSTREAM: "https://upstream.invalid/private", CUSTOM_DEPLOYER: KEY,
        T02_LOCAL_RPC_URL: "http://127.0.0.1:8557", T02_DEPLOYMENT_OUTPUT: "deployments/fork-test/offline/deployment-manifest.json" };
    const save = async () => {
        await writeFile(configPath, stringify(raw));
        await writeFile(manifestPath, JSON.stringify(manifest));
    };
    await save();
    return { raw, env, manifest, configPath, manifestPath, save };
}

test("fork config preserves deployment fees, recipients and Gateway while isolating RPC and output", async t => {
    const f = await fixture(t);
    const selected = await loadForkTestConfig(f.configPath, f.env);
    assert.equal(selected.deployConfig.rpcUrl, f.env.T02_LOCAL_RPC_URL);
    assert.equal(selected.deployConfig.rpcUrlEnv, "T02_LOCAL_RPC_URL");
    assert.equal(selected.deployConfig.confirmations, 1);
    assert.equal(selected.deployConfig.output, f.env.T02_DEPLOYMENT_OUTPUT);
    assert.equal(selected.deployConfig.privateKeyEnv, "CUSTOM_DEPLOYER");
    assert.equal(selected.deployConfig.privateKey, KEY);
    assert.equal(selected.deployConfig.nativeIssuanceFee, 10n ** 16n);
    assert.equal(selected.deployConfig.issuanceFeeRecipient, f.raw.initialization.issuanceFeeRecipient);
    assert.equal(selected.deployConfig.tradeFeeRecipient, f.raw.initialization.tradeFeeRecipient);
    assert.deepEqual(selected.deployConfig.stoveGateway, f.raw.stoveGateway);
    assert.deepEqual(selected.publicConfig.stoveGateway, f.raw.stoveGateway);
    assert.equal(selected.deployConfig.deployTestAssets, false);
    assert.equal(selected.deployConfig.deployAssetRegistry, true);
    assert.equal(selected.publicConfig.rpcUrlEnv, "CUSTOM_UPSTREAM");
    assert.equal(selected.upstreamRpcUrlEnv, "CUSTOM_UPSTREAM");
    assert.equal(selected.publicConfig.confirmations, 2);
    assert.equal(selected.publicConfig.output, f.raw.output);
    assert.equal(selected.uniswapDeploymentPath, f.manifestPath);
    assert.equal(selected.settings.ticker, "AAPLs");
    assert.equal(selected.settings.roleNativeFunding, "0.05");
    assert.equal(selected.settings.rolePairedFunding, "0.08");
    assert.deepEqual(selected.settings.purchaseAssets, ["initial"]);
    assert.equal(selected.settings.maxStockAmount, "3");
    const publicData = JSON.stringify({ publicConfig: selected.publicConfig, settings: selected.settings });
    assert.ok(!publicData.includes(KEY));
    assert.ok(!publicData.includes(f.env.CUSTOM_UPSTREAM));
});

test("fork RPC override uses explicit YAML, then the dedicated environment variable, then the deployment RPC", async t => {
    const f = await fixture(t);
    const overrideEnv = { ...f.env, BSC_TESTNET_FORK_RPC_URL: "https://fork.invalid/private" };
    const dedicated = await loadForkTestConfig(f.configPath, overrideEnv);
    assert.equal(dedicated.upstreamRpcUrlEnv, "BSC_TESTNET_FORK_RPC_URL");
    assert.equal(dedicated.publicConfig.rpcUrlEnv, "CUSTOM_UPSTREAM");
    assert.equal(dedicated.deployConfig.rpcUrl, f.env.T02_LOCAL_RPC_URL);
    const withoutDeploymentRpc = { ...overrideEnv };
    delete withoutDeploymentRpc.CUSTOM_UPSTREAM;
    assert.equal((await loadForkTestConfig(f.configPath, withoutDeploymentRpc)).upstreamRpcUrlEnv, "BSC_TESTNET_FORK_RPC_URL");
    f.raw.forkTest.rpcUrlEnv = "EXPLICIT_FORK_RPC";
    await f.save();
    const explicit = await loadForkTestConfig(f.configPath, { ...overrideEnv, EXPLICIT_FORK_RPC: "https://explicit-fork.invalid/private" });
    assert.equal(explicit.upstreamRpcUrlEnv, "EXPLICIT_FORK_RPC");
    assert.equal(explicit.publicConfig.rpcUrlEnv, "CUSTOM_UPSTREAM");
    assert.equal(explicit.deployConfig.rpcUrlEnv, "T02_LOCAL_RPC_URL");
    assert.equal(explicit.deployConfig.rpcUrl, f.env.T02_LOCAL_RPC_URL);
    assert.ok(!JSON.stringify(explicit.publicConfig).includes("explicit-fork.invalid"));
    await assert.rejects(loadForkTestConfig(f.configPath, overrideEnv), /EXPLICIT_FORK_RPC must be configured/);
    for (const rpcUrlEnv of ["", null, "RPC; echo secret", "$(echo secret)"]) {
        f.raw.forkTest.rpcUrlEnv = rpcUrlEnv;
        await f.save();
        await assert.rejects(loadForkTestConfig(f.configPath, overrideEnv), /must name an environment variable/);
    }
});

test("fork RPC validation rejects missing endpoints and unsupported URL schemes without exposing values", async t => {
    const f = await fixture(t);
    for (const url of ["not a URL", "file:///tmp/private", "javascript:alert(1)"]) {
        await assert.rejects(loadForkTestConfig(f.configPath, { ...f.env, BSC_TESTNET_FORK_RPC_URL: url }),
            error => error.message === "BSC_TESTNET_FORK_RPC_URL must be a valid HTTP(S) URL");
    }
    const missing = { ...f.env };
    delete missing.CUSTOM_UPSTREAM;
    await assert.rejects(loadForkTestConfig(f.configPath, missing), /CUSTOM_UPSTREAM must be configured/);
    assert.equal((await loadForkTestConfig(f.configPath, { ...f.env, BSC_TESTNET_FORK_RPC_URL: "  " })).upstreamRpcUrlEnv, "CUSTOM_UPSTREAM");
});

test("fork history preflight reads storage 1024 blocks back and reports unavailable state without upstream secrets", async () => {
    const calls = [];
    const provider = { send: async (...args) => { calls.push(args); return `0x${"00".repeat(32)}`; } };
    assert.equal(await verifyForkRpcHistory(provider, account(81), 2048n), 1024n);
    assert.deepEqual(calls[0], ["eth_getStorageAt", [account(81), "0x0", "0x400"]]);
    assert.equal(await verifyForkRpcHistory(provider, account(81), 100n), 0n);
    assert.equal(calls[1][1][2], "0x0");
    const message = "Fork RPC cannot read historical state; configure BSC_TESTNET_FORK_RPC_URL or forkTest.rpcUrlEnv with a historical-state-capable endpoint";
    await assert.rejects(verifyForkRpcHistory({ send: async () => {
        throw new Error("historical state is not available at https://secret.invalid/private-key");
    } }, account(81), 2048n), error => error.message === message);
    await assert.rejects(verifyForkRpcHistory({ send: async () => "0x" }, account(81), 2048n), error => error.message === message);
    await assert.rejects(verifyForkRpcHistory({ send: async () => {
        throw Object.assign(new Error("Denied at https://secret.invalid/private-key"), { code: "HTTP_403" });
    } }, account(81), 2048n), error => {
        assert.equal(error.code, "HTTP_403");
        assert.match(error.message, /HTTP 403.*archive\/API permissions/);
        assert.doesNotMatch(error.message, /secret.invalid|private-key/);
        return true;
    });
});

test("fork config rejects public write RPCs, unsafe output and deployment/V4 drift before any RPC", async t => {
    const f = await fixture(t);
    await assert.rejects(loadForkTestConfig(f.configPath, { ...f.env, T02_LOCAL_RPC_URL: f.env.CUSTOM_UPSTREAM }), /localhost/);
    await assert.rejects(loadForkTestConfig(f.configPath, { ...f.env, T02_DEPLOYMENT_OUTPUT: "deployments/core/test.json" }), /deployments\/fork-test/);
    f.raw.stoveGateway.enabled = false;
    await f.save();
    await assert.rejects(loadForkTestConfig(f.configPath, f.env), /stoveGateway.enabled/);
    f.raw.stoveGateway.enabled = true;
    f.raw.v4.poolManager = account(99);
    await f.save();
    await assert.rejects(loadForkTestConfig(f.configPath, f.env), /configured PoolManager/);
    f.raw.v4.poolManager = f.manifest.poolManager;
    f.raw.v4.poolManagerRuntimeHash = hash(999);
    await f.save();
    await assert.rejects(loadForkTestConfig(f.configPath, f.env), /configured PoolManager/);
    f.raw.chainId = 56;
    await f.save();
    await assert.rejects(loadForkTestConfig(f.configPath, f.env), /chain ID 97/);
});

test("existing V4 verification accepts upstream deployments and returns safe receipt summaries", async () => {
    const { manifest, provider } = upstream();
    const receipts = await verifyExistingUniswap(provider, manifest, 20);
    assert.equal(receipts.length, 5);
    assert.deepEqual(Object.keys(receipts[0]), ["name", "address", "hash", "blockNumber", "blockHash"]);
    assert.ok(receipts.every(receipt => receipt.blockNumber <= 20));
});

test("existing V4 verification refuses public RPC, fake fork origin, later deployments, altered code and bindings", async () => {
    const { manifest, provider, values } = upstream();
    await assert.rejects(verifyExistingUniswap({ ...provider, _getConnection: () => ({ url: "https://rpc.invalid" }) }, manifest, 20), /localhost/);
    await assert.rejects(verifyExistingUniswap({ ...provider, send: async () => ({ instanceId: "fake", forkedNetwork: { chainId: 97, forkBlockNumber: 20, forkBlockHash: hash(999) } }) }, manifest, 20), /source chain\/block\/hash mismatch/);
    const later = { ...provider, getTransactionReceipt: async transactionHash => ({ ...await provider.getTransactionReceipt(transactionHash), blockNumber: 21 }) };
    await assert.rejects(verifyExistingUniswap(later, manifest, 20), /upstream fork history/);
    const changedCode = { ...provider, getCode: async () => "0x6001" };
    await assert.rejects(verifyExistingUniswap(changedCode, manifest, 20), /runtime hash mismatch/);
    const changedSigner = { ...provider, getTransaction: async transactionHash => ({ ...await provider.getTransaction(transactionHash), from: account(99) }) };
    await assert.rejects(verifyExistingUniswap(changedSigner, manifest, 20), /deployment signer/);
    values[manifest.contracts.positionManager.address].poolManager = account(99);
    await assert.rejects(verifyExistingUniswap(provider, manifest, 20), /Uniswap poolManager/);
});

test("small-share scenario requests two shares and caps the complete role budget before API calls", () => {
    const settings = { rolePairedFunding: "0.08", maxStockAmount: "3" };
    assert.deepEqual(planForkStockFunding(settings, 25), {
        perRole: parseEther("0.08"), requested: parseEther("2"), maximum: parseEther("3"), roleCount: 25
    });
    assert.equal(planForkStockFunding({ ...settings, rolePairedFunding: "0.12" }, 25).requested, parseEther("3"));
    assert.throws(() => planForkStockFunding(settings, 38), /exceeds/);
    assert.throws(() => planForkStockFunding({ ...settings, rolePairedFunding: "0.120000000000000001" }, 25), /exceeds/);
    assert.throws(() => planForkStockFunding(settings, 0), /role count/);
});

test("paired trade inputs keep their funding ratios without whole-share rounding", () => {
    const funding = parseEther("0.1");
    assert.equal(scaleForkTradeAmount(1n, funding), parseEther("0.0002"));
    assert.equal(scaleForkTradeAmount(20n, funding), parseEther("0.004"));
    assert.equal(scaleForkTradeAmount(5n, funding), parseEther("0.001"));
    assert.equal(scaleForkTradeAmount(20n, parseEther("500")), parseEther("20"));
    assert.throws(() => scaleForkTradeAmount(1n, 1n), /rounds to zero/);
});
