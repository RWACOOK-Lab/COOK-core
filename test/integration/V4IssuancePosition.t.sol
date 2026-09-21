// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { SqrtPriceMath } from "v4-core/src/libraries/SqrtPriceMath.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { IssuanceInventoryMath } from "../../src/experiments/IssuanceInventoryMath.sol";

contract V4IssuancePositionTest is Deployers {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint24 internal nextFee = 10_000;

    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
    }

    function test_allFiftyFourVectorsCreateRealSingleSidedPositionAndFirstBuy() external {
        int24[9] memory tier21m = [
            int24(421_920), 375_840, 145_560, 398_880, 352_800, 122_580, 352_800, 306_780, 76_500
        ];
        int24[9] memory tier1b = [
            int24(460_560), 414_480, 184_200, 437_520, 391_440, 161_160, 391_440, 345_420, 115_140
        ];
        int24[9] memory tier10b = [
            int24(483_540), 437_520, 207_240, 460_560, 414_480, 184_200, 414_480, 368_460, 138_180
        ];

        _exerciseSet(21_000_000 ether, tier21m);
        _exerciseSet(1_000_000_000 ether, tier1b);
        _exerciseSet(10_000_000_000 ether, tier10b);
    }

    function test_bothLaunchOrderingsCanReachFarBoundaryAndReverse() external {
        _assertBoundaryRoundTrip(true);
        _assertBoundaryRoundTrip(false);
    }

    function test_externalLpSupportsFullRangeAndSpecifiedRanges() external {
        int24 initialTick = -120;
        PoolKey memory pool = _newPool(initialTick);
        uint128 launchLiquidity = 1e18;
        _add(pool, initialTick, TickMath.maxUsableTick(60), launchLiquidity, bytes32(0));

        swapRouter.swap(
            pool,
            IPoolManager.SwapParams({
                zeroForOne: false,
                amountSpecified: -1e16,
                sqrtPriceLimitX96: TickMath.getSqrtPriceAtTick(0)
            }),
            PoolSwapTest.TestSettings(false, false),
            ZERO_BYTES
        );
        (, int24 currentTick,,) = manager.getSlot0(pool.toId());
        int24 center = (currentTick / 60) * 60;

        BalanceDelta full = _add(
            pool, TickMath.minUsableTick(60), TickMath.maxUsableTick(60), 1e12, bytes32(uint256(1))
        );
        assertLt(full.amount0(), 0);
        assertLt(full.amount1(), 0);

        BalanceDelta inRange = _add(pool, center - 60, center + 120, 1e12, bytes32(uint256(2)));
        assertLt(inRange.amount0(), 0);
        assertLt(inRange.amount1(), 0);

        BalanceDelta above = _add(pool, center + 120, center + 240, 1e12, bytes32(uint256(3)));
        assertLt(above.amount0(), 0);
        assertEq(above.amount1(), 0);

        BalanceDelta below = _add(pool, center - 240, center - 120, 1e12, bytes32(uint256(4)));
        assertEq(below.amount0(), 0);
        assertLt(below.amount1(), 0);
    }

    function test_outOfRangeInitializationPriceIsRejected() external {
        PoolKey memory pool = PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: nextFee++,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        vm.expectRevert();
        manager.initialize(pool, TickMath.MIN_SQRT_PRICE - 1);
    }

    function _exerciseSet(uint256 supply, int24[9] memory absoluteTicks) private {
        for (uint256 i; i < absoluteTicks.length; ++i) {
            _exerciseLaunch(supply, -absoluteTicks[i], true);
            _exerciseLaunch(supply, absoluteTicks[i], false);
        }
    }

    function _exerciseLaunch(uint256 supply, int24 initialTick, bool memeIsToken0) private {
        PoolKey memory pool = _newPool(initialTick);
        uint128 liquidity;
        uint256 used;
        uint256 tail;
        int24 lower;
        int24 upper;
        if (memeIsToken0) {
            (liquidity, used, tail) = IssuanceInventoryMath.token0Inventory(supply, initialTick, 60);
            lower = initialTick;
            upper = TickMath.maxUsableTick(60);
        } else {
            (liquidity, used, tail) = IssuanceInventoryMath.token1Inventory(supply, initialTick, 60);
            lower = TickMath.minUsableTick(60);
            upper = initialTick;
        }

        BalanceDelta deposit = _add(pool, lower, upper, liquidity, bytes32(0));
        if (memeIsToken0) {
            assertEq(uint256(uint128(-deposit.amount0())), used);
            assertEq(deposit.amount1(), 0);
        } else {
            assertEq(deposit.amount0(), 0);
            assertEq(uint256(uint128(-deposit.amount1())), used);
        }
        assertEq(used + tail, supply);
        assertLe(tail, 1e12);

        int24 insideTick = memeIsToken0 ? initialTick + 60 : initialTick - 60;
        uint160 initialPrice = TickMath.getSqrtPriceAtTick(initialTick);
        uint160 insidePrice = TickMath.getSqrtPriceAtTick(insideTick);
        uint256 stepInput = memeIsToken0
            ? SqrtPriceMath.getAmount1Delta(initialPrice, insidePrice, liquidity, true)
            : SqrtPriceMath.getAmount0Delta(insidePrice, initialPrice, liquidity, true);
        uint256 grossInput = stepInput + (stepInput / 100) + 2;
        assertLe(grossInput, uint256(uint128(type(int128).max)));

        BalanceDelta firstBuy = swapRouter.swap(
            pool,
            IPoolManager.SwapParams({
                zeroForOne: !memeIsToken0,
                amountSpecified: -int256(grossInput),
                sqrtPriceLimitX96: insidePrice
            }),
            PoolSwapTest.TestSettings(false, false),
            ZERO_BYTES
        );
        if (memeIsToken0) {
            assertGt(firstBuy.amount0(), 0);
            assertLt(firstBuy.amount1(), 0);
        } else {
            assertLt(firstBuy.amount0(), 0);
            assertGt(firstBuy.amount1(), 0);
        }
        assertGt(manager.getLiquidity(pool.toId()), 0);
    }

    function _assertBoundaryRoundTrip(bool memeIsToken0) private {
        int24 initialTick = memeIsToken0 ? int24(-120) : int24(120);
        PoolKey memory pool = _newPool(initialTick);
        int24 lower = -120;
        int24 upper = 120;
        _add(pool, lower, upper, 1e18, bytes32(0));

        bool buyZeroForOne = !memeIsToken0;
        uint160 farPrice = TickMath.getSqrtPriceAtTick(memeIsToken0 ? upper : lower);
        BalanceDelta buy = swapRouter.swap(
            pool,
            IPoolManager.SwapParams({
                zeroForOne: buyZeroForOne, amountSpecified: -1 ether, sqrtPriceLimitX96: farPrice
            }),
            PoolSwapTest.TestSettings(false, false),
            ZERO_BYTES
        );
        assertGt(memeIsToken0 ? buy.amount0() : buy.amount1(), 0);
        (uint160 atFar,,,) = manager.getSlot0(pool.toId());
        assertEq(atFar, farPrice);
        assertEq(manager.getLiquidity(pool.toId()), 0);

        uint160 launchPrice = TickMath.getSqrtPriceAtTick(initialTick);
        BalanceDelta reverse = swapRouter.swap(
            pool,
            IPoolManager.SwapParams({
                zeroForOne: memeIsToken0, amountSpecified: -1 ether, sqrtPriceLimitX96: launchPrice
            }),
            PoolSwapTest.TestSettings(false, false),
            ZERO_BYTES
        );
        assertGt(memeIsToken0 ? reverse.amount1() : reverse.amount0(), 0);
        (uint160 recovered,,,) = manager.getSlot0(pool.toId());
        assertEq(recovered, launchPrice);
    }

    function _newPool(int24 initialTick) private returns (PoolKey memory pool) {
        pool = PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: nextFee++,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        manager.initialize(pool, TickMath.getSqrtPriceAtTick(initialTick));
    }

    function _add(PoolKey memory pool, int24 lower, int24 upper, uint128 liquidity, bytes32 salt)
        private
        returns (BalanceDelta delta)
    {
        delta = modifyLiquidityRouter.modifyLiquidity(
            pool,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower,
                tickUpper: upper,
                liquidityDelta: int256(uint256(liquidity)),
                salt: salt
            }),
            ZERO_BYTES
        );
    }
}
