// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { HolderIndexMath } from "../../src/experiments/HolderIndexMath.sol";

contract HolderIndexMathHarness {
    function distribute(uint256 reward, uint256 supply, uint256 remainder)
        external
        pure
        returns (uint256, uint256)
    {
        return HolderIndexMath.distribute(reward, supply, remainder);
    }

    function accrue(uint256 balance, uint256 indexDelta, uint256 remainder)
        external
        pure
        returns (uint256, uint256)
    {
        return HolderIndexMath.accrue(balance, indexDelta, remainder);
    }
}

contract HolderIndexMathTest is Test {
    uint256 internal constant K = 1e36;
    HolderIndexMathHarness internal harness = new HolderIndexMathHarness();

    function test_holderTransferVectorKeepsBothHalves() external view {
        uint256 supply = 1_000 ether;
        (uint256 halfHourIndex,) = harness.distribute(30 ether, supply, 0);
        (uint256 alice,) = harness.accrue(100 ether, halfHourIndex, 0);
        (uint256 bob,) = harness.accrue(100 ether, halfHourIndex, 0);
        assertEq(alice, 3 ether);
        assertEq(bob, 3 ether);
    }

    function test_personalFractionSurvivesRepeatedSettlement() external view {
        (uint256 first, uint256 remainder) = harness.accrue(1, K / 3, 0);
        assertEq(first, 0);
        (uint256 second, uint256 nextRemainder) = harness.accrue(1, K / 3, remainder);
        assertEq(second, 0);
        (uint256 third, uint256 finalRemainder) = harness.accrue(1, K - 2 * (K / 3), nextRemainder);
        assertEq(third, 1);
        assertEq(finalRemainder, 0);
    }

    function test_maxSupplyAndUint128RewardFit() external view {
        uint256 maxSupply = 10_000_000_000 ether;
        (uint256 indexDelta, uint256 remainder) =
            harness.distribute(type(uint128).max, maxSupply, 0);
        assertGt(indexDelta, 0);
        assertLt(remainder, maxSupply);
    }

    function testFuzz_distributionConservesScaledNumerator(uint128 reward, uint96 supply)
        external
        view
    {
        supply = uint96(bound(supply, 1, 10_000_000_000 ether));
        (uint256 indexDelta, uint256 remainder) = harness.distribute(reward, supply, 0);
        assertEq(uint256(reward) * K, indexDelta * uint256(supply) + remainder);
        assertLt(remainder, supply);
    }
}

