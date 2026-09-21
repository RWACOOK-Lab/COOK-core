// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { RewardAccountingModel } from "../../src/experiments/RewardAccountingModel.sol";

contract RewardAccountingModelTest is Test {
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA401);
    address internal constant CORE = address(0xC0DE);

    uint40 internal constant START = 7_200;
    RewardAccountingModel internal model;

    function setUp() external {
        address[] memory excluded = new address[](1);
        excluded[0] = CORE;
        model = new RewardAccountingModel(30, 20, 10, START, excluded);
    }

    function test_cumulativeSplitRecoversSmallPaymentRemainder() external {
        model.recordTradeFee(9, START + 1);
        assertEq(model.splitLp(), 2);
        assertEq(model.splitPlatform(), 0);
        assertEq(model.splitHolder(), 2);
        assertEq(model.splitBuyback(), 1);
        assertEq(model.splitDev(), 0);
        assertEq(model.splitReserve(), 4);
        _assertConserved();

        model.recordTradeFee(1, START + 2);
        assertEq(model.splitLp(), 3);
        assertEq(model.splitPlatform(), 1);
        assertEq(model.splitHolder(), 3);
        assertEq(model.splitBuyback(), 2);
        assertEq(model.splitDev(), 1);
        assertEq(model.splitReserve(), 0);
        _assertConserved();
    }

    function test_holderTransferSettlesOldBalanceBeforeNewBalance() external {
        model.setBalance(ALICE, 100 ether, START);
        model.setBalance(BOB, 900 ether, START);
        model.recordTradeFee(100 ether, START + 1);

        uint40 halfRelease = START + 5_400;
        model.setBalance(ALICE, 0, halfRelease);
        model.setBalance(BOB, 1_000 ether, halfRelease);
        assertEq(model.claimHolder(ALICE, halfRelease), 1.5 ether);

        uint40 releaseEnd = START + 7_200;
        assertEq(model.claimHolder(BOB, releaseEnd), 28.5 ether);
        assertEq(model.claimHolder(ALICE, releaseEnd), 0);
        _assertConserved();
    }

    function test_newIncomeDoesNotExtendExistingReleaseWindow() external {
        model.setBalance(ALICE, 1 ether, START);
        model.recordTradeFee(100 ether, START + 1);
        model.recordTradeFee(100 ether, START + 5_400);

        assertEq(model.claimHolder(ALICE, START + 7_200), 30 ether);
        assertEq(model.claimHolder(ALICE, START + 9_000), 15 ether);
        assertEq(model.claimHolder(ALICE, START + 10_800), 15 ether);
        _assertConserved();
    }

    function test_emptyHolderWindowIsRedirectedToBuyback() external {
        model.recordTradeFee(100, START + 1);
        model.advance(START + 7_200);
        (,,,,,, uint256 reserveBefore) = model.holderStream();
        assertEq(reserveBefore, 0);
        assertEq(model.buybackBalance(), 50);

        model.setBalance(ALICE, 1, START + 7_200);
        assertEq(model.claimHolder(ALICE, START + 10_800), 0);
        assertEq(model.claimHolder(ALICE, START + 14_400), 0);
        _assertConserved();
    }

    function test_lastHolderExitRedirectsAllUnvestedIncome() external {
        model.setBalance(ALICE, 1, START);
        model.recordTradeFee(100, START + 1);
        model.setBalance(ALICE, 0, START + 2);
        assertEq(model.buybackBalance(), 50);
        (,,, uint256 collecting, uint256 releasing,, uint256 reserve) = model.holderStream();
        assertEq(collecting, 0);
        assertEq(releasing, 0);
        assertEq(reserve, 0);

        model.setBalance(BOB, 1, START + 3);
        assertEq(model.claimHolder(BOB, START + 7_200), 0);
        _assertConserved();
    }

    function test_dustEntryBeforeLargeHolderExitCannotInheritOldBudget() external {
        model.setBalance(ALICE, 10_000, START);
        model.recordTradeFee(100, START + 1);
        model.setBalance(BOB, 99, START + 2);
        model.setBalance(ALICE, 0, START + 3);

        assertEq(model.holderSupplyBaseline(), 0);
        assertEq(model.buybackBalance(), 50);
        model.advance(START + 7_200);
        assertEq(model.claimHolder(BOB, START + 7_200), 0);
        _assertConserved();
    }

    function test_remainingOnePercentCohortKeepsUnvestedBudget() external {
        model.setBalance(ALICE, 10_000, START);
        model.recordTradeFee(100, START + 1);
        model.setBalance(ALICE, 9_900, START + 2);
        model.setBalance(BOB, 100, START + 2);
        model.setBalance(ALICE, 0, START + 3);

        assertEq(model.buybackBalance(), 20);
        assertEq(model.holderSupplyBaseline(), 10_000);
        model.advance(START + 7_200);
        assertEq(model.claimHolder(BOB, START + 7_200), 30);
        _assertConserved();
    }

    function test_temporaryLargeHolderCannotRaiseOldBudgetCollapseThreshold() external {
        model.setBalance(ALICE, 100, START);
        model.recordTradeFee(100, START + 1);

        // Bob temporarily makes the eligible supply more than 100x larger.
        // Alice never changes her balance, so Bob's round trip must not cause
        // Alice's existing unvested budget to be redirected.
        model.setBalance(BOB, 10_000, START + 2);
        model.setBalance(BOB, 0, START + 3);

        assertEq(model.buybackBalance(), 20);
        assertEq(model.holderSupplyBaseline(), 100);
        model.advance(START + 7_200);
        assertEq(model.claimHolder(ALICE, START + 7_200), 30);
        _assertConserved();
    }

    function test_collapseTimestampRedirectsSameBlockIncomeThenAllowsLaterCohort() external {
        model.setBalance(ALICE, 10_000, START);
        model.recordTradeFee(100, START + 1);
        model.setBalance(BOB, 99, START + 2);
        model.setBalance(ALICE, 0, START + 3);

        model.recordTradeFee(100, START + 3);
        assertEq(model.buybackBalance(), 100);
        (,,, uint256 sameBlockCollecting,,,) = model.holderStream();
        assertEq(sameBlockCollecting, 0);

        model.recordTradeFee(100, START + 4);
        assertEq(model.buybackBalance(), 120);
        (,,, uint256 laterCollecting,,,) = model.holderStream();
        assertEq(laterCollecting, 30);
        assertEq(model.holderSupplyBaseline(), 99);
        _assertConserved();
    }

    function test_emptyLpWindowRecoversThenMovesToV4Ledger() external {
        model.recordTradeFee(100, START + 1);
        model.advance(START + 7_200);
        (,,,,,, uint256 reserveBefore) = model.lpStream();
        assertEq(reserveBefore, 30);

        model.setActiveLiquidity(1, START + 7_200);
        model.advance(START + 14_400);
        assertEq(model.lpReady(), 30);
        model.flushLpToV4(30, START + 14_400);
        assertEq(model.lpReady(), 0);
        assertEq(model.v4Escrow(), 30);
        _assertConserved();

        model.settleV4Claim(30);
        assertEq(model.v4Escrow(), 0);
        _assertConserved();
    }

    function test_lpRemovalCreditsOldLiquidityAndReservesLaterWindow() external {
        model.setActiveLiquidity(1, START);
        model.recordTradeFee(100, START + 1);
        model.setActiveLiquidity(0, START + 5_400);
        assertEq(model.lpReady(), 15);

        model.advance(START + 7_200);
        (,,,,,, uint256 reserve) = model.lpStream();
        assertEq(reserve, 15);
        _assertConserved();
    }

    function test_globalRemainderIsIsolatedBeforeBalanceCompositionChanges() external {
        model.setBalance(ALICE, 1, START);
        model.setBalance(BOB, 2, START);
        model.recordTradeFee(4, START + 1);
        model.advance(START + 7_200);
        assertEq(model.holderNumeratorRemainder(), 1);

        model.setBalance(CAROL, 1, START + 7_200);
        assertEq(model.holderNumeratorRemainder(), 0);
        assertEq(model.holderScaledReserve(), 1);
        assertEq(model.claimHolder(CAROL, START + 7_200), 0);
        _assertConserved();
    }

    function test_monthsOfIdleAdvanceInConstantWork() external {
        model.setBalance(ALICE, 1 ether, START);
        model.setActiveLiquidity(1, START);
        model.recordTradeFee(100 ether, START + 1);

        uint256 gasBefore = gasleft();
        model.advance(START + uint40(180 days));
        uint256 gasUsed = gasBefore - gasleft();
        assertLt(gasUsed, 250_000);
        assertEq(model.claimHolder(ALICE, START + uint40(180 days)), 30 ether);
        assertEq(model.lpReady(), 30 ether);
        _assertConserved();
    }

    function test_excludedBalancesNeverEnterEligibleSupply() external {
        model.setBalance(CORE, 1_000 ether, START);
        assertEq(model.eligibleSupply(), 0);
        model.recordTradeFee(100, START + 1);
        model.advance(START + 7_200);
        assertEq(model.claimHolder(CORE, START + 7_200), 0);
        (,,,,,, uint256 reserve) = model.holderStream();
        assertEq(reserve, 0);
        assertEq(model.buybackBalance(), 50);
        _assertConserved();
    }

    function test_selfCallAndRepeatedTimestampAreIdempotent() external {
        model.setBalance(ALICE, 1, START);
        model.recordTradeFee(100, START + 1);
        model.advanceViaSelf(START + 5_400);
        uint256 indexAfterFirst = model.holderIndex();
        uint256 obligationsAfterFirst = model.totalObligations();
        model.advance(START + 5_400);
        assertEq(model.holderIndex(), indexAfterFirst);
        assertEq(model.totalObligations(), obligationsAfterFirst);
        _assertConserved();
    }

    function test_launchRevenueSkipsLpAndPlatformAndZeroAmountIsNoop() external {
        model.recordLaunchRevenue(60, START + 1);
        assertEq(model.launchHolder(), 30);
        assertEq(model.launchBuyback(), 20);
        assertEq(model.launchDev(), 10);
        assertEq(model.splitLp(), 0);
        assertEq(model.platformBalance(), 0);
        uint256 beforeObligations = model.totalObligations();
        model.recordLaunchRevenue(0, START + 2);
        assertEq(model.totalObligations(), beforeObligations);
        _assertConserved();
    }

    function test_claimsAndSpendingPreserveConservation() external {
        model.setBalance(ALICE, 1, START);
        model.setActiveLiquidity(1, START);
        model.recordTradeFee(100, START + 1);
        model.advance(START + 7_200);

        model.claimHolder(ALICE, START + 7_200);
        model.flushLpToV4(30, START + 7_200);
        model.claimPlatform(10);
        model.claimDev(10);
        model.spendBuyback(20);
        _assertConserved();
    }

    function test_totalRewardRangeFailsExplicitlyAtUint128Boundary() external {
        model.recordTradeFee(type(uint128).max, START + 1);
        vm.expectRevert(RewardAccountingModel.RewardRangeExceeded.selector);
        model.recordLaunchRevenue(1, START + 2);
        _assertConserved();
    }

    function testFuzz_conservationAcrossStateSequence(
        uint64 firstFee,
        uint64 secondFee,
        uint96 aliceBalance,
        uint96 bobBalance
    ) external {
        aliceBalance = uint96(bound(aliceBalance, 1, 10_000_000_000 ether));
        bobBalance = uint96(bound(bobBalance, 1, 10_000_000_000 ether));
        model.setBalance(ALICE, aliceBalance, START);
        model.setBalance(BOB, bobBalance, START);
        model.setActiveLiquidity(1, START);
        model.recordTradeFee(firstFee, START + 1);
        model.advance(START + 5_400);
        model.setBalance(ALICE, aliceBalance / 2, START + 5_400);
        model.recordTradeFee(secondFee, START + 5_401);
        model.advanceViaSelf(START + 14_400);
        model.claimHolder(ALICE, START + 14_400);
        model.claimHolder(BOB, START + 14_400);
        _assertConserved();
    }

    function _assertConserved() private view {
        assertEq(model.totalSystemAssets(), model.totalObligations());
    }
}
