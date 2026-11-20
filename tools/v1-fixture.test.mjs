import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadFixture } from "./v1-fixture.mjs";

const fixture = readFileSync(new URL("../config.yaml", import.meta.url), "utf8");
function check(change) {
    const dir = mkdtempSync(join(tmpdir(), "cook-fixture-test-"));
    try {
        const path = join(dir, "config.yaml");
        writeFileSync(path, change(fixture));
        return loadFixture(path);
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("local deployment fixture requires explicit issuance fee, including an explicit zero", () => {
    assert.equal(loadFixture().candidate.nativeIssuanceFee, 10_000_000_000_000_000n);
    assert.equal(check((s) => s.replace('nativeIssuanceFee: "10000000000000000"', 'nativeIssuanceFee: "0"'))
        .candidate.nativeIssuanceFee, 0n);
    assert.throws(() => check((s) => s.replace(/ +nativeIssuanceFee: .*\n/, "")), /nativeIssuanceFee/);
    assert.throws(() => check((s) => s.replace('nativeIssuanceFee: "10000000000000000"', "nativeIssuanceFee:")), /nativeIssuanceFee/);
});

test("fixture rejects wrong fork identities, unaligned ticks and zero bounds", () => {
    for (const [from, to] of [
        ["chainId: 31337", "chainId: 56"],
        ["blockNumber: 134631242", "blockNumber: 134631243"],
        ["minStartTick: -300000", "minStartTick: -300001"],
        ["maxHarvestBatch: 8", "maxHarvestBatch: 0"]
    ]) assert.throws(() => check((s) => s.replace(from, to)));
});

test("uint256 configuration preserves bare and quoted integers and rejects rounded floats", () => {
    const withFee = (fee) => (s) => s.replace('nativeIssuanceFee: "10000000000000000"', `nativeIssuanceFee: ${fee}`);
    assert.equal(check(withFee("9007199254740993")).candidate.nativeIssuanceFee, 9007199254740993n);
    assert.equal(check(withFee('"9007199254740993"')).candidate.nativeIssuanceFee, 9007199254740993n);
    assert.equal(check(withFee("9007199254740993000000")).candidate.nativeIssuanceFee, 9007199254740993000000n);
    assert.throws(() => check(withFee("9007199254740991.1")), /integer YAML scalar/);
    assert.throws(() => check(withFee("1e18")), /integer YAML scalar/);
});

test("spacing 60 accepts exactly the locked Core capacity and rejects one unit more", () => {
    const limit = 11505354575363080317263139282924270n; // uint128 max / 29,576
    const liquidity = (value) => (s) => s.replace('minLiquidity: "1"', `minLiquidity: "${value}"`);
    assert.equal(check(liquidity(limit)).candidate.launchTemplate.minLiquidity, limit);
    assert.throws(() => check(liquidity(limit + 1n)), /tick capacity/);
});
