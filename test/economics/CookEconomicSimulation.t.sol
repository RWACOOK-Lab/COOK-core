// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { SqrtPriceMath } from "v4-core/src/libraries/SqrtPriceMath.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { CookEconomicReviewTest } from "./CookEconomicReview.t.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

/// @notice T04 availability and multi-window economic simulations against the real V4 manager.
/// No storage mutation is used; the inherited credit helper is limited to the zero-liquidity
/// precondition where income cannot be created through a swap by definition.
contract CookEconomicSimulationTest is CookEconomicReviewTest {
    using StateLibrary for IPoolManager;

    struct AttackCase {
        address pairedAsset;
        uint128 initialFdv;
        uint128 attackerInput;
    }

    function test_simulation_CreatorKeepsEarnedFeesAcrossEmptyRange_MemeToken0() external {
        _assertCreatorFeesAcrossEmptyRange(HIGH_PAIRED);
    }

    function test_simulation_CreatorKeepsEarnedFeesAcrossEmptyRange_MemeToken1() external {
        _assertCreatorFeesAcrossEmptyRange(LOW_PAIRED);
    }

    function test_simulation_RecoveryFeeBelongsToCreatorImmediately() external {
        CookToken meme = _createExhaustedNarrowLaunchMarket(HIGH_PAIRED);
        core.settleLaunchPosition(address(meme));
        vm.warp(14_400);
        _reviewSwap(meme, TRADER, 1 ether, false);
        (uint256 pairedRevenue,) = core.settleLaunchPosition(address(meme));
        assertGt(pairedRevenue, 0);
        vm.warp(19_800);
        (pairedRevenue,) = core.settleLaunchPosition(address(meme));
        assertEq(pairedRevenue, 0);
    }

    function _assertCreatorFeesAcrossEmptyRange(address pairedAsset) private {
        CookToken meme = _createExhaustedNarrowLaunchMarket(pairedAsset);
        PoolId poolId = PoolId.wrap(core.market(address(meme)).poolId);

        assertEq(manager.getLiquidity(poolId), 0, "buy must leave the narrow LP range");
        assertGt(meme.balanceOf(TRADER), 1 ether);
        (uint256 firstRevenue,) = core.settleLaunchPosition(address(meme));
        assertGt(firstRevenue, 0);
        (uint256 claimableBefore,) = core.creatorClaimable(address(meme));
        assertEq(claimableBefore, firstRevenue);
        vm.warp(14_400);
        ICookCore.SwapPreview memory recovery = _reviewSwap(meme, TRADER, 1 ether, false);
        assertGt(manager.getLiquidity(poolId), 0, "swap must restore active liquidity");
        assertGt(recovery.cookFee, 0);
        (uint256 secondRevenue,) = core.settleLaunchPosition(address(meme));
        assertGt(secondRevenue, 0);
        (uint256 claimableAfter,) = core.creatorClaimable(address(meme));
        assertEq(claimableAfter, claimableBefore + secondRevenue);
    }

    function _createExhaustedNarrowLaunchMarket(address pairedAsset)
        private
        returns (CookToken meme)
    {
        vm.warp(7_200);
        meme = _createNarrowLaunchMarket(pairedAsset);
        _reviewFundAndApprove(meme, TRADER, 100 ether, pairedAsset);
        _reviewSwap(meme, TRADER, 100 ether, true);
    }

    function _createNarrowLaunchMarket(address pairedAsset) private returns (CookToken meme) {
        // A shallow launch range makes the otherwise capital-intensive empty-range
        // transition reachable through ordinary V4 swaps in this regression test.
        vm.prank(address(factory));
        meme = new CookToken(
            "Narrow launch", "NARROW", 21_000_000 ether, address(core), address(manager)
        );
        bool memeIsToken0 = address(meme) < pairedAsset;
        int24 lower = memeIsToken0 ? int24(0) : -60;
        int24 upper = memeIsToken0 ? int24(60) : int24(0);
        uint128 liquidity = 1e22;
        uint256 pooledMeme = memeIsToken0
            ? SqrtPriceMath.getAmount0Delta(
                TickMath.getSqrtPriceAtTick(lower),
                TickMath.getSqrtPriceAtTick(upper),
                liquidity,
                true
            )
            : SqrtPriceMath.getAmount1Delta(
                TickMath.getSqrtPriceAtTick(lower),
                TickMath.getSqrtPriceAtTick(upper),
                liquidity,
                true
            );

        vm.startPrank(address(factory));
        core.registerMarket(
            ICookCore.RegisterMarketParams({
                token: address(meme),
                pairedAsset: pairedAsset,
                creator: CREATOR,
                devRecipient: DEV,
                poolId: core.computePoolId(address(meme), pairedAsset),
                tradeFeeBps: 200,
                holderWeight: 30,
                buybackWeight: 20,
                devWeight: 10,
                launchTickLower: lower,
                launchTickUpper: upper,
                launchPositionSalt: bytes32(0)
            })
        );
        meme.transfer(address(core), pooledMeme);
        core.seedLaunchPosition(
            address(meme),
            TickMath.getSqrtPriceAtTick(memeIsToken0 ? lower : upper),
            liquidity,
            pooledMeme
        );
        vm.stopPrank();
    }

    function test_simulation_ZeroLiquidityGapRestartsTheFullHistoryWindow() external {
        CookToken meme = _createMarket(LOW_PAIRED, "GAP");
        assertFalse(core.observation(address(meme)).activeAfter);
        _credit(address(meme), LOW_PAIRED, 1 ether);

        vm.warp(2_800);
        vm.expectRevert(ICookCore.InsufficientBuybackHistory.selector);
        core.executeBuyback(address(meme));

        _trade(address(meme), 50, TRADER);
        ICookCore.ObservationView memory activated = core.observation(address(meme));
        assertTrue(activated.activeAfter);
        assertEq(activated.validSince, 2_800);

        vm.warp(4_599);
        vm.expectRevert(ICookCore.InsufficientBuybackHistory.selector);
        core.executeBuyback(address(meme));
        vm.warp(4_600);
        (uint256 spent, uint256 burned) = core.executeBuyback(address(meme));
        assertGt(spent, 0);
        assertGt(burned, 0);
    }

    function test_simulation_UnattendedBudgetDoesNotPretendToAutoExecute() external {
        vm.warp(7_200);
        CookToken meme = _reviewMarket(5_000 ether, 200, 30, 20, 10);
        _reviewFundAndApprove(meme, TRADER, 10_000 ether);
        _reviewRoundTrips(meme, TRADER, 1_000 ether, 3);
        vm.warp(14_400);
        vm.prank(TRADER);
        meme.transfer(TRADER, 0);

        ICookCore.AccountingView memory beforeIdle = core.accounting(address(meme));
        ICookCore.ObservationView memory observationBefore = core.observation(address(meme));
        uint256 supplyBefore = meme.totalSupply();
        assertGt(beforeIdle.buybackBudget, 0);

        vm.warp(14_400 + 30 days);
        assertEq(
            keccak256(abi.encode(core.accounting(address(meme)))), keccak256(abi.encode(beforeIdle))
        );
        assertEq(meme.totalSupply(), supplyBefore);
        assertEq(core.market(address(meme)).lastSuccessfulBuyback, 0);
        assertEq(
            keccak256(abi.encode(core.observation(address(meme)))),
            keccak256(abi.encode(observationBefore))
        );

        (uint256 spent, uint256 burned) = core.executeBuyback(address(meme));
        emit log_named_uint("unattended wait (seconds)", 30 days);
        emit log_named_uint("budget used after public call (raw)", spent);
        assertGt(spent, 0);
        assertGt(burned, 0);
        assertEq(core.accounting(address(meme)).buybackBudget, beforeIdle.buybackBudget - spent);
    }

    function test_simulation_ContinuousIncomeAndSixBuybacksProgressForBothOrderings() external {
        address[2] memory pairedAssets = [HIGH_PAIRED, LOW_PAIRED];
        for (uint256 assetIndex; assetIndex < pairedAssets.length; ++assetIndex) {
            vm.warp(7_200 + assetIndex * 100_000);
            CookToken meme = _reviewMarket(pairedAssets[assetIndex], 10_000 ether, 200, 30, 20, 10);
            _reviewFundAndApprove(meme, TRADER, 100_000 ether, pairedAssets[assetIndex]);
            _reviewRoundTrips(meme, TRADER, 5_000 ether, 5);
            _ensureActive(meme, TRADER);
            vm.warp(block.timestamp + 7_200);
            vm.prank(TRADER);
            meme.transfer(TRADER, 0);

            uint256 totalNewFees;
            uint256 totalSpent;
            for (uint256 round; round < 6; ++round) {
                uint256 feesBefore = core.accounting(address(meme)).cumulativeTradeFees;
                _reviewRoundTrips(meme, TRADER, 1_000 ether, 1);
                _ensureActive(meme, TRADER);
                vm.warp(block.timestamp + 1_800);
                vm.prank(TRADER);
                meme.transfer(TRADER, 0);
                ICookCore.AccountingView memory beforeBuyback = core.accounting(address(meme));
                uint256 supplyBefore = meme.totalSupply();
                (uint256 spent, uint256 burned) = core.executeBuyback(address(meme));
                ICookCore.AccountingView memory afterBuyback = core.accounting(address(meme));

                assertGt(spent, 0, "continuous-budget buyback must execute");
                assertGt(burned, 0);
                assertLe(spent, beforeBuyback.buybackBudget / 10);
                assertEq(afterBuyback.buybackBudget, beforeBuyback.buybackBudget - spent);
                assertEq(meme.totalSupply(), supplyBefore - burned);
                totalNewFees += beforeBuyback.cumulativeTradeFees - feesBefore;
                totalSpent += spent;
            }
            emit log_named_uint("continuous rounds", 6);
            emit log_named_uint("continuous new fees (raw)", totalNewFees);
            emit log_named_uint("continuous buyback spend (raw)", totalSpent);
            assertGt(totalNewFees, 0);
            assertGt(totalSpent, 0);
        }
    }

    function test_simulation_TenWindowAttackMatrixStaysLossMakingBeforeGas() external {
        address[2] memory pairedAssets = [HIGH_PAIRED, LOW_PAIRED];
        uint128[3] memory initialFdvs =
            [uint128(1_000 ether), uint128(5_000 ether), uint128(10_000 ether)];
        uint128[2] memory attackerInputs = [uint128(1 ether), uint128(5 ether)];

        for (uint256 assetIndex; assetIndex < pairedAssets.length; ++assetIndex) {
            for (uint256 fdvIndex; fdvIndex < initialFdvs.length; ++fdvIndex) {
                for (uint256 inputIndex; inputIndex < attackerInputs.length; ++inputIndex) {
                    vm.warp(7_200);
                    AttackCase memory scenario = AttackCase({
                        pairedAsset: pairedAssets[assetIndex],
                        initialFdv: initialFdvs[fdvIndex],
                        attackerInput: attackerInputs[inputIndex]
                    });
                    int256 pnl = _tenWindowAttackPnl(scenario);
                    emit log_named_int("ten-window attack PnL before gas (raw)", pnl);
                    assertLt(pnl, 0, "ten-window attack must lose before gas");
                }
            }
        }
    }

    function test_simulation_SharedAssetMarketsKeepBudgetsAndPricesIsolated() external {
        vm.warp(7_200);
        CookToken first = _reviewMarket(HIGH_PAIRED, 5_000 ether, 200, 30, 20, 10);
        CookToken second = _reviewMarket(HIGH_PAIRED, 10_000 ether, 200, 30, 20, 10);
        _reviewFundAndApprove(first, TRADER, 100_000 ether);
        _reviewFundAndApprove(second, TRADER, 0);
        _reviewRoundTrips(first, TRADER, 1_000 ether, 3);
        _reviewRoundTrips(second, TRADER, 1_000 ether, 3);
        vm.warp(14_400);
        vm.prank(TRADER);
        first.transfer(TRADER, 0);
        vm.prank(TRADER);
        second.transfer(TRADER, 0);

        ICookCore.AccountingView memory secondAccounting = core.accounting(address(second));
        ICookCore.ObservationView memory secondObservation = core.observation(address(second));
        PoolId secondPoolId = PoolId.wrap(core.market(address(second)).poolId);
        (uint160 secondPrice,,,) = manager.getSlot0(secondPoolId);
        uint256 secondSupply = second.totalSupply();

        (uint256 firstSpent, uint256 firstBurned) = core.executeBuyback(address(first));
        assertGt(firstSpent, 0);
        assertGt(firstBurned, 0);
        (uint160 secondPriceAfter,,,) = manager.getSlot0(secondPoolId);
        assertEq(secondPriceAfter, secondPrice);
        assertEq(second.totalSupply(), secondSupply);
        assertEq(
            keccak256(abi.encode(core.accounting(address(second)))),
            keccak256(abi.encode(secondAccounting))
        );
        assertEq(
            keccak256(abi.encode(core.observation(address(second)))),
            keccak256(abi.encode(secondObservation))
        );

        (uint256 secondSpent, uint256 secondBurned) = core.executeBuyback(address(second));
        assertGt(secondSpent, 0);
        assertGt(secondBurned, 0);
    }

    function _tenWindowAttackPnl(AttackCase memory scenario) private returns (int256 pnl) {
        CookToken meme = _reviewMarket(scenario.pairedAsset, scenario.initialFdv, 100, 0, 20, 40);
        MockSPCX pairedAsset = MockSPCX(scenario.pairedAsset);
        _reviewFundAndApprove(meme, TRADER, 200_000 ether, scenario.pairedAsset);
        _reviewRoundTrips(meme, TRADER, 10_000 ether, 10);
        vm.warp(14_400);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));

        _reviewFundAndApprove(meme, DEV, 100 ether, scenario.pairedAsset);
        uint256 attackerBefore = pairedAsset.balanceOf(DEV) + pairedAsset.balanceOf(CREATOR);
        _reviewSwap(meme, DEV, scenario.attackerInput, true);
        uint256 totalSpent;
        uint256 rejected;
        for (uint256 round; round < 10; ++round) {
            if (round < 2) {
                (uint256 spent, uint256 burned) = core.executeBuyback(address(meme));
                assertGt(spent, 0, "the two permitted snapshot buybacks must execute");
                assertGt(burned, 0);
                totalSpent += spent;
            } else {
                ICookCore.AccountingView memory accountingBefore = core.accounting(address(meme));
                uint256 supplyBefore = meme.totalSupply();
                vm.expectPartialRevert(ICookCore.BuybackIncomeRefreshRequired.selector);
                core.executeBuyback(address(meme));
                assertEq(meme.totalSupply(), supplyBefore);
                assertEq(
                    keccak256(abi.encode(core.accounting(address(meme)))),
                    keccak256(abi.encode(accountingBefore))
                );
                rejected++;
            }
            if (round != 9) vm.warp(block.timestamp + 1_800);
        }
        assertEq(rejected, 8);
        _reviewSwap(meme, DEV, uint128(meme.balanceOf(DEV)), false);
        assertEq(meme.balanceOf(DEV), 0);
        vm.warp(block.timestamp + 7_200);
        core.settleLaunchPosition(address(meme));
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(meme));
        core.claimDevIncome(address(meme));
        pnl = int256(pairedAsset.balanceOf(DEV) + pairedAsset.balanceOf(CREATOR))
            - int256(attackerBefore);
        emit log_named_uint("ten-window buyback spend (raw)", totalSpent);
    }

    function _ensureActive(CookToken meme, address trader) private {
        if (!core.observation(address(meme)).activeAfter) {
            _reviewSwap(meme, trader, 50, true);
        }
        assertTrue(core.observation(address(meme)).activeAfter);
    }
}
