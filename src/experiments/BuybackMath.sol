// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FixedPoint96 } from "v4-core/src/libraries/FixedPoint96.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";

/// @notice P0 integer model for buyback budget and conservative tick caps.
library BuybackMath {
    uint256 internal constant BPS = 10_000;
    int24 internal constant ONE_PERCENT_TICK_OFFSET = 99;
    int24 internal constant QUARTER_PERCENT_TICK_OFFSET = 24;
    uint256 internal constant SQRT_1_01_X96 = 79_623_317_895_830_914_510_639_640_423;
    uint256 internal constant SQRT_1_0025_X96 = 79_327_135_897_655_774_786_014_198_609;

    error StartPriceOutsideTwapCap();

    function spendBounds(uint256 budget) internal pure returns (uint256 minimum, uint256 target) {
        target = budget / 10;
        minimum = target == 0 ? 0 : 1;
    }

    /// @param memeIsToken0 Native tick increases when the normalized paired/MEME price increases.
    /// When MEME is token1, the normalized price is the reciprocal and native tick decreases.
    function conservativeCapTick(int24 twapTick, int24 startTick, bool memeIsToken0)
        internal
        pure
        returns (int24)
    {
        if (memeIsToken0) {
            int24 twapCap = twapTick + ONE_PERCENT_TICK_OFFSET;
            int24 impactCap = startTick + QUARTER_PERCENT_TICK_OFFSET;
            return twapCap < impactCap ? twapCap : impactCap;
        }
        int24 twapFloor = twapTick - ONE_PERCENT_TICK_OFFSET;
        int24 impactFloor = startTick - QUARTER_PERCENT_TICK_OFFSET;
        return twapFloor > impactFloor ? twapFloor : impactFloor;
    }

    /// @notice Exact Q64.96 swap limit. It is rounded inward so integer math
    /// never permits a price beyond either normalized-price cap.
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
            if (selected <= startSqrtPriceX96) revert StartPriceOutsideTwapCap();
            if (selected >= TickMath.MAX_SQRT_PRICE) selected = TickMath.MAX_SQRT_PRICE - 1;
            limit = uint160(selected);
        } else {
            uint256 twapFloor =
                FullMath.mulDivRoundingUp(twapSqrtPriceX96, FixedPoint96.Q96, SQRT_1_01_X96);
            uint256 impactFloor =
                FullMath.mulDivRoundingUp(startSqrtPriceX96, FixedPoint96.Q96, SQRT_1_0025_X96);
            uint256 selected = twapFloor > impactFloor ? twapFloor : impactFloor;
            if (selected >= startSqrtPriceX96) revert StartPriceOutsideTwapCap();
            if (selected <= TickMath.MIN_SQRT_PRICE) selected = TickMath.MIN_SQRT_PRICE + 1;
            limit = uint160(selected);
        }
    }
}
