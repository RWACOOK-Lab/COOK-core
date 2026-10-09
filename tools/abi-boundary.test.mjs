import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const abiFiles = ["abi/ICookFactory.json", "abi/ICookCore.json", "abi/ICookToken.json"];
const interfaceNames = ["ICookFactory", "ICookCore", "ICookToken"];
const forbidden = [
    /icon/i,
    /image/i,
    /description/i,
    /social/i,
    /website/i,
    /metadata/i,
    /tokenURI/i,
    /setDev/i,
    /updateDev/i
];

function assertMetadataBoundary(abis) {
    const functions = abis.flatMap((abi) =>
        abi.filter((entry) => entry.type === "function").map((entry) => entry.name)
    );
    for (const name of functions) {
        for (const pattern of forbidden) {
            assert.doesNotMatch(name, pattern, `${name} violates the off-chain metadata boundary`);
        }
    }
    assert.ok(functions.includes("name"));
    assert.ok(functions.includes("symbol"));
}

test("public COOK ABIs keep project metadata entirely off-chain", async () => {
    const abis = await Promise.all(abiFiles.map(async (file) => JSON.parse(await readFile(file, "utf8"))));
    assertMetadataBoundary(abis);
});

test("compiled COOK interfaces keep project metadata entirely off-chain", () => {
    const abis = interfaceNames.map((name) =>
        JSON.parse(
            execFileSync("forge", ["inspect", name, "abi", "--json"], {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"]
            })
        )
    );
    assertMetadataBoundary(abis);
});

test("fee interfaces expose independent recipients without legacy aliases", async () => {
    const names = async (file) => new Set(
        JSON.parse(await readFile(file, "utf8"))
            .filter((entry) => entry.type === "function")
            .map((entry) => entry.name)
    );
    const factory = await names("abi/ICookFactory.json");
    const core = await names("abi/ICookCore.json");
    for (const name of ["issuanceFeeRecipient", "tradeFeeRecipient", "setIssuanceFeeRecipient", "setTradeFeeRecipient", "nativeIssuanceFeesAccrued", "claimIssuanceFees"]) {
        assert.ok(factory.has(name), `missing Factory.${name}`);
    }
    assert.ok(core.has("claimPlatformTradeFees"));
    for (const name of ["platformBeneficiary", "nativePlatformFeesAccrued", "claimNativePlatformFees", "claimPlatformIncome"]) {
        assert.ok(!factory.has(name) && !core.has(name), `legacy alias ${name}`);
    }
});

test("paired asset delivery exposes ERC20 transfers, approvals and metadata", async () => {
    const abi = JSON.parse(await readFile("TO-MM/abi/ERC20.json", "utf8"));
    const functions = new Set(abi.filter((entry) => entry.type === "function").map((entry) => entry.name));
    for (const name of ["name", "symbol", "decimals", "totalSupply", "balanceOf", "allowance", "approve", "transfer", "transferFrom"]) {
        assert.ok(functions.has(name), `missing paired-asset ${name}`);
    }
});
