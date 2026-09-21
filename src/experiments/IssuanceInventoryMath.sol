// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FixedPoint96 } from "v4-core/src/libraries/FixedPoint96.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { SqrtPriceMath } from "v4-core/src/libraries/SqrtPriceMath.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";

/// @notice P0 inventory experiment using the pinned official V4 math libraries.
library IssuanceInventoryMath {
    error LiquidityOverflow();
    error InvalidAlignedTick();

    function token0Inventory(uint256 minted, int24 alignedInitialTick, int24 spacing)
        internal
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        if (alignedInitialTick % spacing != 0) revert InvalidAlignedTick();
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(alignedInitialTick);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(TickMath.maxUsableTick(spacing));
        uint256 intermediate = FullMath.mulDiv(sqrtA, sqrtB, FixedPoint96.Q96);
        liquidity = _toUint128(FullMath.mulDiv(minted, intermediate, sqrtB - sqrtA));
        used = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, liquidity, true);
        tail = minted - used;
    }

    function token1Inventory(uint256 minted, int24 alignedInitialTick, int24 spacing)
        internal
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        if (alignedInitialTick % spacing != 0) revert InvalidAlignedTick();
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(TickMath.minUsableTick(spacing));
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(alignedInitialTick);
        liquidity = _toUint128(FullMath.mulDiv(minted, FixedPoint96.Q96, sqrtB - sqrtA));
        used = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, liquidity, true);
        tail = minted - used;
    }

    function _toUint128(uint256 value) private pure returns (uint128 result) {
        result = uint128(value);
        if (result != value) revert LiquidityOverflow();
    }
}

