// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import { BeforeSwapDelta, BeforeSwapDeltaLibrary } from "v4-core/src/types/BeforeSwapDelta.sol";
import { PoolId, PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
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
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) public view returns (BeforeSwapDelta delta, uint24 hookFee) {
        (address token, CookTypes.SwapMode mode,) = _validateSwap(
            tokenForPool, execution, poolManager, swapExecutor, sender, key, params, hookData
        );
        if (mode == CookTypes.SwapMode.Preview) return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);

        CookTypes.MarketState storage market = markets[token];
        bool buyMeme = params.zeroForOne != market.memeIsToken0;
        if (mode == CookTypes.SwapMode.Buyback) {
            if (!buyMeme) revert UnauthorizedCallback();
            return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }
        return (BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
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
        if (buyMeme ? signedPoolAmount > 0 : signedPoolAmount < 0) revert PreviewMismatch();
        uint256 poolAmount =
            buyMeme ? uint256(-int256(signedPoolAmount)) : uint256(int256(signedPoolAmount));
        if (mode == CookTypes.SwapMode.Buyback
                ? (!buyMeme || poolAmount == 0 || poolAmount > expectedPoolAmount)
                : poolAmount != expectedPoolAmount) revert PreviewMismatch();

        CookObservation.writePool(observations[token], poolManager, key.toId(), timestamp);
    }

    function materializeTradeFee(
        mapping(address token => CookTypes.MarketState) storage markets,
        mapping(
            address token => CookTypes.AccountingState
        ) storage accounting,
        mapping(address pairedAsset => CookTypes.AssetLiability liability) storage liabilities,
        CookTypes.ExecutionContext storage execution,
        address swapExecutor,
        address token,
        uint128 fee,
        uint128 lpPaid,
        uint40 timestamp
    ) public {
        if (
            msg.sender != swapExecutor || execution.state != CookTypes.ExecutionState.UserSwap
                || execution.activeToken != token || fee == 0
        ) revert UnauthorizedCallback();
        CookTypes.MarketState storage market = markets[token];
        CookPayouts.allocateTradeFee(
            accounting[token],
            liabilities[market.pairedAsset],
            token,
            market.pairedAsset,
            fee,
            market.holderWeight,
            market.buybackWeight,
            market.devWeight,
            lpPaid,
            timestamp
        );
        if (lpPaid != 0) emit LpRewardsDonated(token, lpPaid);
    }

    function beforeLiquidity(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        address poolManager,
        PoolKey calldata key
    ) public view {
        _registeredPool(tokenForPool, poolManager, key);
    }

    function afterLiquidity(
        mapping(bytes32 poolId => address token) storage tokenForPool,
        mapping(address token => CookTypes.ObservationState) storage observations,
        address poolManager,
        PoolKey calldata key,
        uint40 timestamp
    ) public {
        address token = _registeredPool(tokenForPool, poolManager, key);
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
            if (execution.state != CookTypes.ExecutionState.UserSwap) {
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
}
