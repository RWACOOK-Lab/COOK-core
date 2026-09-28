// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { CookEconomicReviewTest } from "./CookEconomicReview.t.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { CookToken } from "../../src/CookToken.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

/// @notice Regression scenarios for economic fixes discovered during P1 review.
contract CookEconomicFixReviewTest is CookEconomicReviewTest {
    using StateLibrary for IPoolManager;

    struct TwoBuybackCase {
        address pairedAsset;
        uint128 initialFdv;
        uint128 attackerInput;
        uint8 seedRounds;
    }

    function test_fixReview_TwoBuybacksDoNotProduceDevTradingProfit() external {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(10_000 ether, 100, 0, 20, 40);
        MockSPCX paired = MockSPCX(HIGH_PAIRED);
        _reviewFundAndApprove(meme, TRADER, 100_000 ether);
        _reviewRoundTrips(meme, TRADER, 10_000 ether, 5);
        vm.warp(14_400);
        core.settleLaunchPosition(address(meme));
        core.claimDevIncome(address(meme));
        assertEq(core.accounting(address(meme)).devClaimable, 0);
        _reviewFundAndApprove(meme, DEV, 100 ether);
        uint256 before = paired.balanceOf(DEV);
        uint256 checkpoint = vm.snapshotState();

        // Same holding duration and fee realization, but only one buyback.
        _reviewSwap(meme, DEV, 5 ether, true);
        core.executeBuyback(address(meme));
        vm.warp(14_700);
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        vm.warp(21_600);
        core.settleLaunchPosition(address(meme));
        core.claimDevIncome(address(meme));
        emit log_named_int(
            "one-buyback control PnL before gas (raw)",
            int256(paired.balanceOf(DEV)) - int256(before)
        );
        assertLt(paired.balanceOf(DEV), before);
        assertTrue(vm.revertToState(checkpoint));
        vm.warp(14_400);

        uint256 gasBefore = gasleft();
        _reviewSwap(meme, DEV, 5 ether, true);
        (uint256 firstSpent,) = core.executeBuyback(address(meme));
        vm.warp(14_700);
        (uint256 secondSpent,) = core.executeBuyback(address(meme));
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        assertEq(meme.balanceOf(DEV), 0);
        vm.warp(21_600);
        core.settleLaunchPosition(address(meme));
        core.claimDevIncome(address(meme));
        uint256 measuredGas = gasBefore - gasleft();
        uint256 afterRebates = paired.balanceOf(DEV);
        emit log_named_uint("first buyback spent (raw)", firstSpent);
        emit log_named_uint("second buyback spent (raw)", secondSpent);
        emit log_named_int(
            "two-buyback PnL before gas (raw)", int256(afterRebates) - int256(before)
        );
        emit log_named_uint("measured strategy gas, excludes tx base", measuredGas);
        assertLt(afterRebates, before, "two-buyback strategy must remain loss-making before gas");
    }

    function test_fixReview_DustEntryBeforeLastExitCannotKeepOldHolderBudget() external {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(100 ether, 200, 30, 20, 10);
        _reviewFundAndApprove(meme, TRADER, 100 ether);
        _reviewFundAndApprove(meme, CALLER, 2);
        _reviewSwap(meme, TRADER, 100 ether, true);

        // The dust holder enters before the large holder exits, instead of after zero supply.
        _reviewSwap(meme, CALLER, 2, true);
        ICookCore.AccountingView memory beforeExit = core.accounting(address(meme));
        uint256 liabilityBeforeExit = core.pairedAssetLiability(HIGH_PAIRED);
        uint256 oldUnvested = beforeExit.holderCollecting + beforeExit.holderReleasing
            + beforeExit.holderRescheduleReserve;
        ICookCore.SwapPreview memory exit =
            _reviewSwap(meme, TRADER, uint128(meme.balanceOf(TRADER)), false);
        ICookCore.AccountingView memory afterExit = core.accounting(address(meme));
        assertEq(meme.balanceOf(TRADER), 0);
        assertGt(meme.eligibleSupply(), 0);
        assertEq(meme.eligibleSupply(), meme.balanceOf(CALLER));
        emit log_named_uint("remaining eligible MEME (raw)", meme.eligibleSupply());
        emit log_named_uint("old holder budget left for release (raw)", afterExit.holderCollecting);
        assertEq(afterExit.holderCollecting, 0);
        assertEq(afterExit.holderReleasing, 0);
        assertEq(afterExit.holderRescheduleReserve, 0);

        uint256 cumulativeAfterExit = beforeExit.cumulativeTradeFees + exit.cookFee;
        uint256 directBuybackDelta =
            cumulativeAfterExit * 20 / 100 - beforeExit.cumulativeTradeFees * 20 / 100;
        uint256 redirectedHolderDelta =
            cumulativeAfterExit * 30 / 100 - beforeExit.cumulativeTradeFees * 30 / 100;
        assertEq(
            afterExit.buybackBudget,
            beforeExit.buybackBudget + oldUnvested + directBuybackDelta + redirectedHolderDelta,
            "old and same-timestamp holder budgets must all reach buyback"
        );
        assertEq(afterExit.cumulativeTradeFees, cumulativeAfterExit);
        assertEq(
            core.pairedAssetLiability(HIGH_PAIRED),
            liabilityBeforeExit + exit.cookFee
                - (cumulativeAfterExit * 30 / 100 - beforeExit.cumulativeTradeFees * 30 / 100),
            "fee liability must be conserved while purposes are reclassified"
        );

        vm.warp(14_400);
        assertEq(core.pendingHolderDividends(address(meme), CALLER), 0);
        vm.prank(CALLER);
        vm.expectRevert(ICookCore.NothingToClaim.selector);
        meme.claimDividends();
        emit log_named_uint("dust entry paid (raw)", 2);
        emit log_named_uint("dust holder claimed (raw)", 0);
    }

    function test_fixReview_TwoBuybackStrategyMatrixStaysLossMaking() external {
        address[2] memory pairedAssets = [HIGH_PAIRED, LOW_PAIRED];
        uint128[2] memory initialFdvs = [uint128(10_000 ether), uint128(5_000 ether)];
        uint128[3] memory attackerInputs = [uint128(1 ether), uint128(5 ether), uint128(20 ether)];
        uint8[3] memory seedRounds = [uint8(2), uint8(5), uint8(10)];

        for (uint256 pairedIndex; pairedIndex < pairedAssets.length; ++pairedIndex) {
            for (uint256 fdvIndex; fdvIndex < initialFdvs.length; ++fdvIndex) {
                for (uint256 inputIndex; inputIndex < attackerInputs.length; ++inputIndex) {
                    for (uint256 roundsIndex; roundsIndex < seedRounds.length; ++roundsIndex) {
                        vm.warp(7_200);
                        TwoBuybackCase memory scenario = TwoBuybackCase({
                            pairedAsset: pairedAssets[pairedIndex],
                            initialFdv: initialFdvs[fdvIndex],
                            attackerInput: attackerInputs[inputIndex],
                            seedRounds: seedRounds[roundsIndex]
                        });
                        int256 pnl = _twoBuybackStrategyPnl(scenario);
                        emit log_named_int("two-buyback matrix PnL before gas (raw)", pnl);
                        assertLt(
                            pnl, 0, "two-buyback matrix case must remain loss-making before gas"
                        );
                    }
                }
            }
        }
    }

    function test_fixReview_ShallowFdvTwoBuybackBoundaryIsLossOrAtomicRejection() external {
        address[2] memory pairedAssets = [HIGH_PAIRED, LOW_PAIRED];
        uint128[3] memory attackerInputs = [uint128(1 ether), uint128(5 ether), uint128(20 ether)];
        uint8[3] memory seedRounds = [uint8(2), uint8(5), uint8(10)];

        for (uint256 pairedIndex; pairedIndex < pairedAssets.length; ++pairedIndex) {
            for (uint256 inputIndex; inputIndex < attackerInputs.length; ++inputIndex) {
                for (uint256 roundsIndex; roundsIndex < seedRounds.length; ++roundsIndex) {
                    vm.warp(7_200);
                    TwoBuybackCase memory scenario = TwoBuybackCase({
                        pairedAsset: pairedAssets[pairedIndex],
                        initialFdv: 1_000 ether,
                        attackerInput: attackerInputs[inputIndex],
                        seedRounds: seedRounds[roundsIndex]
                    });
                    if (scenario.attackerInput == 20 ether) {
                        _assertShallowBuybackIsAtomicallyRejected(scenario);
                    } else {
                        int256 pnl = _twoBuybackStrategyPnl(scenario);
                        emit log_named_int("shallow two-buyback PnL before gas (raw)", pnl);
                        assertLt(
                            pnl, 0, "executable shallow strategy must remain loss-making before gas"
                        );
                    }
                }
            }
        }
    }

    function _twoBuybackStrategyPnl(TwoBuybackCase memory scenario) private returns (int256 pnl) {
        (CookToken meme, MockSPCX paired, uint256 before) = _prepareTwoBuybackStrategy(scenario);
        _reviewSwap(meme, DEV, scenario.attackerInput, true);
        (uint256 firstSpent,) = core.executeBuyback(address(meme));
        assertGt(firstSpent, 0, "first matrix buyback must execute");
        vm.warp(14_700);
        (uint256 secondSpent,) = core.executeBuyback(address(meme));
        assertGt(secondSpent, 0, "second matrix buyback must execute");
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        assertEq(meme.balanceOf(DEV), 0);
        vm.warp(21_600);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        pnl = int256(paired.balanceOf(DEV) + paired.balanceOf(CREATOR)) - int256(before);
    }

    function _prepareTwoBuybackStrategy(TwoBuybackCase memory scenario)
        private
        returns (CookToken meme, MockSPCX paired, uint256 attackerPairedBefore)
    {
        meme = _reviewMarket(scenario.pairedAsset, scenario.initialFdv, 100, 0, 20, 40);
        paired = MockSPCX(scenario.pairedAsset);
        uint256 seedGross = 10_000 ether;
        _reviewFundAndApprove(
            meme,
            TRADER,
            seedGross * uint256(scenario.seedRounds) * 2 + 100 ether,
            scenario.pairedAsset
        );
        if (!core.market(address(meme)).memeIsToken0) {
            _reviewSwap(meme, TRADER, 50, true);
        }
        _reviewRoundTrips(meme, TRADER, uint128(seedGross), scenario.seedRounds);
        vm.warp(14_400);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        assertEq(core.accounting(address(meme)).devClaimable, 0);

        _reviewFundAndApprove(meme, DEV, 100 ether, scenario.pairedAsset);
        attackerPairedBefore = paired.balanceOf(DEV) + paired.balanceOf(CREATOR);
    }

    function _assertShallowBuybackIsAtomicallyRejected(TwoBuybackCase memory scenario) private {
        (CookToken meme, MockSPCX paired,) = _prepareTwoBuybackStrategy(scenario);
        _reviewSwap(meme, DEV, scenario.attackerInput, true);
        ICookCore.AccountingView memory accountingBefore = core.accounting(address(meme));
        ICookCore.ObservationView memory observationBefore = core.observation(address(meme));
        uint256 liabilityBefore = core.pairedAssetLiability(scenario.pairedAsset);
        uint256 corePairedBefore = paired.balanceOf(address(core));
        uint256 supplyBefore = meme.totalSupply();
        uint256 attackerMemeBefore = meme.balanceOf(DEV);
        PoolId poolId = PoolId.wrap(core.market(address(meme)).poolId);
        (uint160 priceBefore,,,) = manager.getSlot0(poolId);

        vm.expectRevert(ICookCore.PriceLimitExceeded.selector);
        core.executeBuyback(address(meme));

        (uint160 priceAfter,,,) = manager.getSlot0(poolId);
        assertEq(priceAfter, priceBefore, "rejected shallow buyback must not move pool price");
        assertEq(meme.totalSupply(), supplyBefore, "rejected shallow buyback must not burn");
        assertEq(meme.balanceOf(DEV), attackerMemeBefore, "rejected buyback must retain position");
        assertEq(
            core.pairedAssetLiability(scenario.pairedAsset),
            liabilityBefore,
            "rejected shallow buyback must preserve liability"
        );
        assertEq(
            paired.balanceOf(address(core)),
            corePairedBefore,
            "rejected shallow buyback must preserve custody"
        );
        assertEq(
            keccak256(abi.encode(core.accounting(address(meme)))),
            keccak256(abi.encode(accountingBefore)),
            "rejected shallow buyback must preserve accounting"
        );
        assertEq(
            keccak256(abi.encode(core.observation(address(meme)))),
            keccak256(abi.encode(observationBefore)),
            "rejected shallow buyback must preserve observation"
        );
    }
}
