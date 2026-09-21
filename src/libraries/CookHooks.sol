// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import {
    BeforeSwapDelta,
    BeforeSwapDeltaLibrary,
    toBeforeSwapDelta
} from "v4-core/src/types/BeforeSwapDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolId, PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
import { CookFeeMath } from "./CookFeeMath.sol";
import { CookLpRewards } from "./CookLpRewards.sol";
import { CookMath } from "./CookMath.sol";
import { CookObservation } from "./CookObservation.sol";
import { CookPayouts } from "./CookPayouts.sol";
import { CookTypes } from "../types/CookTypes.sol";

/// @notice PoolManager hook mechanics kept outside Core's EIP-170 bytecode budget.
library CookHooks {
    using BalanceDeltaLibrary for BalanceDelta;
    using PoolIdLibrary for PoolKey;

    error UnauthorizedCallback();
    error ExactOutputUnsupported();
    error PreviewMismatch();

    event LpRewardsDonated(address indexed token, uint256 amount);

    function beforeSwap(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        mapping(address token => CookTypes.MarketState) storage markets,
        mapping(address token => CookTypes.AccountingState) storage accounting,
        mapping(address pairedAsset => CookTypes.AssetLiability liability) storage liabilities,
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData,
        uint40 timestamp
    ) public returns (BeforeSwapDelta delta, uint24 hookFee) {
        (address token, CookTypes.SwapMode mode, uint128 expectedPoolAmount) = _validateSwap(
            tokenForPool, execution, poolManager, swapExecutor, sender, key, params, hookData
        );
        if (mode == CookTypes.SwapMode.Preview) return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);

        CookTypes.MarketState storage market = markets[token];
        _advanceLp(
            accounting[token],
            liabilities[market.pairedAsset],
            market,
            poolManager,
            token,
            key,
            timestamp
        );
        bool buyMeme = params.zeroForOne != market.memeIsToken0;
        if (mode == CookTypes.SwapMode.Buyback) {
            if (!buyMeme) revert UnauthorizedCallback();
            return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }
        if (!buyMeme) return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);

        uint256 grossAmountIn = uint256(-params.amountSpecified);
        CookFeeMath.BuyResult memory feeResult =
            CookFeeMath.settleBuy(grossAmountIn, expectedPoolAmount, market.tradeFeeBps);
        _escrowTradeFee(
            execution, poolManager, market.pairedAsset, CookMath.toUint128(feeResult.fee)
        );
        delta = toBeforeSwapDelta(int128(int256(feeResult.fee)), 0);
    }

    function afterSwap(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        mapping(address token => CookTypes.MarketState) storage markets,
        mapping(address token => CookTypes.ObservationState) storage observations,
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData,
        uint40 timestamp
    ) public returns (int128 hookDelta) {
        (address token, CookTypes.SwapMode mode, uint128 expectedPoolAmount) = _validateSwap(
            tokenForPool, execution, poolManager, swapExecutor, sender, key, params, hookData
        );
        if (mode == CookTypes.SwapMode.Preview) return 0;

        CookTypes.MarketState storage market = markets[token];
        bool buyMeme = params.zeroForOne != market.memeIsToken0;
        int128 signedPoolAmount = buyMeme
            ? (params.zeroForOne ? delta.amount0() : delta.amount1())
            : (params.zeroForOne ? delta.amount1() : delta.amount0());
        if (buyMeme ? signedPoolAmount >= 0 : signedPoolAmount <= 0) revert PreviewMismatch();
        uint256 poolAmount =
            buyMeme ? uint256(-int256(signedPoolAmount)) : uint256(int256(signedPoolAmount));
        if (mode == CookTypes.SwapMode.Buyback
                ? (!buyMeme || poolAmount == 0 || poolAmount > expectedPoolAmount)
                : poolAmount != expectedPoolAmount) revert PreviewMismatch();

        if (!buyMeme) {
            (uint256 fee,) = CookFeeMath.settleSell(expectedPoolAmount, market.tradeFeeBps);
            _escrowTradeFee(execution, poolManager, market.pairedAsset, CookMath.toUint128(fee));
            hookDelta = int128(int256(fee));
        }
        CookObservation.writePool(observations[token], poolManager, key.toId(), timestamp);
    }

    function materializeTradeFee(
        mapping(address token => CookTypes.MarketState) storage markets,
        mapping(
            address token => CookTypes.AccountingState
        ) storage accounting,
        mapping(address pairedAsset => CookTypes.AssetLiability liability) storage liabilities,
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address token,
        uint128 fee,
        uint40 timestamp
    ) public {
        if (
            msg.sender != swapExecutor || execution.state != CookTypes.ExecutionState.UserSwap
                || execution.activeToken != token || fee == 0 || execution.pendingTradeFee != fee
        ) revert UnauthorizedCallback();

        execution.pendingTradeFee = 0;
        CookTypes.MarketState storage market = markets[token];
        Currency paired = Currency.wrap(market.pairedAsset);
        IPoolManager(poolManager).burn(address(this), paired.toId(), fee);
        IPoolManager(poolManager).take(paired, address(this), fee);
        CookPayouts.allocateTradeFee(
            accounting[token],
            liabilities[market.pairedAsset],
            token,
            market.pairedAsset,
            fee,
            market.holderWeight,
            market.buybackWeight,
            market.devWeight,
            timestamp
        );
    }

    function beforeLiquidity(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        mapping(address token => CookTypes.MarketState) storage markets,
        mapping(address token => CookTypes.AccountingState) storage accounting,
        mapping(address pairedAsset => CookTypes.AssetLiability liability) storage liabilities,
        address poolManager,
        PoolKey calldata key,
        uint40 timestamp
    ) public {
        address token = _registeredPool(tokenForPool, poolManager, key);
        CookTypes.MarketState storage market = markets[token];
        _advanceLp(
            accounting[token],
            liabilities[market.pairedAsset],
            market,
            poolManager,
            token,
            key,
            timestamp
        );
    }

    function afterLiquidity(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        mapping(address token => CookTypes.AccountingState) storage accounting,
        mapping(address token => CookTypes.ObservationState) storage observations,
        address poolManager,
        PoolKey calldata key,
        uint40 timestamp
    ) public {
        address token = _registeredPool(tokenForPool, poolManager, key);
        CookLpRewards.rescheduleAfterLiquidityChange(accounting[token].lpStream, poolManager, key);
        CookObservation.writePool(observations[token], poolManager, key.toId(), timestamp);
    }

    function _validateSwap(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) private view returns (address token, CookTypes.SwapMode mode, uint128 expectedPoolAmount) {
        if (msg.sender != poolManager || sender != swapExecutor) revert UnauthorizedCallback();
        if (params.amountSpecified >= 0) revert ExactOutputUnsupported();
        CookTypes.SwapHookData memory decoded = abi.decode(hookData, (CookTypes.SwapHookData));
        token = decoded.token;
        mode = decoded.mode;
        expectedPoolAmount = decoded.expectedPoolAmount;
        if (
            token == address(0) || tokenForPool[PoolId.unwrap(key.toId())] != token
                || execution.activeToken != token
        ) revert UnauthorizedCallback();

        if (mode == CookTypes.SwapMode.Preview) {
            if (execution.state != CookTypes.ExecutionState.SwapPreview || expectedPoolAmount != 0)
            {
                revert UnauthorizedCallback();
            }
        } else if (mode == CookTypes.SwapMode.Execute) {
            if (execution.state != CookTypes.ExecutionState.UserSwap || expectedPoolAmount == 0) {
                revert UnauthorizedCallback();
            }
        } else if (mode == CookTypes.SwapMode.Buyback) {
            if (
                execution.state != CookTypes.ExecutionState.Buyback || expectedPoolAmount == 0
                    || uint256(-params.amountSpecified) != expectedPoolAmount
            ) revert UnauthorizedCallback();
        } else {
            revert UnauthorizedCallback();
        }
    }

    function _registeredPool(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        address poolManager,
        PoolKey calldata key
    ) private view returns (address token) {
        token = tokenForPool[PoolId.unwrap(key.toId())];
        if (msg.sender != poolManager || token == address(0)) revert UnauthorizedCallback();
    }

    function _advanceLp(
        CookTypes.AccountingState storage accounting,
        CookTypes.AssetLiability storage liability,
        CookTypes.MarketState storage market,
        address poolManager,
        address token,
        PoolKey calldata key,
        uint40 timestamp
    ) private {
        uint128 amount = CookLpRewards.advanceAndDonate(
            accounting.lpStream,
            accounting.ledger,
            liability,
            poolManager,
            key,
            market.pairedAsset,
            market.memeIsToken0,
            timestamp
        );
        if (amount != 0) emit LpRewardsDonated(token, amount);
    }

    function _escrowTradeFee(
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address pairedAsset,
        uint128 fee
    ) private {
        if (fee == 0 || execution.pendingTradeFee != 0) {
            revert PreviewMismatch();
        }
        execution.pendingTradeFee = fee;
        Currency paired = Currency.wrap(pairedAsset);
        IPoolManager(poolManager).mint(address(this), paired.toId(), fee);
    }
}
