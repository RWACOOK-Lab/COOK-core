import assert from "node:assert/strict";
import test from "node:test";

import {
    findSequenceSalt,
    linkArtifactBytecode,
    normalizeConfig,
    plannedSystemAddresses,
    preflightNetwork,
    validateDeploymentRecord,
    validateRecoverableSequenceDeployer
} from "./deploy-cook.mjs";

const ADDRESS_ONE = "0x0000000000000000000000000000000000000001";
const ADDRESS_TWO = "0x0000000000000000000000000000000000000002";
const HASH_ONE = `0x${"11".repeat(32)}`;

test("normalizes a generic BSC deployment without hard-coded network assumptions", () => {
    const config = normalizeConfig(
        {
            network: "bsc",
            chainId: 56,
            rpcUrlEnv: "BSC_RPC_URL",
            privateKeyEnv: "BSC_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            assetRegistry: ADDRESS_TWO,
            nativeIssuanceFee: "1000000000000000",
            platformBeneficiary: ADDRESS_TWO,
            confirmations: 3,
            output: "deployments/bsc.json"
        },
        {
            BSC_RPC_URL: "https://rpc.example.invalid",
            BSC_DEPLOYER_PRIVATE_KEY: `0x${"22".repeat(32)}`
        }
    );

    assert.equal(config.chainId, 56n);
    assert.equal(config.nativeIssuanceFee, 1_000_000_000_000_000n);
    assert.equal(config.rpcUrl, "https://rpc.example.invalid");
    assert.equal(config.deployTestAssets, false);
    assert.equal(config.deployAssetRegistry, false);
});

test("supports an explicitly marked test-asset deployment", () => {
    const config = normalizeConfig(
        {
            network: "sepolia-t02",
            chainId: 11_155_111,
            rpcUrlEnv: "SEPOLIA_RPC_URL",
            privateKeyEnv: "SEPOLIA_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            deployTestAssets: true,
            nativeIssuanceFee: "0",
            platformBeneficiary: ADDRESS_TWO,
            confirmations: 1,
            output: "deployments/sepolia-t02.json"
        },
        {
            SEPOLIA_RPC_URL: "https://rpc.example.invalid",
            SEPOLIA_DEPLOYER_PRIVATE_KEY: `0x${"33".repeat(32)}`
        }
    );

    assert.equal(config.assetRegistry, null);
    assert.equal(config.deployTestAssets, true);
    assert.equal(config.deployAssetRegistry, false);
});

test("supports deploying the production asset registry with the core system", () => {
    const config = normalizeConfig(
        {
            network: "sepolia",
            chainId: 11_155_111,
            rpcUrlEnv: "SEPOLIA_RPC_URL",
            privateKeyEnv: "COOK_DEPLOYER_PRIVATE_KEY",
            poolManager: ADDRESS_ONE,
            poolManagerRuntimeHash: HASH_ONE,
            deployAssetRegistry: true,
            nativeIssuanceFee: "0",
            platformBeneficiary: ADDRESS_TWO,
            confirmations: 1,
            output: "deployments/sepolia.json"
        },
        {
            SEPOLIA_RPC_URL: "https://rpc.example.invalid",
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
                    network: "bsc",
                    chainId: 56,
                    rpcUrlEnv: "BSC_RPC_URL",
                    privateKeyEnv: "BSC_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: 9_007_199_254_740_993,
                    platformBeneficiary: ADDRESS_TWO,
                    confirmations: 3,
                    output: "deployments/bsc.json"
                },
                {
                    BSC_RPC_URL: "https://rpc.example.invalid",
                    BSC_DEPLOYER_PRIVATE_KEY: `0x${"22".repeat(32)}`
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
                    network: "custom",
                    chainId: Number.MAX_SAFE_INTEGER + 1,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: "0",
                    platformBeneficiary: ADDRESS_TWO,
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
                    network: "custom",
                    chainId: 123,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    nativeIssuanceFee: "0",
                    platformBeneficiary: ADDRESS_TWO,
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
                    network: "custom",
                    chainId: 123,
                    rpcUrlEnv: "CUSTOM_RPC_URL",
                    privateKeyEnv: "CUSTOM_DEPLOYER_PRIVATE_KEY",
                    poolManager: ADDRESS_ONE,
                    poolManagerRuntimeHash: HASH_ONE,
                    assetRegistry: ADDRESS_TWO,
                    nativeIssuanceFee: "0",
                    platformBeneficiary: ADDRESS_TWO,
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
