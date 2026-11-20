import assert from "node:assert/strict";
import test from "node:test";
import { getBytes, Wallet } from "ethers";
import { deploymentSettings, factoryArgs, policyArgs } from "./v1-deployment.mjs";
import { loadFixture, ZERO } from "./v1-fixture.mjs";
import { signerChallenge, verifySignerChallenge } from "./v1-permits.mjs";

test("deployment plan requires explicit fee, role addresses, official refs and every template field", () => {
    const fixture = loadFixture();
    const role = (n) => "0x" + n.toString(16).padStart(40, "0");
    const input = {
        chainId: 56, deployer: role(16), issuanceRecipient: role(17), tradeRecipient: role(18), quoteManager: role(19),
        quoteSigner: role(20), nativeIssuanceFee: "0", maxHarvestBatch: 8, template: fixture.candidate.launchTemplate,
        poolManager: fixture.contracts.poolManager.address, positionManager: fixture.contracts.positionManager.address
    };
    const settings = deploymentSettings(input, fixture);
    assert.deepEqual(policyArgs(settings), [role(19), role(20)]);
    for (const fee of [0n, 10_000_000_000_000_000n, 9_007_199_254_740_993n]) {
        const configured = deploymentSettings({ ...input, nativeIssuanceFee: fee.toString() }, fixture);
        assert.equal(configured.nativeIssuanceFee, fee);
        assert.deepEqual(factoryArgs(configured, role(21)).slice(3), [fee, role(17), role(18), 8, role(21)]);
    }
    for (const field of Object.keys(input)) {
        const missing = { ...input };
        delete missing[field];
        assert.throws(() => deploymentSettings(missing, fixture), Error, `missing ${field}`);
    }
    assert.throws(() => deploymentSettings({ ...input, quoteSigner: ZERO }, fixture), /zero quoteSigner/);
    assert.throws(() => deploymentSettings({ ...input, poolManager: input.positionManager }, fixture), /pinned poolManager/);
    for (const fee of [null, "", false, undefined]) {
        assert.throws(() => deploymentSettings({ ...input, nativeIssuanceFee: fee }, fixture), /nativeIssuanceFee/);
    }
    assert.throws(() => deploymentSettings({ ...input, nativeIssuanceFee: 9007199254740992 }, fixture), /unsafe Number/);
    for (const legacyFee of ["1", "0", null]) {
        assert.throws(() => deploymentSettings({ ...input, issuanceFee: legacyFee }, fixture), /replace issuanceFee/);
    }
    assert.throws(() => deploymentSettings({ ...input, template: { ...input.template, minLiquidity: undefined } }, fixture),
        /minLiquidity/);
});

test("offline signer handoff verifies an EIP-191 challenge bound to signer, chain and nonce", async () => {
    const signer = Wallet.createRandom();
    const nonce = "0x" + "ab".repeat(32);
    const challenge = signerChallenge(56, signer.address, nonce);
    const signature = await signer.signMessage(getBytes(challenge));
    assert.equal(verifySignerChallenge(56, signer.address, nonce, signature), signer.address);
    assert.throws(() => verifySignerChallenge(97, signer.address, nonce, signature), /does not recover/);
    assert.throws(() => verifySignerChallenge(56, signer.address, "0x" + "ac".repeat(32), signature), /does not recover/);
    assert.throws(() => verifySignerChallenge(56, Wallet.createRandom().address, nonce, signature), /does not recover/);
});
