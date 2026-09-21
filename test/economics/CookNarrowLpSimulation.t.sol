// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PositionConfig } from "v4-periphery/test/shared/PositionConfig.sol";
import { CookLpRewardsTest } from "../integration/CookLpRewards.t.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";

/// @notice T04 narrow-range external-LP extraction bound and buyback coexistence simulation.
contract CookNarrowLpSimulationTest is CookLpRewardsTest {
    int24 private constant NARROW_HALF_WIDTH = 3_600;

    function test_simulation_NarrowLpCannotExtractMoreThanTheEntireLpAllocation() external {
        PositionConfig memory narrow = _activeRange(NARROW_HALF_WIDTH);
        uint256 tokenId = lpm.nextTokenId();
        uint128 liquidity = _liquidityFor(ALICE, narrow);
        vm.prank(ALICE);
        mint(narrow, liquidity, ALICE, bytes(""));

        uint256 immediateBefore = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(tokenId, narrow, bytes(""));
        assertEq(paired.balanceOf(ALICE), immediateBefore);

        for (uint256 round; round < 5; ++round) {
            _buy(BOB, 10 ether);
            _sellAll(BOB);
        }
        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);

        uint256 beforeFirstCollection = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(tokenId, narrow, bytes(""));
        uint256 firstReward = paired.balanceOf(ALICE) - beforeFirstCollection;
        assertGt(firstReward, 0);

        vm.warp(START + 9_001);
        uint256 beforeStabilizationCollection = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(tokenId, narrow, bytes(""));
        uint256 stabilizationReward = paired.balanceOf(ALICE) - beforeStabilizationCollection;

        uint256 supplyBefore = token.totalSupply();
        ICookCore.AccountingView memory beforeBuyback = core.accounting(address(token));
        (uint256 spent, uint256 burned) = core.executeBuyback(address(token));
        assertGt(spent, 0);
        assertGt(burned, 0);
        assertEq(token.totalSupply(), supplyBefore - burned);
        assertEq(core.accounting(address(token)).buybackBudget, beforeBuyback.buybackBudget - spent);

        uint256 beforeSecondCollection = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(tokenId, narrow, bytes(""));
        uint256 totalReward =
            firstReward + stabilizationReward + paired.balanceOf(ALICE) - beforeSecondCollection;
        uint256 maximumLpAllocation = core.accounting(address(token)).cumulativeTradeFees * 30 / 100;
        emit log_named_uint("narrow LP paired reward (raw)", totalReward);
        emit log_named_uint("all LP allocation (raw)", maximumLpAllocation);
        emit log_named_uint(
            "narrow LP extraction (bps of all LP allocation)",
            totalReward * 10_000 / maximumLpAllocation
        );
        assertLe(totalReward, maximumLpAllocation);

        vm.prank(ALICE);
        decreaseLiquidity(tokenId, narrow, liquidity, bytes(""));
        vm.prank(ALICE);
        burn(tokenId, narrow, bytes(""));
        assertLe(core.pairedAssetLiability(address(paired)), paired.balanceOf(address(core)));
    }

    function test_simulation_NarrowLpIncrementalPnlStaysWithinAllocatedReward() external {
        uint256 checkpoint = vm.snapshotState();
        uint256 controlEndingBalance = _runComparableScenario(false);
        assertTrue(vm.revertToState(checkpoint));
        uint256 strategyEndingBalance = _runComparableScenario(true);
        uint256 lpAllocation = core.accounting(address(token)).cumulativeTradeFees * 30 / 100;

        int256 incrementalPnl = int256(strategyEndingBalance) - int256(controlEndingBalance);
        emit log_named_int("narrow LP incremental PnL before gas (raw)", incrementalPnl);
        emit log_named_uint("narrow LP allocation ceiling (raw)", lpAllocation);
        assertLe(strategyEndingBalance, controlEndingBalance + lpAllocation);
    }

    function _runComparableScenario(bool withNarrowLp) private returns (uint256 endingBalance) {
        PositionConfig memory narrow;
        uint256 tokenId;
        uint128 liquidity;
        if (withNarrowLp) {
            narrow = _activeRange(NARROW_HALF_WIDTH);
            tokenId = lpm.nextTokenId();
            liquidity = _liquidityFor(ALICE, narrow);
            vm.prank(ALICE);
            mint(narrow, liquidity, ALICE, bytes(""));
        }

        for (uint256 round; round < 5; ++round) {
            _buy(BOB, 10 ether);
            _sellAll(BOB);
        }
        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);

        if (withNarrowLp) {
            vm.prank(ALICE);
            collect(tokenId, narrow, bytes(""));
            vm.prank(ALICE);
            decreaseLiquidity(tokenId, narrow, liquidity, bytes(""));
            vm.prank(ALICE);
            burn(tokenId, narrow, bytes(""));
        }
        _sellAll(ALICE);
        if (core.pendingHolderDividends(address(token), ALICE) != 0) {
            vm.prank(ALICE);
            token.claimDividends();
        }
        endingBalance = paired.balanceOf(ALICE);
    }

    function _sellAll(address seller) private returns (ICookCore.SwapPreview memory result) {
        bool zeroForOne = address(token) < address(paired);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: uint128(token.balanceOf(seller)),
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: seller,
            buyMeme: false
        });
        vm.prank(seller);
        result = core.exactInput(params);
    }
}
