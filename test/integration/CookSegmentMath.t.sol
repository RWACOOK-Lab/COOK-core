// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { CookSegmentMath } from "../../src/libraries/CookSegmentMath.sol";

contract CookSegmentMathHarness {
    function stepLimit(IPoolManager manager, PoolKey memory key, bool zeroForOne, uint160 userLimit)
        external
        view
        returns (uint160 limit, bool boundaryCrossing)
    {
        return CookSegmentMath.stepLimit(manager, key, zeroForOne, userLimit);
    }
}

contract CookSegmentMathTest is Deployers {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    CookSegmentMathHarness private harness;

    function setUp() public {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        (key,) = initPool(currency0, currency1, IHooks(address(0)), 0, 60, SQRT_PRICE_1_1);
        harness = new CookSegmentMathHarness();
        modifyLiquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -120, tickUpper: 0, liquidityDelta: 1e18, salt: bytes32(0)
            }),
            bytes("")
        );
        modifyLiquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: 0, tickUpper: 120, liquidityDelta: 1e18, salt: bytes32(0)
            }),
            bytes("")
        );
    }

    function test_leftwardSegmentsMatchOneShotAtInitialTickBoundary() external {
        _assertSamePath(true, TickMath.getSqrtPriceAtTick(-100));
    }

    function test_rightwardSegmentsMatchOneShot() external {
        _assertSamePath(false, TickMath.getSqrtPriceAtTick(100));
    }

    function _assertSamePath(bool zeroForOne, uint160 userLimit) private {
        uint256 snapshot = vm.snapshotState();
        BalanceDelta single = _swap(zeroForOne, 1e17, userLimit);
        (uint160 singlePrice,,,) = manager.getSlot0(key.toId());
        assertTrue(vm.revertToState(snapshot));

        uint256 remaining = 1e17;
        int256 totalInput;
        int256 totalOutput;
        uint256 steps;
        while (remaining != 0 && steps < 16) {
            (uint160 stepPrice,) = harness.stepLimit(manager, key, zeroForOne, userLimit);
            BalanceDelta step = _swap(zeroForOne, remaining, stepPrice);
            int256 input = zeroForOne ? -int256(step.amount0()) : -int256(step.amount1());
            int256 output = zeroForOne ? int256(step.amount1()) : int256(step.amount0());
            assertGe(input, 0);
            assertGe(output, 0);
            totalInput += input;
            totalOutput += output;
            remaining -= uint256(input);
            ++steps;
            (uint160 price,,,) = manager.getSlot0(key.toId());
            if (price == userLimit) break;
        }

        assertLt(steps, 16);
        assertGt(totalInput, 0);
        assertGt(totalOutput, 0);
        int256 singleInput = zeroForOne ? -int256(single.amount0()) : -int256(single.amount1());
        assertEq(totalInput, singleInput);
        assertEq(totalOutput, zeroForOne ? int256(single.amount1()) : int256(single.amount0()));
        (uint160 segmentedPrice,,,) = manager.getSlot0(key.toId());
        assertEq(segmentedPrice, singlePrice);
    }

    function _swap(bool zeroForOne, uint256 input, uint160 limit) private returns (BalanceDelta) {
        return swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne, amountSpecified: -int256(input), sqrtPriceLimitX96: limit
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            bytes("")
        );
    }
}
