// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { CookObservation } from "../../src/libraries/CookObservation.sol";
import { CookTypes } from "../../src/types/CookTypes.sol";

contract CookObservationHarness {
    CookTypes.ObservationState internal _state;

    function initialize(uint40 timestamp, int24 tick, uint128 activeLiquidity) external {
        CookObservation.initialize(_state, timestamp, tick, activeLiquidity);
    }

    function write(uint40 timestamp, int24 tick, uint128 activeLiquidity) external {
        CookObservation.write(_state, timestamp, tick, activeLiquidity);
    }

    function consult(uint40 timestamp) external view returns (int24 tick, uint160 sqrtPriceX96) {
        return CookObservation.consult(_state, timestamp);
    }

    function snapshot() external view returns (ICookCore.ObservationView memory) {
        return CookObservation.snapshot(_state);
    }
}

contract CookObservationTest is Test {
    CookObservationHarness internal observation;

    function setUp() external {
        observation = new CookObservationHarness();
        observation.initialize(1_000, -101, 1);
    }

    function test_1799FailsAnd1800SucceedsWithIdleExtension() external {
        vm.expectRevert(CookObservation.InsufficientBuybackHistory.selector);
        observation.consult(2_799);
        (int24 meanTick, uint160 sqrtPriceX96) = observation.consult(2_800);
        assertEq(meanTick, -101);
        assertEq(sqrtPriceX96, TickMath.getSqrtPriceAtTick(-101));
    }

    function test_negativeTickRoundsTowardNegativeInfinity() external {
        observation.write(1_900, -100, 1);
        (int24 meanTick,) = observation.consult(2_800);
        assertEq(meanTick, -101);
    }

    function test_positiveDurationZeroLiquidityResetsWindow() external {
        observation.write(2_000, -101, 0);
        observation.write(2_001, -101, 1);
        vm.expectRevert(CookObservation.InsufficientBuybackHistory.selector);
        observation.consult(3_800);
        (int24 meanTick,) = observation.consult(3_801);
        assertEq(meanTick, -101);
    }

    function test_sameTimestampInactiveTransitionConsumesNoAdditionalSlot() external {
        observation.write(1_500, -101, 0);
        observation.write(1_500, -101, 1);

        ICookCore.ObservationView memory state = observation.snapshot();
        assertEq(state.count, 2);
        assertEq(state.validSince, 1_000);
        (int24 meanTick,) = observation.consult(2_800);
        assertEq(meanTick, -101);
    }

    function test_fullRingUsesBoundedLookupAndPreservesWindow() external {
        CookObservationHarness saturated = new CookObservationHarness();
        saturated.initialize(1_000, 100, 1);
        for (uint40 timestamp = 1_001; timestamp <= 3_050; ++timestamp) {
            saturated.write(timestamp, 100, 1);
        }

        assertEq(saturated.snapshot().count, 2_048);
        uint256 gasBefore = gasleft();
        (int24 meanTick,) = saturated.consult(3_050);
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("saturated production observation consult gas", gasUsed);
        assertEq(meanTick, 100);
        assertLt(gasUsed, 150_000);
    }

    function test_oldPriceAccumulatesBeforeStateChange() external {
        observation.write(1_900, 99, 1);
        (int24 meanTick,) = observation.consult(2_800);
        assertEq(meanTick, -1);
    }

    function test_rejectsBackwardsTimeAndSecondInitialization() external {
        vm.expectRevert(CookObservation.ObservationTimeWentBackwards.selector);
        observation.write(999, 0, 1);
        vm.expectRevert(CookObservation.ObservationAlreadyInitialized.selector);
        observation.initialize(1_001, 0, 1);
    }

    function test_fullTimestampDomainFitsPackedCumulativeForBothSigns() external {
        CookObservationHarness positive = new CookObservationHarness();
        positive.initialize(0, TickMath.MAX_TICK, 1);
        positive.write(type(uint40).max, TickMath.MIN_TICK, 1);
        int64 expectedPositive =
            int64(int256(TickMath.MAX_TICK) * int256(uint256(type(uint40).max)));
        assertEq(positive.snapshot().tickCumulative, expectedPositive);
        assertEq(positive.snapshot().tickAfter, TickMath.MIN_TICK);

        CookObservationHarness negative = new CookObservationHarness();
        negative.initialize(0, TickMath.MIN_TICK, 1);
        negative.write(type(uint40).max, TickMath.MAX_TICK, 1);
        int64 expectedNegative =
            int64(int256(TickMath.MIN_TICK) * int256(uint256(type(uint40).max)));
        assertEq(negative.snapshot().tickCumulative, expectedNegative);
        assertEq(negative.snapshot().tickAfter, TickMath.MAX_TICK);
    }
}
