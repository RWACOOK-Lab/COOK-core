// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { FeeMath } from "../../src/experiments/FeeMath.sol";

contract FeeMathHarness {
    function maxPoolInput(uint256 gross, uint16 feeBps) external pure returns (uint256) {
        return FeeMath.maxPoolInput(gross, feeBps);
    }

    function settleBuy(uint256 gross, uint256 actual, uint16 feeBps)
        external
        pure
        returns (FeeMath.BuyResult memory)
    {
        return FeeMath.settleBuy(gross, actual, feeBps);
    }

    function settleSell(uint256 output, uint16 feeBps) external pure returns (uint256, uint256) {
        return FeeMath.settleSell(output, feeBps);
    }
}

contract FeeMathTest is Test {
    FeeMathHarness internal harness = new FeeMathHarness();

    function test_partialFillCounterexample() external view {
        FeeMath.BuyResult memory result = harness.settleBuy(100, 49, 200);
        assertEq(result.poolInput, 49);
        assertEq(result.fee, 1);
        assertEq(result.spent, 50);
        assertEq(result.unused, 50);
    }

    function test_fullFillPreservesIntegerStair() external view {
        assertEq(harness.maxPoolInput(51, 200), 49);
        FeeMath.BuyResult memory result = harness.settleBuy(51, 49, 200);
        assertEq(result.fee, 2);
        assertEq(result.spent, 51);
        assertEq(result.unused, 0);
    }

    function test_sellFeeRoundsUp() external view {
        (uint256 fee, uint256 net) = harness.settleSell(51, 200);
        assertEq(fee, 2);
        assertEq(net, 49);
    }

    function testFuzz_buyConservation(uint96 gross, uint96 actualSeed, uint16 feeIndex)
        external
        view
    {
        uint16[3] memory rates = [uint16(100), 200, 300];
        uint16 rate = rates[feeIndex % 3];
        gross = uint96(bound(gross, 2, type(uint96).max));
        uint256 maximum = harness.maxPoolInput(gross, rate);
        vm.assume(maximum > 0);
        uint256 actual = bound(actualSeed, 1, maximum);

        FeeMath.BuyResult memory result = harness.settleBuy(gross, actual, rate);
        assertEq(result.spent, result.poolInput + result.fee);
        assertEq(gross, result.spent + result.unused);
        assertEq(result.poolInput, actual);
        assertLe(result.spent, gross);
    }
}

