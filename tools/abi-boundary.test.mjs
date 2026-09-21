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
