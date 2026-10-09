import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("undeployed MM delivery contains no COOK deployment or old market evidence", async () => {
    const readJson = async (name) => JSON.parse(await readFile(`TO-MM/${name}.json`, "utf8"));
    const delivery = await readJson("sepolia");
    assert.equal(delivery.status, "not_deployed");
    for (const name of ["CookAssetRegistry", "CookSwapExecutor", "CookCore", "CookFactory", "CookToken", "PairedAsset"]) {
        const contract = delivery.contracts[name];
        assert.equal(contract.address, null, `${name} must not contain an old deployment address`);
        if (name !== "PairedAsset") {
            assert.equal(contract.sourceVerification, "not_deployed", name);
            assert.equal(contract.runtimeKeccak256, null, name);
        }
    }
    for (const field of ["deploymentRecordSource", "checkedAt", "checkedBlock", "checkedBlockHash", "sampleMarket"]) {
        assert.equal(delivery[field], null, field);
    }
    assert.equal(delivery.feeRecipients.issuanceFeeRecipient, null);
    assert.equal(delivery.feeRecipients.tradeFeeRecipient, null);
    assert.equal(delivery.integration.tradeTarget, null);
    assert.equal(delivery.integration.approveSpender, null);
    assert.equal(delivery.lp.sampleTokenId, null);
    assert.equal(delivery.abiValidation.deployedRuntimeMatched, null);
    assert.equal(delivery.abiValidation.explorerVerifiedAbi, null);
    assert.deepEqual(delivery.sampleTransactions, []);
    for (const name of ["transactions", "supplemental-transactions"]) {
        const evidence = await readJson(name);
        assert.equal(evidence.status, "not_deployed", name);
        assert.equal(evidence.checkedAt, null, name);
        assert.deepEqual(evidence.transactions, [], name);
    }
    const readme = await readFile("TO-MM/README.md", "utf8");
    assert.match(readme, /`not_deployed`/);
    assert.match(readme, /数值示例均为机制假设，不对应已部署市场/);
    assert.doesNotMatch(readme, /SEPTEST|SPCXs|100290561|0x[0-9a-fA-F]{64}\b/);
});
