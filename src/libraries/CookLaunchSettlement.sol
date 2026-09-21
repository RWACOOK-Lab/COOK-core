// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { FixedPoint128 } from "v4-core/src/libraries/FixedPoint128.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
import { CookLpRewards } from "./CookLpRewards.sol";
import { CookObservation } from "./CookObservation.sol";
import { CookPayouts } from "./CookPayouts.sol";
import { CookRewardMath } from "./CookRewardMath.sol";
import { CookSafeTransfer } from "./CookSafeTransfer.sol";
import { CookTypes } from "../types/CookTypes.sol";

interface IERC20LaunchBalance {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Fixed-position fee collection and recycling for the permanently locked launch LP.
library CookLaunchSettlement {
    using BalanceDeltaLibrary for BalanceDelta;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    error LaunchPositionMismatch();
    error InsufficientAssetBacking();
    error UnauthorizedCallback();
    error AssetTransferFailed();

    event LpRewardsDonated(address indexed token, uint256 amount);
    event LaunchMemeRevenueBurned(address indexed token, uint256 amount);

    struct Params {
        address poolManager;
        address token;
        address pairedAsset;
        PoolKey key;
        bytes32 salt;
        int24 tickLower;
        int24 tickUpper;
        uint128 launchLiquidity;
        uint8 holderWeight;
        uint8 buybackWeight;
        uint8 devWeight;
        bool memeIsToken0;
        uint40 timestamp;
    }

    function initialize(
        CookTypes.MarketState storage market,
        CookTypes.ObservationState storage observation,
        address poolManager,
        PoolKey memory key,
        address activeToken,
        bytes calldata data
    ) public returns (bytes memory result) {
        (address token, uint128 liquidity, uint256 pooledMeme) =
            abi.decode(data, (address, uint128, uint256));
        if (token != activeToken) revert UnauthorizedCallback();
        (BalanceDelta delta,) = IPoolManager(poolManager)
            .modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: market.launchTickLower,
                    tickUpper: market.launchTickUpper,
                    liquidityDelta: int256(uint256(liquidity)),
                    salt: market.launchPositionSalt
                }),
                bytes("")
            );

        int128 expectedMemeDelta = -int128(int256(pooledMeme));
        if (market.memeIsToken0
                ? delta.amount0() != expectedMemeDelta || delta.amount1() != 0
                : delta.amount0() != 0 || delta.amount1() != expectedMemeDelta) revert LaunchPositionMismatch();

        IPoolManager(poolManager).sync(Currency.wrap(token));
        _safeTransfer(token, poolManager, pooledMeme);
        if (IPoolManager(poolManager).settle() != pooledMeme) revert LaunchPositionMismatch();
        CookObservation.initializePool(
            observation, poolManager, key.toId(), uint40(block.timestamp)
        );
        result = abi.encode(delta);
    }

    function settle(
        CookTypes.AccountingState storage accounting,
        CookTypes.AssetLiability storage liability,
        CookTypes.MarketState storage market,
        CookTypes.ObservationState storage observation,
        address poolManager,
        address token,
        PoolKey memory key,
        uint40 timestamp
    ) public returns (uint256 pairedRevenue, uint256 memeBurned) {
        Params memory params = Params({
            poolManager: poolManager,
            token: token,
            pairedAsset: market.pairedAsset,
            key: key,
            salt: market.launchPositionSalt,
            tickLower: market.launchTickLower,
            tickUpper: market.launchTickUpper,
            launchLiquidity: market.launchLiquidity,
            holderWeight: market.holderWeight,
            buybackWeight: market.buybackWeight,
            devWeight: market.devWeight,
            memeIsToken0: market.memeIsToken0,
            timestamp: timestamp
        });
        uint128 donated = CookLpRewards.advanceAndDonate(
            accounting.lpStream,
            accounting.ledger,
            liability,
            params.poolManager,
            params.key,
            params.pairedAsset,
            params.memeIsToken0,
            params.timestamp
        );
        if (donated != 0) emit LpRewardsDonated(params.token, donated);

        CookObservation.writePool(
            observation, params.poolManager, params.key.toId(), params.timestamp
        );

        (uint256 owed0, uint256 owed1) = _previewFees(params);
        if (owed0 == 0 && owed1 == 0) return (0, 0);

        (uint256 amount0, uint256 amount1) = _collectFees(params, owed0, owed1);
        uint256 pairedBefore = IERC20LaunchBalance(params.pairedAsset).balanceOf(address(this));
        uint256 memeBefore = IERC20LaunchBalance(params.token).balanceOf(address(this));
        IPoolManager manager = IPoolManager(params.poolManager);
        if (amount0 != 0) manager.take(params.key.currency0, address(this), amount0);
        if (amount1 != 0) manager.take(params.key.currency1, address(this), amount1);

        uint256 pairedAfter = IERC20LaunchBalance(params.pairedAsset).balanceOf(address(this));
        uint256 memeAfter = IERC20LaunchBalance(params.token).balanceOf(address(this));
        if (pairedAfter < pairedBefore || memeAfter < memeBefore) {
            revert InsufficientAssetBacking();
        }
        pairedRevenue = pairedAfter - pairedBefore;
        memeBurned = memeAfter - memeBefore;
        if (pairedRevenue > type(uint128).max || memeBurned > type(uint128).max) {
            revert CookRewardMath.RewardRangeExceeded();
        }

        if (memeBurned != 0) {
            ICookToken(params.token).burnFromCore(memeBurned);
            emit LaunchMemeRevenueBurned(params.token, memeBurned);
        }
        if (pairedRevenue != 0) {
            CookPayouts.allocateLaunchRevenue(
                accounting,
                liability,
                params.token,
                params.pairedAsset,
                uint128(pairedRevenue),
                params.holderWeight,
                params.buybackWeight,
                params.devWeight,
                params.timestamp
            );
        }
    }

    function _previewFees(Params memory params)
        private
        view
        returns (uint256 owed0, uint256 owed1)
    {
        IPoolManager manager = IPoolManager(params.poolManager);
        (uint128 liquidity, uint256 last0, uint256 last1) = manager.getPositionInfo(
            params.key.toId(), address(this), params.tickLower, params.tickUpper, params.salt
        );
        if (liquidity != params.launchLiquidity || liquidity == 0) {
            revert LaunchPositionMismatch();
        }
        (uint256 current0, uint256 current1) =
            manager.getFeeGrowthInside(params.key.toId(), params.tickLower, params.tickUpper);
        unchecked {
            owed0 = FullMath.mulDiv(current0 - last0, liquidity, FixedPoint128.Q128);
            owed1 = FullMath.mulDiv(current1 - last1, liquidity, FixedPoint128.Q128);
        }
    }

    function _collectFees(Params memory params, uint256 owed0, uint256 owed1)
        private
        returns (uint256 amount0, uint256 amount1)
    {
        (BalanceDelta delta, BalanceDelta feesAccrued) = IPoolManager(params.poolManager)
            .modifyLiquidity(
                params.key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: params.tickLower,
                    tickUpper: params.tickUpper,
                    liquidityDelta: 0,
                    salt: params.salt
                }),
                bytes("")
            );
        int128 signed0 = delta.amount0();
        int128 signed1 = delta.amount1();
        if (delta != feesAccrued || signed0 < 0 || signed1 < 0) {
            revert LaunchPositionMismatch();
        }
        amount0 = uint128(signed0);
        amount1 = uint128(signed1);
        if (amount0 != owed0 || amount1 != owed1) revert LaunchPositionMismatch();
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) revert AssetTransferFailed();
    }
}
