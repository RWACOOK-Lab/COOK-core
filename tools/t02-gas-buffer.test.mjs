import assert from "node:assert/strict";
import test from "node:test";

import { bufferedGasLimit } from "../script/buffered-json-rpc-provider.mjs";

test("adds a minimum margin to the exact gas estimate from the failed T02 transfer", () => {
    assert.equal(bufferedGasLimit(87_755n), 117_755n);
});

test("uses a twenty-percent margin for larger transactions", () => {
    assert.equal(bufferedGasLimit(1_000_000n), 1_200_000n);
    assert.equal(bufferedGasLimit(1_000_001n), 1_200_002n);
});
