import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function functions(contract) {
    return new Set(JSON.parse(readFileSync(new URL(`../abi/${contract}.json`, import.meta.url), "utf8"))
        .filter((entry) => entry.type === "function").map((entry) => entry.name));
}

test("V1 keeps editable project metadata out of the public ABI", () => {
    const token = functions("CookV1Token");
    for (const name of new Set([...token, ...functions("CookV1Factory"), ...functions("CookV1Vault")])) {
        assert.doesNotMatch(name, /icon|image|description|social|website|metadata|tokenURI|setDev|updateDev/i);
    }
    assert.ok(token.has("name") && token.has("symbol"));
});

test("V1 exposes independent fee roles and dedicated payout methods", () => {
    const factory = functions("CookV1Factory");
    const vault = functions("CookV1Vault");
    for (const name of ["issuanceFeeRecipient", "setIssuanceFeeRecipient", "nativeIssuanceFeesAccrued",
        "claimIssuanceFees", "tradeFeeRecipient", "setTradeFeeRecipient"]) {
        assert.ok(factory.has(name), `missing Factory.${name}`);
    }
    for (const name of ["claimPlatform", "claimDev", "claimDividends"]) {
        assert.ok(vault.has(name), `missing Vault.${name}`);
    }
});
