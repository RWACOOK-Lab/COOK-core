// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BitMath } from "v4-core/src/libraries/BitMath.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickBitmap } from "v4-core/src/libraries/TickBitmap.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";

/// @notice Finds the end of one V4 swap step using PoolManager's current bitmap.
/// @dev A step may end at an uninitialized bitmap-word boundary. It still has
/// one active-liquidity cohort, so a paired-asset fee can be attributed there.
library CookSegmentMath {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    error SegmentPriceLimitReached();
    uint256 internal constant MAX_EMPTY_BITMAP_STEPS = 64;

    function stepLimit(IPoolManager manager, PoolKey memory key, bool zeroForOne, uint160 userLimit)
        internal
        view
        returns (uint160 limit, bool boundaryCrossing)
    {
        (uint160 currentPrice, int24 currentTick,,) = manager.getSlot0(key.toId());
        if (manager.getLiquidity(key.toId()) == 0) {
            return _skipEmptyRange(manager, key, zeroForOne, userLimit, currentTick);
        }
        if (zeroForOne) {
            (int24 nextTick,) = _leftTick(manager, key, currentTick);
            limit = TickMath.getSqrtPriceAtTick(nextTick);
            if (limit >= currentPrice) {
                // V4 crosses the current tick with zero volume, then trades
                // against the newly active LPs. Stop just before the following
                // boundary so the fee can be donated to that cohort afterward.
                (nextTick,) = _leftTick(manager, key, nextTick - 1);
                limit = TickMath.getSqrtPriceAtTick(nextTick) + 1;
                boundaryCrossing = true;
            }
            if (limit < userLimit) limit = userLimit;
            if (limit >= currentPrice) revert SegmentPriceLimitReached();
        } else {
            (int24 nextTick,) = _rightTick(manager, key, currentTick);
            limit = TickMath.getSqrtPriceAtTick(nextTick);
            if (limit <= currentPrice) {
                (nextTick,) = _rightTick(manager, key, nextTick);
                limit = TickMath.getSqrtPriceAtTick(nextTick) - 1;
                boundaryCrossing = true;
            }
            if (limit > userLimit) limit = userLimit;
            if (limit <= currentPrice) revert SegmentPriceLimitReached();
        }
    }

    function _skipEmptyRange(
        IPoolManager manager,
        PoolKey memory key,
        bool zeroForOne,
        uint160 userLimit,
        int24 currentTick
    ) private view returns (uint160 limit, bool donateAfter) {
        int24 cursor = currentTick;
        for (uint256 count; count < MAX_EMPTY_BITMAP_STEPS; ++count) {
            (int24 nextTick, bool initialized) =
                zeroForOne ? _leftTick(manager, key, cursor) : _rightTick(manager, key, cursor);
            uint160 boundaryPrice = TickMath.getSqrtPriceAtTick(nextTick);
            if (zeroForOne ? boundaryPrice <= userLimit : boundaryPrice >= userLimit) {
                return (userLimit, false);
            }
            if (initialized) {
                (, int128 liquidityNet) = manager.getTickLiquidity(key.toId(), nextTick);
                int256 entering = zeroForOne ? -int256(liquidityNet) : int256(liquidityNet);
                if (entering > 0) {
                    int24 followingTick;
                    if (zeroForOne) {
                        (followingTick,) = _leftTick(manager, key, nextTick - 1);
                        limit = TickMath.getSqrtPriceAtTick(followingTick) + 1;
                        if (limit < userLimit) limit = userLimit;
                    } else {
                        (followingTick,) = _rightTick(manager, key, nextTick);
                        limit = TickMath.getSqrtPriceAtTick(followingTick) - 1;
                        if (limit > userLimit) limit = userLimit;
                    }
                    return (limit, true);
                }
            }
            cursor = zeroForOne ? nextTick - 1 : nextTick;
        }
        revert SegmentPriceLimitReached();
    }

    function _leftTick(IPoolManager manager, PoolKey memory key, int24 tick)
        private
        view
        returns (int24 nextTick, bool initialized)
    {
        int24 compressed = TickBitmap.compress(tick, key.tickSpacing);
        (int16 wordPos, uint8 bitPos) = TickBitmap.position(compressed);
        uint256 mask = type(uint256).max >> (255 - bitPos);
        uint256 masked = manager.getTickBitmap(key.toId(), wordPos) & mask;
        initialized = masked != 0;
        nextTick = masked != 0
            ? (compressed - int24(uint24(bitPos - BitMath.mostSignificantBit(masked))))
                * key.tickSpacing
            : (compressed - int24(uint24(bitPos))) * key.tickSpacing;
        if (nextTick < TickMath.MIN_TICK) nextTick = TickMath.MIN_TICK;
    }

    function _rightTick(IPoolManager manager, PoolKey memory key, int24 tick)
        private
        view
        returns (int24 nextTick, bool initialized)
    {
        int24 nextCompressed = TickBitmap.compress(tick, key.tickSpacing) + 1;
        (int16 wordPos, uint8 bitPos) = TickBitmap.position(nextCompressed);
        uint256 mask = ~((uint256(1) << bitPos) - 1);
        uint256 masked = manager.getTickBitmap(key.toId(), wordPos) & mask;
        initialized = masked != 0;
        nextTick = masked != 0
            ? (nextCompressed + int24(uint24(BitMath.leastSignificantBit(masked) - bitPos)))
                * key.tickSpacing
            : (nextCompressed + int24(uint24(255 - bitPos))) * key.tickSpacing;
        if (nextTick > TickMath.MAX_TICK) nextTick = TickMath.MAX_TICK;
    }
}
