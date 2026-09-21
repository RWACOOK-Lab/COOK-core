// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { BuybackMath } from "../../src/experiments/BuybackMath.sol";

contract BuybackMathHarness {
    function bounds(uint256 budget) external pure returns (uint256, uint256) {
        return BuybackMath.spendBounds(budget);
    }

    function cap(int24 twapTick, int24 startTick, bool memeIsToken0) external pure returns (int24) {
        return BuybackMath.conservativeCapTick(twapTick, startTick, memeIsToken0);
    }

    function exact(uint160 twapSqrt, uint160 startSqrt, bool memeIsToken0)
        external
        pure
        returns (uint160)
    {
        return BuybackMath.exactSqrtPriceLimit(twapSqrt, startSqrt, memeIsToken0);
    }
}

contract BuybackMathTest is Test {
    BuybackMathHarness internal harness = new BuybackMathHarness();

    function test_budgetBoundaries() external view {
        _assertBounds(0, 0, 0);
        _assertBounds(9, 0, 0);
        _assertBounds(10, 1, 1);
        _assertBounds(99, 1, 9);
        _assertBounds(100, 1, 10);
        _assertBounds(101, 1, 10);
    }

    function test_tickCapsDoNotUseSixtyTickSpacing() external view {
        assertEq(harness.cap(0, 0, true), 24);
        assertEq(harness.cap(0, 0, false), -24);
    }

    function test_twapAboveCapRejectsBuyStartForBothOrderings() external view {
        assertEq(harness.cap(0, 200, true), 99);
        assertEq(harness.cap(0, -200, false), -99);
    }

    function test_exactSqrtLimitsUseInwardRoundingWithoutTickSpacing() external view {
        uint160 q96 = uint160(1 << 96);
        assertEq(harness.exact(q96, q96, true), 79_327_135_897_655_774_786_014_198_609);
        assertEq(harness.exact(q96, q96, false), 79_129_312_616_115_486_070_837_105_847);
    }

    function _assertBounds(uint256 budget, uint256 expectedMin, uint256 expectedTarget)
        private
        view
    {
        (uint256 minimum, uint256 target) = harness.bounds(budget);
        assertEq(minimum, expectedMin);
        assertEq(target, expectedTarget);
    }
}
