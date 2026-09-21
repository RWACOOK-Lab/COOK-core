// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FixedPoint96 } from "v4-core/src/libraries/FixedPoint96.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { SqrtPriceMath } from "v4-core/src/libraries/SqrtPriceMath.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { CookConstants } from "./CookConstants.sol";
import { CookMath } from "./CookMath.sol";
import { CookTypes } from "../types/CookTypes.sol";

/// @notice D03 launch pricing, tick alignment and single-sided inventory math.
library CookIssuanceMath {
    uint256 internal constant Q128 = 1 << 128;

    error InvalidSupplyTier();
    error InvalidPairedDecimals();
    error InvalidInitialFdv();
    error InvalidPriceBounds();
    error InitialPriceOutsideUserBounds();
    error InitialPriceDeviationTooHigh();
    error InitializationTailTooLarge();
    error InvalidAlignedTick();

    function preview(CookTypes.LaunchParameters memory params)
        internal
        pure
        returns (CookTypes.LaunchQuote memory quote)
    {
        validateSupply(params.initialSupply);
        validatePairedDecimals(params.pairedDecimals);
        validateInitialFdv(params.initialFdv, params.pairedDecimals);
        if (
            params.minimumInitialSqrtPriceX96 >= params.maximumInitialSqrtPriceX96
                || params.minimumInitialSqrtPriceX96 <= TickMath.MIN_SQRT_PRICE
                || params.maximumInitialSqrtPriceX96 >= TickMath.MAX_SQRT_PRICE
        ) revert InvalidPriceBounds();

        uint160 requestedSqrtPriceX96 =
            _requestedSqrtPriceX96(params.initialSupply, params.initialFdv, params.memeIsToken0);
        quote.initialTick = nearestUsableTick(requestedSqrtPriceX96);
        quote.initialSqrtPriceX96 = TickMath.getSqrtPriceAtTick(quote.initialTick);
        if (
            quote.initialSqrtPriceX96 < params.minimumInitialSqrtPriceX96
                || quote.initialSqrtPriceX96 > params.maximumInitialSqrtPriceX96
        ) revert InitialPriceOutsideUserBounds();

        quote.actualInitialFdv =
            actualFdv(params.initialSupply, quote.initialSqrtPriceX96, params.memeIsToken0);
        uint256 deviation = quote.actualInitialFdv > params.initialFdv
            ? quote.actualInitialFdv - params.initialFdv
            : params.initialFdv - quote.actualInitialFdv;
        if (
            deviation * CookConstants.BPS
                > params.initialFdv * CookConstants.MAX_INITIAL_PRICE_DEVIATION_BPS
        ) revert InitialPriceDeviationTooHigh();

        if (params.memeIsToken0) {
            quote.tickLower = quote.initialTick;
            quote.tickUpper = TickMath.maxUsableTick(CookConstants.TICK_SPACING);
            (quote.liquidity, quote.pooledMeme, quote.burnedTail) =
                token0Inventory(params.initialSupply, quote.initialTick);
        } else {
            quote.tickLower = TickMath.minUsableTick(CookConstants.TICK_SPACING);
            quote.tickUpper = quote.initialTick;
            (quote.liquidity, quote.pooledMeme, quote.burnedTail) =
                token1Inventory(params.initialSupply, quote.initialTick);
        }

        if (
            quote.burnedTail > CookConstants.MAX_INITIAL_TAIL
                || quote.burnedTail > params.maximumTail
        ) revert InitializationTailTooLarge();
    }

    function validateSupply(uint256 supply) internal pure {
        if (
            supply != CookConstants.SUPPLY_21_MILLION && supply != CookConstants.SUPPLY_1_BILLION
                && supply != CookConstants.SUPPLY_10_BILLION
        ) revert InvalidSupplyTier();
    }

    function validatePairedDecimals(uint8 decimals) internal pure {
        if (decimals != 6 && decimals != 8 && decimals != 18) {
            revert InvalidPairedDecimals();
        }
    }

    function validateInitialFdv(uint256 initialFdv, uint8 pairedDecimals) internal pure {
        uint256 unit = 10 ** pairedDecimals;
        if (
            initialFdv < CookConstants.MIN_INITIAL_FDV_WHOLE * unit
                || initialFdv > CookConstants.MAX_INITIAL_FDV_WHOLE * unit
        ) revert InvalidInitialFdv();
    }

    function nearestUsableTick(uint160 requestedSqrtPriceX96)
        internal
        pure
        returns (int24 alignedTick)
    {
        if (
            requestedSqrtPriceX96 <= TickMath.MIN_SQRT_PRICE
                || requestedSqrtPriceX96 >= TickMath.MAX_SQRT_PRICE
        ) revert InvalidInitialFdv();
        int24 rawTick = TickMath.getTickAtSqrtPrice(requestedSqrtPriceX96);
        int24 spacing = CookConstants.TICK_SPACING;
        int24 compressed = rawTick / spacing;
        if (rawTick < 0 && rawTick % spacing != 0) compressed--;
        int24 lower = compressed * spacing;
        int24 upper = lower + spacing;
        int24 minimum = TickMath.minUsableTick(spacing);
        int24 maximum = TickMath.maxUsableTick(spacing);
        if (lower < minimum) return minimum;
        if (upper > maximum) return maximum;

        uint160 midpointSqrtPriceX96 = TickMath.getSqrtPriceAtTick(lower + spacing / 2);
        alignedTick = requestedSqrtPriceX96 < midpointSqrtPriceX96 ? lower : upper;
    }

    function actualFdv(uint256 supply, uint160 sqrtPriceX96, bool memeIsToken0)
        internal
        pure
        returns (uint256)
    {
        uint256 priceX96 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, FixedPoint96.Q96);
        if (memeIsToken0) return FullMath.mulDiv(supply, priceX96, FixedPoint96.Q96);
        return FullMath.mulDiv(supply, FixedPoint96.Q96, priceX96);
    }

    function token0Inventory(uint256 minted, int24 alignedInitialTick)
        internal
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        _validateAlignedTick(alignedInitialTick);
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(alignedInitialTick);
        uint160 sqrtB =
            TickMath.getSqrtPriceAtTick(TickMath.maxUsableTick(CookConstants.TICK_SPACING));
        uint256 intermediate = FullMath.mulDiv(sqrtA, sqrtB, FixedPoint96.Q96);
        liquidity = CookMath.toUint128(FullMath.mulDiv(minted, intermediate, sqrtB - sqrtA));
        used = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, liquidity, true);
        tail = minted - used;
    }

    function token1Inventory(uint256 minted, int24 alignedInitialTick)
        internal
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        _validateAlignedTick(alignedInitialTick);
        uint160 sqrtA =
            TickMath.getSqrtPriceAtTick(TickMath.minUsableTick(CookConstants.TICK_SPACING));
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(alignedInitialTick);
        liquidity = CookMath.toUint128(FullMath.mulDiv(minted, FixedPoint96.Q96, sqrtB - sqrtA));
        used = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, liquidity, true);
        tail = minted - used;
    }

    function _requestedSqrtPriceX96(uint256 supply, uint256 initialFdv, bool memeIsToken0)
        private
        pure
        returns (uint160 result)
    {
        uint256 amount1 = memeIsToken0 ? initialFdv : supply;
        uint256 amount0 = memeIsToken0 ? supply : initialFdv;
        uint256 ratioX128 = FullMath.mulDiv(amount1, Q128, amount0);
        uint256 sqrtRatioX64 = CookMath.sqrt(ratioX128);
        uint256 sqrtPriceX96 = sqrtRatioX64 << 32;
        if (sqrtPriceX96 > type(uint160).max) revert InvalidInitialFdv();
        result = uint160(sqrtPriceX96);
    }

    function _validateAlignedTick(int24 tick) private pure {
        if (tick % CookConstants.TICK_SPACING != 0) revert InvalidAlignedTick();
    }
}
