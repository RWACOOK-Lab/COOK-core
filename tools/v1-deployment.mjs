import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ContractFactory, getAddress } from "ethers";
import { ZERO, integer, launchTemplate, nativeIssuanceFee } from "./v1-fixture.mjs";

export function deploymentSettings(input, network) {
    assert.equal(input?.chainId, network.chainId ?? network.fork.upstreamChainId, "deployment settings chainId mismatch");
    const settings = { chainId: input.chainId, nativeIssuanceFee: nativeIssuanceFee(input),
        maxHarvestBatch: integer(input.maxHarvestBatch, "maxHarvestBatch", 1, 64), template: launchTemplate(input.template) };
    for (const field of ["deployer", "poolManager", "positionManager", "issuanceRecipient", "tradeRecipient", "quoteManager", "quoteSigner"]) {
        assert.ok(typeof input[field] === "string", `missing ${field}`);
        settings[field] = getAddress(input[field]);
        assert.notEqual(settings[field], ZERO, `zero ${field}`);
    }
    for (const name of ["poolManager", "positionManager"]) {
        assert.equal(settings[name], network.contracts[name].address, `expected pinned ${name}`);
    }
    return settings;
}

export function readArtifact(name, file = `${name}.sol`) {
    return JSON.parse(readFileSync(new URL(`../out/${file}/${name}.json`, import.meta.url), "utf8"));
}

export async function deployData(name, args, file) {
    const artifact = readArtifact(name, file);
    const { data } = await new ContractFactory(artifact.abi, artifact.bytecode.object).getDeployTransaction(...args);
    assert.ok((data.length - 2) / 2 <= 49152, `${name} initcode exceeds EIP-3860`);
    return data;
}

export const policyArgs = (settings) => [settings.quoteManager, settings.quoteSigner];
export const factoryArgs = (settings, policy) => [settings.poolManager, settings.positionManager, settings.template,
    settings.nativeIssuanceFee, settings.issuanceRecipient, settings.tradeRecipient, settings.maxHarvestBatch, policy];

export async function verifyDeployment(settings, deployment, factory, vault, policy, blockTag = "latest") {
    const at = { blockTag };
    const template = await factory.template(at);
    for (const [field, value] of Object.entries(settings.template)) {
        assert.equal(template[field], BigInt(value), `deployed template ${field}`);
    }
    assert.equal(await factory.nativeIssuanceFee(at), settings.nativeIssuanceFee);
    assert.equal(await factory.issuanceFeeRecipient(at), settings.issuanceRecipient);
    assert.equal(await factory.tradeFeeRecipient(at), settings.tradeRecipient);
    assert.equal(await factory.poolManager(at), settings.poolManager);
    assert.equal(await factory.vault(at), deployment.vault);
    assert.equal(await vault.factory(at), deployment.factory);
    assert.equal(await vault.positionManager(at), settings.positionManager);
    assert.equal(await vault.poolManager(at), settings.poolManager);
    assert.equal(await vault.policy(at), deployment.policy);
    assert.equal(await vault.maxHarvestBatch(at), BigInt(settings.maxHarvestBatch));
    assert.equal(await policy.quoteManager(at), settings.quoteManager);
    assert.equal(await policy.quoteSigner(at), settings.quoteSigner);
    assert.equal(await policy.policyVersion(at), 1n);
}
