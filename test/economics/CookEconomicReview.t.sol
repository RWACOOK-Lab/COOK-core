// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CookBuybackTest } from "../integration/CookBuyback.t.sol";
import { CookToken } from "../../src/CookToken.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";

/// @notice Review counterexamples, not a declaration that T04 has passed.
/// Uses the existing actual-V4 fixture; no creditBuyback or storage mutation is used.
/// A passing counterexample means the documented economic behavior is reproducible.
contract CookEconomicReviewTest is CookBuybackTest {
    function test_review_UnderfundedBuybackWeightIsRejected() external {
        vm.warp(7_200);
        vm.expectRevert(CookRewardMath.InvalidWeights.selector);
        _reviewMarket(10_000 ether, 100, 0, 19, 41);
    }

    function test_review_CreatorAndDevCanRecoverAtMostSeventyPercentOfFees() external pure {
        // The adversary controls Creator, holder, and Dev income. With the
        // launch position as sole LP, 30% goes directly to Creator, while
        // holder + Dev is at most 40% because buyback is at least 20%.
        for (uint256 buybackWeight = 20; buybackWeight <= 60; ++buybackWeight) {
            for (uint256 holderWeight; holderWeight <= 60 - buybackWeight; ++holderWeight) {
                uint256 devWeight = 60 - buybackWeight - holderWeight;
                uint256 controlledWeight = holderWeight + devWeight;
                assertLe(30 + controlledWeight, 70);
            }
        }
    }

    function test_review_MinimumBuybackWeightClosesOnePercentDevRecyclingProfit() external {
        _reviewDevRecycling(100);
    }

    function test_review_MinimumBuybackWeightClosesTwoPercentDevRecyclingProfit() external {
        _reviewDevRecycling(200);
    }

    function test_review_MinimumBuybackWeightClosesThreePercentDevRecyclingProfit() external {
        _reviewDevRecycling(300);
    }

    function _reviewDevRecycling(uint16 feeBps) internal {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(10_000 ether, feeBps, 0, 20, 40);
        MockSPCX paired = MockSPCX(HIGH_PAIRED);
        _reviewFundAndApprove(meme, TRADER, 1_000_000 ether);

        // Third-party trading creates all old budgets. Its costs are not attacker revenue.
        _reviewRoundTrips(meme, TRADER, 10_000 ether, 130);
        vm.warp(14_400);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        assertEq(core.accounting(address(meme)).devClaimable, 0);

        _reviewFundAndApprove(meme, DEV, 100 ether);
        uint256 before = paired.balanceOf(DEV) + paired.balanceOf(CREATOR);
        uint256 feesBefore = core.accounting(address(meme)).cumulativeTradeFees;
        uint256 budgetBefore = core.accounting(address(meme)).buybackBudget;

        // Control: identical starting state and fee realization, without a buyback.
        uint256 checkpoint = vm.snapshotState();
        _reviewSwap(meme, DEV, 20 ether, true);
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        vm.warp(21_600);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        assertLt(paired.balanceOf(DEV) + paired.balanceOf(CREATOR), before);
        emit log_named_int(
            "control without buyback PnL before gas (raw)",
            int256(paired.balanceOf(DEV) + paired.balanceOf(CREATOR)) - int256(before)
        );
        assertTrue(vm.revertToState(checkpoint));
        vm.warp(14_400);

        uint256 gasBefore = gasleft();
        _reviewSwap(meme, DEV, 20 ether, true);
        vm.prank(DEV);
        (uint256 buybackSpent,) = core.executeBuyback(address(meme));
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        assertEq(meme.balanceOf(DEV), 0);
        uint256 afterSwaps = paired.balanceOf(DEV) + paired.balanceOf(CREATOR);

        // Realize only the fees earned by these attack swaps. The launch LP is
        // the sole LP throughout the following release period in this scenario.
        vm.warp(21_600);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        uint256 measuredGas = gasBefore - gasleft();
        uint256 afterRebates = paired.balanceOf(DEV) + paired.balanceOf(CREATOR);
        uint256 attackFees = core.accounting(address(meme)).cumulativeTradeFees - feesBefore;

        emit log_named_uint("fee bps", feeBps);
        emit log_named_uint("old third-party-funded buyback budget (raw)", budgetBefore);
        emit log_named_uint("buyback spent (raw)", buybackSpent);
        emit log_named_uint("both attack trade fees (raw)", attackFees);
        emit log_named_int("swap-only PnL before gas (raw)", int256(afterSwaps) - int256(before));
        emit log_named_uint("realized attack fee rebate (raw)", afterRebates - afterSwaps);
        emit log_named_int(
            "realized total PnL before gas (raw)", int256(afterRebates) - int256(before)
        );
        emit log_named_uint("measured attack plus collection gas (excludes tx base)", measuredGas);
        assertLt(afterSwaps, before, "without the fee rebate this round trip loses");
        assertLt(afterRebates, before, "ECON-01: positive PnL before gas");
    }

    function test_review_OrdinaryFeesKeepMakingProgressAtThePriceLimit() external {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(100 ether, 200, 30, 20, 10);
        _reviewFundAndApprove(meme, TRADER, 10_000 ether);
        _reviewRoundTrips(meme, TRADER, 100 ether, 34);
        vm.warp(14_400);
        vm.prank(TRADER);
        meme.transfer(TRADER, 0); // Materialize the empty-holder redirect before measuring.
        uint256 budget = core.accounting(address(meme)).buybackBudget;
        (uint256 minimum,) = core.buybackBounds(address(meme));
        emit log_named_uint("ordinary-fee buyback budget (raw)", budget);
        emit log_named_uint("required minimum spend (raw)", minimum);
        (uint256 firstSpent, uint256 firstBurned) = core.executeBuyback(address(meme));
        uint256 afterFirst = core.accounting(address(meme)).buybackBudget;
        assertGt(firstSpent, 0);
        assertGt(firstBurned, 0);
        assertLt(firstSpent, budget / 100, "counterexample must stay below the old 1% floor");
        assertEq(afterFirst, budget - firstSpent);

        // The next valid window can continue consuming the retained budget.
        vm.warp(14_400 + 30 days);
        vm.prank(TRADER);
        meme.transfer(TRADER, 0);
        uint256 beforeSecond = core.accounting(address(meme)).buybackBudget;
        (uint256 secondSpent, uint256 secondBurned) = core.executeBuyback(address(meme));
        assertGt(secondSpent, 0);
        assertGt(secondBurned, 0);
        assertEq(core.accounting(address(meme)).buybackBudget, beforeSecond - secondSpent);
        assertEq(core.market(address(meme)).lastSuccessfulBuyback, 14_400 + 30 days);
    }

    function test_review_EmptyHolderBudgetMovesToBuybackInsteadOfDustHolder() external {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(100 ether, 200, 30, 20, 10);
        MockSPCX paired = MockSPCX(HIGH_PAIRED);
        _reviewFundAndApprove(meme, TRADER, 100 ether);
        _reviewRoundTrips(meme, TRADER, 100 ether, 1);
        assertEq(meme.eligibleSupply(), 0);

        vm.warp(14_400);
        _reviewFundAndApprove(meme, CALLER, 2);
        _reviewSwap(meme, CALLER, 2, true);
        assertEq(meme.eligibleSupply(), meme.balanceOf(CALLER));
        assertEq(core.pendingHolderDividends(address(meme), CALLER), 0);
        ICookCore.AccountingView memory redirected = core.accounting(address(meme));
        assertEq(redirected.holderCollecting, 0);
        assertEq(redirected.holderReleasing, 0);
        assertEq(redirected.holderRescheduleReserve, 0);
        assertGt(redirected.buybackBudget, 1 ether);
        vm.warp(21_600);
        uint256 before = paired.balanceOf(CALLER);
        vm.prank(CALLER);
        vm.expectRevert(ICookCore.NothingToClaim.selector);
        meme.claimDividends();
        assertEq(paired.balanceOf(CALLER), before);
        emit log_named_uint("new holder paid (raw)", 2);
        emit log_named_uint("redirected buyback budget (raw)", redirected.buybackBudget);
    }

    function _reviewRoundTrips(CookToken meme, address trader, uint128 gross, uint256 count)
        internal
    {
        for (uint256 i; i < count; ++i) {
            _reviewSwap(meme, trader, gross, true);
            _reviewSwap(meme, trader, uint128(meme.balanceOf(trader)), false);
        }
        assertEq(meme.balanceOf(trader), 0);
    }

    function _reviewFundAndApprove(CookToken meme, address trader, uint256 pairedAmount) internal {
        _reviewFundAndApprove(meme, trader, pairedAmount, HIGH_PAIRED);
    }

    function _reviewFundAndApprove(
        CookToken meme,
        address trader,
        uint256 pairedAmount,
        address pairedAsset
    ) internal {
        MockSPCX(pairedAsset).mint(trader, pairedAmount);
        vm.startPrank(trader);
        MockSPCX(pairedAsset).approve(core.swapExecutor(), type(uint256).max);
        meme.approve(core.swapExecutor(), type(uint256).max);
        vm.stopPrank();
    }

    function _reviewSwap(CookToken meme, address trader, uint128 amount, bool buy)
        internal
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = buy != core.market(address(meme)).memeIsToken0;
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(meme),
            grossAmountIn: amount,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp),
            recipient: trader,
            buyMeme: buy
        });
        vm.prank(trader);
        result = core.exactInput(params);
    }

    function _reviewMarket(uint128 fdv, uint16 fee, uint8 holder, uint8 buyback, uint8 dev)
        internal
        returns (CookToken meme)
    {
        return _reviewMarket(HIGH_PAIRED, fdv, fee, holder, buyback, dev);
    }

    function _reviewMarket(
        address pairedAsset,
        uint128 fdv,
        uint16 fee,
        uint8 holder,
        uint8 buyback,
        uint8 dev
    ) internal returns (CookToken meme) {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: pairedAsset,
            name: "Economic Review",
            symbol: "REVIEW",
            initialSupply: 21_000_000 ether,
            initialFdv: fdv,
            tradeFeeBps: fee,
            holderWeight: holder,
            buybackWeight: buyback,
            devWeight: dev,
            devRecipient: DEV,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
        vm.prank(CREATOR);
        (address created,) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        meme = CookToken(created);
    }
}
