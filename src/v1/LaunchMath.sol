// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { Pool } from "@uniswap/v4-core/src/libraries/Pool.sol";
import { SqrtPriceMath } from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { LiquidityAmounts } from "v4-periphery/src/libraries/LiquidityAmounts.sol";

library LaunchMath {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant Q96 = 1 << 96;

    struct Template {
        int24 tickSpacing;
        int24 widthTicks;
        int24 minStartTick;
        int24 maxStartTick;
        uint16 maxPriceDeviationBps;
        uint128 minInventory;
        uint128 minLiquidity;
        uint128 maxDust;
    }

    struct PoolInput {
        address stock;
        uint16 weightBps;
        uint160 targetSqrtStockPerMemeX96;
    }

    struct PoolPreview {
        PoolKey key;
        PoolId poolId;
        int24 tickLower;
        int24 tickUpper;
        uint160 sqrtPriceX96;
        uint160 targetSqrtStockPerMemeX96;
        uint160 alignedSqrtStockPerMemeX96;
        uint128 liquidity;
        uint128 inventory;
        uint128 expectedDeposited;
        uint128 dust;
        uint128 dustLimit;
    }

    error InvalidTemplate();
    error InvalidTargetPrice(address stock);
    error InvalidLiquidity(address stock);
    error ExcessDust(address stock, uint256 actual, uint256 limit);

    function validate(Template memory t) internal pure {
        int24 spacing = t.tickSpacing;
        if (
            spacing < TickMath.MIN_TICK_SPACING || spacing > TickMath.MAX_TICK_SPACING
                || t.widthTicks <= 0 || t.widthTicks % spacing != 0
                || t.minStartTick > t.maxStartTick || t.minStartTick % spacing != 0
                || t.maxStartTick % spacing != 0 || t.minStartTick <= TickMath.MIN_TICK
                || int256(t.maxStartTick) + t.widthTicks >= TickMath.MAX_TICK
                || t.maxPriceDeviationBps == 0 || t.maxPriceDeviationBps >= BPS
                || t.minInventory == 0 || t.minInventory > 21_000_000 ether || t.minLiquidity == 0
                || t.minLiquidity > Pool.tickSpacingToMaxLiquidityPerTick(spacing)
                || t.maxDust >= t.minInventory
        ) revert InvalidTemplate();
    }

    function preview(
        Template memory t,
        address meme,
        uint24 fee,
        PoolInput memory input,
        uint128 inventory
    ) internal pure returns (PoolPreview memory p) {
        uint160 target = input.targetSqrtStockPerMemeX96;
        p.targetSqrtStockPerMemeX96 = target;
        if (target < TickMath.MIN_SQRT_PRICE || target >= TickMath.MAX_SQRT_PRICE) {
            revert InvalidTargetPrice(input.stock);
        }
        int24 rawTick = TickMath.getTickAtSqrtPrice(target);
        int24 step = rawTick / t.tickSpacing;
        if (rawTick < 0 && rawTick % t.tickSpacing != 0) --step;
        int24 start = step * t.tickSpacing;
        if (start < t.minStartTick || start > t.maxStartTick) {
            revert InvalidTargetPrice(input.stock);
        }

        bool memeIs0 = meme < input.stock;
        int24 end = start + t.widthTicks;
        (p.tickLower, p.tickUpper) = memeIs0 ? (start, end) : (-end, -start);
        uint160 lower = TickMath.getSqrtPriceAtTick(p.tickLower);
        uint160 upper = TickMath.getSqrtPriceAtTick(p.tickUpper);
        p.sqrtPriceX96 = memeIs0 ? lower : upper;
        // safecast: the reciprocal of any interior TickMath sqrt price fits uint160.
        // forge-lint: disable-next-line(unsafe-typecast)
        p.alignedSqrtStockPerMemeX96 = memeIs0 ? lower : uint160((Q96 * Q96) / upper);
        uint256 ratioX96 = FullMath.mulDiv(p.alignedSqrtStockPerMemeX96, Q96, target);
        if (FullMath.mulDiv(ratioX96, ratioX96 * BPS, Q96 * Q96) < BPS - t.maxPriceDeviationBps) {
            revert InvalidTargetPrice(input.stock);
        }

        if (inventory < t.minInventory) revert InvalidLiquidity(input.stock);
        p.liquidity = memeIs0
            ? LiquidityAmounts.getLiquidityForAmount0(lower, upper, inventory)
            : LiquidityAmounts.getLiquidityForAmount1(lower, upper, inventory);
        if (
            p.liquidity < t.minLiquidity
                || p.liquidity > Pool.tickSpacingToMaxLiquidityPerTick(t.tickSpacing)
        ) {
            revert InvalidLiquidity(input.stock);
        }
        uint256 deposited = memeIs0
            ? SqrtPriceMath.getAmount0Delta(lower, upper, p.liquidity, true)
            : SqrtPriceMath.getAmount1Delta(lower, upper, p.liquidity, true);
        if (deposited == 0 || deposited > inventory) revert InvalidLiquidity(input.stock);
        p.inventory = inventory;
        // safecast: deposited <= inventory.
        // forge-lint: disable-next-line(unsafe-typecast)
        p.expectedDeposited = uint128(deposited);
        p.dust = inventory - p.expectedDeposited;
        p.dustLimit = t.maxDust;
        if (p.dust > p.dustLimit) revert ExcessDust(input.stock, p.dust, p.dustLimit);

        p.key = PoolKey({
            currency0: Currency.wrap(memeIs0 ? meme : input.stock),
            currency1: Currency.wrap(memeIs0 ? input.stock : meme),
            fee: fee,
            tickSpacing: t.tickSpacing,
            hooks: IHooks(address(0))
        });
        p.poolId = p.key.toId();
    }
}
