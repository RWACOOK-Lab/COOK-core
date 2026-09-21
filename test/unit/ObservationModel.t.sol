// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { ObservationModel } from "../../src/experiments/ObservationModel.sol";

contract ObservationModelTest is Test {
    ObservationModel internal model;

    function setUp() external {
        model = new ObservationModel();
        model.initialize(1_000, -101, 1);
    }

    function test_1799FailsAnd1800Succeeds() external {
        vm.expectRevert(ObservationModel.InactiveWindow.selector);
        model.consult(2_799);
        assertEq(model.consult(2_800), -101);
    }

    function test_negativeTickRoundsTowardNegativeInfinity() external {
        model.write(1_900, -100, 1);
        assertEq(model.consult(2_800), -101);
    }

    function test_positiveDurationZeroLiquidityResetsWindow() external {
        model.write(2_000, -101, 0);
        model.write(2_001, -101, 1);
        vm.expectRevert(ObservationModel.InactiveWindow.selector);
        model.consult(3_800);
        assertEq(model.consult(3_801), -101);
    }

    function test_sameTimestampInactiveTransitionCreatesNoGap() external {
        model.write(1_500, -101, 0);
        model.write(1_500, -101, 1);
        assertEq(model.consult(3_300), -101);
    }

    function test_fullRingUsesBoundedLookupAndPreservesWindow() external {
        ObservationModel saturated = new ObservationModel();
        saturated.initialize(1_000, 100, 1);
        for (uint40 timestamp = 1_001; timestamp <= 3_050; ++timestamp) {
            saturated.write(timestamp, 100, 1);
        }

        assertEq(saturated.count(), saturated.CAPACITY());
        uint256 gasBefore = gasleft();
        int24 meanTick = saturated.consult(3_050);
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("saturated observation consult gas", gasUsed);
        assertEq(meanTick, 100);
        assertLt(gasUsed, 150_000);
    }

    function test_oldPriceAccumulatesBeforeStateChange() external {
        model.write(1_900, 99, 1);
        assertEq(model.consult(2_800), -1);
    }
}
