import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Interface, MaxUint256 } from "ethers";

import {
    deployCook,
    findSequenceSalt,
    linkArtifactBytecode,
    loadOrCreateState,
    normalizeConfig,
    plannedSystemAddresses,
    preflightNetwork,
    validateAssetRegistryAdmin,
    validateDeploymentRecord,
    validateRecoverableSequenceDeployer,
    verifySystem
} from "./deploy-cook.mjs";
import { RpcProvider } from "./rpc-provider.mjs";

const ADDRESS_ONE = "0x0000000000000000000000000000000000000001";
const ADDRESS_TWO = "0x0000000000000000000000000000000000000002";
const HASH_ONE = `0x${"11".repeat(32)}`;

test("deployment-owned providers read fresh pending nonces for consecutive guard checks", async (t) => {
    const stopped = new Error("stop after nonce checks before deployment");
    let requests = 0;
    t.mock.method(RpcProvider.prototype, "getNetwork", async () => ({ chainId: 97n }));
    t.mock.method(RpcProvider.prototype, "_perform", async (request) => {
        assert.equal(request.method, "getTransactionCount");
        return ++requests;
    });
    t.mock.method(RpcProvider.prototype, "getCode", async function () {
        const first = await this.getTransactionCount(ADDRESS_TWO, "pending");
        const second = await this.getTransactionCount(ADDRESS_TWO, "pending");
        assert.deepEqual([first, second], [1, 2]);
        throw stopped;
    });
    await assert.rejects(() => deployCook({
        chainId: 97n, poolManager: ADDRESS_ONE, rpcUrl: "http://127.0.0.1:1"
    }, { build: false }), (error) => error === stopped);
    assert.equal(requests, 2);
});

test("normalizes a generic BSC Testnet deployment without hard-coded network assumptions", () => {
    const config = normalizeConfig(
        {
            schemaVersion: 2,
            network: "bsc-testnet",
            chainId: 97,
            rpcUrlEnv: "BSC_TESTNET_RPC_URL",
            privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            assetRegistry: ADDRESS_TWO,
            nativeIssuanceFee: "1000000000000000",
            issuanceFeeRecipient: ADDRESS_TWO,
            tradeFeeRecipient: ADDRESS_ONE,
            confirmations: 3,
            output: "deployments/bsc-testnet.json"
        },
        {
            BSC_TESTNET_RPC_URL: "https://rpc.example.invalid",
            COOK_DEPLOYER_PRIVATE_KEY: `0x${"22".repeat(32)}`
        }
    );

    assert.equal(config.chainId, 97n);
    assert.equal(config.nativeIssuanceFee, 1_000_000_000_000_000n);
    assert.equal(config.rpcUrl, "https://rpc.example.invalid");
    assert.equal(config.deployTestAssets, false);
    assert.equal(config.deployAssetRegistry, false);
});

test("supports an explicitly marked test-asset deployment", () => {
    const config = normalizeConfig(
        {
            schemaVersion: 2,
            network: "bsc-testnet-test-assets",
            chainId: 97,
            rpcUrlEnv: "BSC_TESTNET_RPC_URL",
            privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            deployTestAssets: true,
            nativeIssuanceFee: "0",
            issuanceFeeRecipient: ADDRESS_TWO,
            tradeFeeRecipient: ADDRESS_ONE,
            confirmations: 1,
            output: "deployments/bsc-testnet-test-assets.json"
        },
        {
            BSC_TESTNET_RPC_URL: "https://rpc.example.invalid",
            COOK_DEPLOYER_PRIVATE_KEY: `0x${"33".repeat(32)}`
        }
    );

    assert.equal(config.assetRegistry, null);
    assert.equal(config.deployTestAssets, true);
    assert.equal(config.deployAssetRegistry, false);
});

test("supports deploying the production asset registry with the core system", () => {
    const config = normalizeConfig(
        {
            schemaVersion: 2,
            network: "bsc-testnet",
            chainId: 97,
            rpcUrlEnv: "BSC_TESTNET_RPC_URL",
            privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            deployAssetRegistry: true,
            nativeIssuanceFee: "0",
            issuanceFeeRecipient: ADDRESS_TWO,
            tradeFeeRecipient: ADDRESS_ONE,
            confirmations: 1,
            output: "deployments/bsc-testnet.json"
        },
        {
            BSC_TESTNET_RPC_URL: "https://rpc.example.invalid",
            COOK_DEPLOYER_PRIVATE_KEY: `0x${"44".repeat(32)}`
        }
    );

    assert.equal(config.deployAssetRegistry, true);
    assert.equal(config.deployTestAssets, false);
    assert.equal(config.assetRegistry, null);
});

test("rejects numeric issuance fees before JSON precision can be lost", () => {
    assert.throws(
        () =>
            normalizeConfig(
                {
                    schemaVersion: 2,
                    network: "bsc-testnet",
                    chainId: 97,
                    rpcUrlEnv: "BSC_TESTNET_RPC_URL",
                    privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: 9_007_199_254_740_993,
                    issuanceFeeRecipient: ADDRESS_TWO,
                    tradeFeeRecipient: ADDRESS_ONE,
                    confirmations: 3,
                    output: "deployments/bsc-testnet.json"
                },
                {
                    BSC_TESTNET_RPC_URL: "https://rpc.example.invalid",
                    COOK_DEPLOYER_PRIVATE_KEY: `0x${"22".repeat(32)}`
                }
            ),
        /nativeIssuanceFee must be a decimal string/
    );
});

test("rejects chain IDs that cannot be represented safely by JSON numbers", () => {
    assert.throws(
        () =>
            normalizeConfig(
                {
                    schemaVersion: 2,
                    network: "custom",
                    chainId: Number.MAX_SAFE_INTEGER + 1,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: "0",
                    issuanceFeeRecipient: ADDRESS_TWO,
                    tradeFeeRecipient: ADDRESS_ONE,
                    confirmations: 1,
                    output: "deployments/custom.json"
                },
                {
                    CUSTOM_RPC_URL: "https://rpc.example.invalid",
                    CUSTOM_DEPLOYER_PRIVATE_KEY: `0x${"44".repeat(32)}`
                }
            ),
        /chainId must be a safe integer/
    );
});

test("fails before broadcast when secrets or registry selection are missing", () => {
    assert.throws(
        () =>
            normalizeConfig(
                {
                    schemaVersion: 2,
                    network: "custom",
                    chainId: 123,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    nativeIssuanceFee: "0",
                    issuanceFeeRecipient: ADDRESS_TWO,
                    tradeFeeRecipient: ADDRESS_ONE,
                    output: "deployments/custom.json"
                },
                { CUSTOM_RPC_URL: "https://rpc.example.invalid" }
            ),
        /CUSTOM_DEPLOYER_PRIVATE_KEY/
    );

    assert.throws(
        () =>
            normalizeConfig(
                {
                    schemaVersion: 2,
                    network: "custom",
                    chainId: 123,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: "0",
                    issuanceFeeRecipient: ADDRESS_TWO,
                    tradeFeeRecipient: ADDRESS_ONE,
                    output: "../TODO.md"
                },
                {
                    CUSTOM_RPC_URL: "https://rpc.example.invalid",
                    CUSTOM_DEPLOYER_PRIVATE_KEY: `0x${"44".repeat(32)}`
                }
            ),
        /output must be inside deployments\//
    );
});

test("mines the first deterministic sequence whose second child has the V4 flags", () => {
    const plan = findSequenceSalt({
        create2Factory: ADDRESS_ONE,
        sequenceInitCodeHash: HASH_ONE,
        start: 0n,
        maxAttempts: 100_000n
    });

    assert.equal(plan.salt, `0x${"00".repeat(30)}0a03`);
    assert.equal(plan.sequenceDeployer, "0x0EC4f3Fa8724da6EBEE8f57F7d5231d04617E89d");
    assert.equal(plan.core, "0x2D37d0be25eB64f32fEcABcc02c3029ca680efcc");
    assert.equal(BigInt(plan.core) & 0x3fffn, 0x2fccn);
});

test("plans executor, core and factory as the first three CREATE children", () => {
    assert.deepEqual(plannedSystemAddresses("0x9760F36e6973B00996741665030c017c1A2B14CB"), {
        executor: "0x9db7062f6EC68ABA33476d962d001a0a578aCa83",
        core: "0x229F6b15ef251e2A4b40ceD21b9B0B77a37c0fCC",
        factory: "0x5B3DA431Ca0b0372dfa7427143F9d374e81219E9"
    });
});

test("links every declared byte range and rejects a missing library", () => {
    const artifact = {
        bytecode: {
            object: `0x6000${"00".repeat(20)}6001`,
            linkReferences: {
                "src/libraries/Example.sol": {
                    Example: [{ start: 2, length: 20 }]
                }
            }
        }
    };
    const library = "0x1234567890123456789012345678901234567890";
    assert.equal(
        linkArtifactBytecode(artifact, { "src/libraries/Example.sol:Example": library }),
        `0x6000${library.slice(2)}6001`
    );
    assert.throws(() => linkArtifactBytecode(artifact, {}), /Example\.sol:Example/);
});

test("preflight accepts only the configured chain and PoolManager runtime", async () => {
    const runtime = "0x6001600055";
    const provider = {
        async getNetwork() {
            return { chainId: 56n };
        },
        async getCode(target) {
            assert.equal(target, ADDRESS_ONE);
            return runtime;
        }
    };
    const { keccak256 } = await import("ethers");
    const result = await preflightNetwork(
        {
            chainId: 56n,
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: keccak256(runtime)
        },
        provider
    );
    assert.equal(result.chainId, 56n);
    assert.equal(result.poolManagerRuntimeHash, keccak256(runtime));

    await assert.rejects(
        () =>
            preflightNetwork(
                {
                    chainId: 97n,
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: keccak256(runtime)
                },
                provider
            ),
        /expected chain 97, RPC returned 56/
    );
});

test("resume records are bound to current init code and deterministic address", () => {
    const record = {
        address: ADDRESS_ONE,
        creationCodeHash: HASH_ONE,
        runtimeCodeHash: HASH_ONE
    };
    assert.doesNotThrow(() =>
        validateDeploymentRecord(record, {
            label: "Example",
            creationCodeHash: HASH_ONE,
            expectedAddress: ADDRESS_ONE
        })
    );
    assert.throws(
        () =>
            validateDeploymentRecord(record, {
                label: "Example",
                creationCodeHash: `0x${"22".repeat(32)}`
            }),
        /creation code changed/
    );
    assert.throws(
        () =>
            validateDeploymentRecord(record, {
                label: "Example",
                creationCodeHash: HASH_ONE,
                expectedAddress: ADDRESS_TWO
            }),
        /address changed/
    );
    assert.throws(
        () =>
            validateDeploymentRecord(
                { address: ADDRESS_ONE, runtimeCodeHash: HASH_ONE },
                { label: "Legacy", creationCodeHash: HASH_ONE }
            ),
        /has no creation code hash/
    );
});

test("only recovers an untracked sequence deployer owned by the configured account", () => {
    assert.doesNotThrow(() =>
        validateRecoverableSequenceDeployer(
            { owner: ADDRESS_ONE, deploymentCount: 0n },
            ADDRESS_ONE
        )
    );
    assert.throws(
        () =>
            validateRecoverableSequenceDeployer(
                { owner: ADDRESS_TWO, deploymentCount: 0n },
                ADDRESS_ONE
            ),
        /owner mismatch/
    );
    assert.throws(
        () =>
            validateRecoverableSequenceDeployer(
                { owner: ADDRESS_ONE, deploymentCount: 1n },
                ADDRESS_ONE
            ),
        /already at step 1/
    );
});

const CURRENT_CONFIG = {
    schemaVersion: 2,
    network: "test",
    chainId: 31337,
    rpcUrlEnv: "TEST_RPC_URL",
    privateKeyEnv: "TEST_PRIVATE_KEY",
    poolManager: ADDRESS_ONE,
    poolManagerRuntimeHash: HASH_ONE,
    assetRegistry: ADDRESS_TWO,
    nativeIssuanceFee: "0",
    issuanceFeeRecipient: ADDRESS_ONE,
    tradeFeeRecipient: ADDRESS_TWO,
    output: "deployments/test.json"
};
const TEST_ENVIRONMENT = {
    TEST_RPC_URL: "http://localhost:8545",
    TEST_PRIVATE_KEY: `0x${"22".repeat(32)}`
};

test("rejects overflowing issuance fees before deployment and permits the uint256 boundary", () => {
    assert.equal(
        normalizeConfig({ ...CURRENT_CONFIG, nativeIssuanceFee: MaxUint256.toString() }, TEST_ENVIRONMENT).nativeIssuanceFee,
        MaxUint256
    );
    assert.throws(
        () => normalizeConfig({ ...CURRENT_CONFIG, nativeIssuanceFee: (MaxUint256 + 1n).toString() }, TEST_ENVIRONMENT),
        /nativeIssuanceFee must fit uint256/
    );
});

test("verifies the initial registry admin and permits nonzero transfers after completion", () => {
    assert.equal(validateAssetRegistryAdmin(ADDRESS_ONE, ADDRESS_ONE, "in-progress"), ADDRESS_ONE);
    assert.throws(
        () => validateAssetRegistryAdmin(ADDRESS_TWO, ADDRESS_ONE, "in-progress"),
        /assetRegistry.admin: expected/
    );
    assert.equal(validateAssetRegistryAdmin(ADDRESS_TWO, ADDRESS_ONE, "complete"), ADDRESS_TWO);
    for (const status of ["in-progress", "complete"]) {
        assert.throws(
            () => validateAssetRegistryAdmin("0x0000000000000000000000000000000000000000", ADDRESS_ONE, status),
            /assetRegistry.admin cannot be the zero address/
        );
    }
});

test("requires the current config schema and two nonzero recipients", () => {
    assert.throws(
        () => normalizeConfig({ ...CURRENT_CONFIG, schemaVersion: 1 }, TEST_ENVIRONMENT),
        /deployment config schemaVersion must be 2/
    );
    for (const field of ["issuanceFeeRecipient", "tradeFeeRecipient"]) {
        assert.throws(
            () => normalizeConfig({ ...CURRENT_CONFIG, [field]: "0x0000000000000000000000000000000000000000" }, TEST_ENVIRONMENT),
            new RegExp(`${field} cannot be the zero address`)
        );
        const missing = { ...CURRENT_CONFIG };
        delete missing[field];
        assert.throws(() => normalizeConfig(missing, TEST_ENVIRONMENT), new RegExp(`${field} must be a valid address`));
    }
    assert.throws(
        () => normalizeConfig({ ...CURRENT_CONFIG, platformBeneficiary: ADDRESS_ONE }, TEST_ENVIRONMENT),
        /configure issuanceFeeRecipient and tradeFeeRecipient independently/
    );
    const shared = normalizeConfig({ ...CURRENT_CONFIG, tradeFeeRecipient: ADDRESS_ONE }, TEST_ENVIRONMENT);
    assert.equal(shared.issuanceFeeRecipient, shared.tradeFeeRecipient);
});

test("rejects obsolete checkpoints and binds new checkpoints to both recipients", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cook-fee-checkpoint-"));
    const output = path.join(directory, "checkpoint.json");
    const config = { ...normalizeConfig(CURRENT_CONFIG, TEST_ENVIRONMENT), output };
    try {
        await writeFile(output, JSON.stringify({ schemaVersion: 2 }));
        await assert.rejects(() => loadOrCreateState(config, ADDRESS_ONE), /uses schema 2; expected 3/);
        await rm(output);
        const { state } = await loadOrCreateState(config, ADDRESS_ONE);
        assert.equal(state.schemaVersion, 3);
        assert.equal(state.config.issuanceFeeRecipient, ADDRESS_ONE);
        assert.equal(state.config.tradeFeeRecipient, ADDRESS_TWO);
        state.status = "complete";
        await writeFile(output, JSON.stringify(state));
        const resumed = await loadOrCreateState(config, ADDRESS_ONE);
        assert.equal(resumed.state.configFingerprint, state.configFingerprint);
        await assert.rejects(
            () => loadOrCreateState({ ...config, issuanceFeeRecipient: ADDRESS_TWO }, ADDRESS_ONE),
            /belongs to different configuration/
        );
        await assert.rejects(
            () => loadOrCreateState({ ...config, tradeFeeRecipient: ADDRESS_ONE }, ADDRESS_ONE),
            /belongs to different configuration/
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("completed deployments accept rotated recipients while retaining binding and nonzero checks", async () => {
    const config = normalizeConfig(CURRENT_CONFIG, TEST_ENVIRONMENT);
    const addresses = {
        executor: ADDRESS_ONE,
        core: "0x2D37d0be25eB64f32fEcABcc02c3029ca680efcc",
        factory: ADDRESS_TWO
    };
    const artifacts = {
        executor: { abi: ["function core() view returns (address)", "function poolManager() view returns (address)"] },
        core: { abi: ["function factory() view returns (address)", "function swapExecutor() view returns (address)", "function poolManager() view returns (address)"] },
        factory: { abi: ["function core() view returns (address)", "function assetRegistry() view returns (address)", "function issuanceFeeRecipient() view returns (address)", "function tradeFeeRecipient() view returns (address)", "function nativeIssuanceFee() view returns (uint256)"] }
    };
    const values = {
        executor: { core: addresses.core, poolManager: config.poolManager },
        core: { factory: addresses.factory, swapExecutor: addresses.executor, poolManager: config.poolManager },
        factory: { core: addresses.core, assetRegistry: config.assetRegistry, issuanceFeeRecipient: config.issuanceFeeRecipient, tradeFeeRecipient: config.tradeFeeRecipient, nativeIssuanceFee: config.nativeIssuanceFee }
    };
    const contracts = Object.fromEntries(Object.entries(addresses).map(([name, address_]) => [address_.toLowerCase(), { name, interface: new Interface(artifacts[name].abi) }]));
    const context = {
        config,
        state: { status: "in-progress" },
        provider: {
            async call(transaction) {
                const contract = contracts[transaction.to.toLowerCase()];
                const parsed = contract.interface.parseTransaction(transaction);
                return contract.interface.encodeFunctionResult(parsed.fragment, [values[contract.name][parsed.name]]);
            }
        }
    };
    assert.deepEqual(await verifySystem(context, addresses, artifacts, config.assetRegistry), {
        issuanceFeeRecipient: config.issuanceFeeRecipient,
        tradeFeeRecipient: config.tradeFeeRecipient
    });
    values.factory.issuanceFeeRecipient = "0x0000000000000000000000000000000000000003";
    values.factory.tradeFeeRecipient = "0x0000000000000000000000000000000000000004";
    await assert.rejects(() => verifySystem(context, addresses, artifacts, config.assetRegistry), /factory.issuanceFeeRecipient: expected/);
    context.state.status = "complete";
    assert.deepEqual(await verifySystem(context, addresses, artifacts, config.assetRegistry), {
        issuanceFeeRecipient: values.factory.issuanceFeeRecipient,
        tradeFeeRecipient: values.factory.tradeFeeRecipient
    });
    values.core.factory = ADDRESS_ONE;
    await assert.rejects(() => verifySystem(context, addresses, artifacts, config.assetRegistry), /core.factory: expected/);
    values.core.factory = addresses.factory;
    for (const field of ["issuanceFeeRecipient", "tradeFeeRecipient"]) {
        const saved = values.factory[field];
        values.factory[field] = "0x0000000000000000000000000000000000000000";
        await assert.rejects(() => verifySystem(context, addresses, artifacts, config.assetRegistry), new RegExp(`factory.${field} cannot be the zero address`));
        values.factory[field] = saved;
    }
});
