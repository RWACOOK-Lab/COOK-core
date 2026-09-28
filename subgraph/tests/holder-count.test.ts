import { assert, describe, test } from "matchstick-as/assembly/index";
import { holderCountDelta } from "../src/token";

describe("holder count transitions", () => {
  test("counts both directions regardless of transfer role", () => {
    assert.i32Equals(holderCountDelta(false, true, false), 1);
    assert.i32Equals(holderCountDelta(true, false, false), -1);
    assert.i32Equals(holderCountDelta(false, false, false), 0);
    assert.i32Equals(holderCountDelta(true, true, false), 0);
  });

  test("never counts excluded protocol addresses", () => {
    assert.i32Equals(holderCountDelta(false, true, true), 0);
    assert.i32Equals(holderCountDelta(true, false, true), 0);
  });
});
