// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { HourlyReleaseMath } from "../../src/experiments/HourlyReleaseMath.sol";

contract HourlyReleaseMathHarness {
    function vested(uint256 amount, uint256 start, uint256 timestamp)
        external
        pure
        returns (uint256)
    {
        return HourlyReleaseMath.vested(amount, start, timestamp);
    }
}

contract HourlyReleaseMathTest is Test {
    HourlyReleaseMathHarness internal harness = new HourlyReleaseMathHarness();

    function test_releaseBoundaries() external view {
        uint256 start = 7_200;
        assertEq(harness.vested(3_601, start, start + 3_599), 0);
        assertEq(harness.vested(3_601, start, start + 3_600), 0);
        assertEq(harness.vested(3_601, start, start + 3_601), 1);
        assertEq(harness.vested(3_601, start, start + 7_199), 3_599);
        assertEq(harness.vested(3_601, start, start + 7_200), 3_601);
    }

    function test_smallBudgetsReleaseWithoutLosingRemainder() external view {
        uint256 start = 0;
        assertEq(harness.vested(1, start, 7_199), 0);
        assertEq(harness.vested(1, start, 7_200), 1);
        assertEq(harness.vested(60, start, 3_660), 1);
        assertEq(harness.vested(3_599, start, 7_199), 3_598);
        assertEq(harness.vested(3_600, start, 7_199), 3_599);
    }

    function testFuzz_vestedIsMonotonic(uint128 amount, uint32 first, uint32 second) external view {
        if (first > second) (first, second) = (second, first);
        uint256 a = harness.vested(amount, 0, first);
        uint256 b = harness.vested(amount, 0, second);
        assertLe(a, b);
        assertLe(b, amount);
    }
}

