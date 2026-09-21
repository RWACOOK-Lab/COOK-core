// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FixedPoint96 } from "v4-core/src/libraries/FixedPoint96.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";

/// @notice V1 buyback budget and exact Q64.96 inward price limits.
library CookBuybackMath {
    uint256 internal constant SQRT_1_01_X96 = 79_623_317_895_830_914_510_639_640_423;
    uint256 internal constant SQRT_1_0025_X96 = 79_327_135_897_655_774_786_014_198_609;

    error PriceLimitExceeded();

    function spendBounds(uint256 budget) internal pure returns (uint256 minimum, uint256 target) {
        target = budget / 10;
        minimum = target == 0 ? 0 : 1;
    }

    function exactSqrtPriceLimit(
        uint160 twapSqrtPriceX96,
        uint160 startSqrtPriceX96,
        bool memeIsToken0
    ) internal pure returns (uint160 limit) {
        if (memeIsToken0) {
            uint256 twapCap = FullMath.mulDiv(twapSqrtPriceX96, SQRT_1_01_X96, FixedPoint96.Q96);
            uint256 impactCap =
                FullMath.mulDiv(startSqrtPriceX96, SQRT_1_0025_X96, FixedPoint96.Q96);
            uint256 selected = twapCap < impactCap ? twapCap : impactCap;
            if (selected <= startSqrtPriceX96) revert PriceLimitExceeded();
            if (selected >= TickMath.MAX_SQRT_PRICE) selected = TickMath.MAX_SQRT_PRICE - 1;
            limit = uint160(selected);
        } else {
            uint256 twapFloor =
                FullMath.mulDivRoundingUp(twapSqrtPriceX96, FixedPoint96.Q96, SQRT_1_01_X96);
            uint256 impactFloor =
                FullMath.mulDivRoundingUp(startSqrtPriceX96, FixedPoint96.Q96, SQRT_1_0025_X96);
            uint256 selected = twapFloor > impactFloor ? twapFloor : impactFloor;
            if (selected >= startSqrtPriceX96) revert PriceLimitExceeded();
            if (selected <= TickMath.MIN_SQRT_PRICE) selected = TickMath.MIN_SQRT_PRICE + 1;
            limit = uint160(selected);
        }
    }

    /// @notice Minimum raw MEME output whose average paired/MEME price does not
    /// exceed the marginal price represented by `sqrtPriceLimitX96`.
    function minimumMemeOutput(uint256 pairedAmount, uint160 sqrtPriceLimitX96, bool memeIsToken0)
        internal
        pure
        returns (uint256 amount)
    {
        uint256 sqrtPrice = sqrtPriceLimitX96;
        if (sqrtPrice <= type(uint128).max) {
            uint256 ratioX192 = sqrtPrice * sqrtPrice;
            amount = memeIsToken0
                ? FullMath.mulDivRoundingUp(pairedAmount, uint256(1) << 192, ratioX192)
                : FullMath.mulDivRoundingUp(pairedAmount, ratioX192, uint256(1) << 192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtPrice, sqrtPrice, uint256(1) << 64);
            amount = memeIsToken0
                ? FullMath.mulDivRoundingUp(pairedAmount, uint256(1) << 128, ratioX128)
                : FullMath.mulDivRoundingUp(pairedAmount, ratioX128, uint256(1) << 128);
        }
    }
}
