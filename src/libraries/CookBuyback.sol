// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookCore } from "../interfaces/ICookCore.sol";
import { ICookSwapExecutor } from "../interfaces/ICookSwapExecutor.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
import { CookBuybackMath } from "./CookBuybackMath.sol";
import { CookObservation } from "./CookObservation.sol";
import { CookSafeTransfer } from "./CookSafeTransfer.sol";
import { CookTypes } from "../types/CookTypes.sol";

interface IERC20Buyback {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Budget reservation, TWAP constraints and final burn for public buybacks.
library CookBuyback {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint40 internal constant COOLDOWN = 300;
    uint8 internal constant MAX_BUYBACKS_WITHOUT_INCOME_REFRESH = 2;

    event BuybackExecuted(
        address indexed token,
        address indexed caller,
        uint256 spent,
        uint256 burned,
        uint256 remainingBudget
    );

    function execute(
        CookTypes.AccountingState storage accounting,
        CookTypes.AssetLiability storage liability,
        CookTypes.MarketState storage market,
        CookTypes.ObservationState storage observation,
        CookTypes.ExecutionContext storage execution,
        address poolManager,
        address swapExecutor,
        address token,
        PoolKey memory key,
        uint40 timestamp
    ) public returns (uint256 spent, uint256 burned) {
        if (!market.launchInitialized) revert ICookCore.LaunchPositionMismatch();
        uint40 lastSuccess = market.lastSuccessfulBuyback;
        if (lastSuccess != 0 && timestamp - lastSuccess < COOLDOWN) {
            revert ICookCore.BuybackCooldownActive();
        }

        uint128 snapshot = accounting.ledger.buyback;
        (uint256 minimum, uint256 target256) = CookBuybackMath.spendBounds(snapshot);
        if (target256 == 0 || target256 < minimum) {
            revert ICookCore.BuybackMinimumSpendNotMet(minimum == 0 ? 1 : minimum, target256);
        }
        uint128 target = uint128(target256);

        uint256 cumulativeIncome = accounting.cumulativeTradeFees;
        if (market.consecutiveBuybacks >= MAX_BUYBACKS_WITHOUT_INCOME_REFRESH) {
            uint256 newIncome = cumulativeIncome - market.buybackIncomeCheckpoint;
            uint256 required = market.buybackIncomeRefreshMinimum;
            if (newIncome < required) {
                revert ICookCore.BuybackIncomeRefreshRequired(required, newIncome);
            }
        }

        (, uint160 twapSqrtPriceX96) = CookObservation.consult(observation, timestamp);
        (uint160 startSqrtPriceX96,,,) = IPoolManager(poolManager).getSlot0(key.toId());
        uint160 limit = CookBuybackMath.exactSqrtPriceLimit(
            twapSqrtPriceX96, startSqrtPriceX96, market.memeIsToken0
        );

        if (execution.state != CookTypes.ExecutionState.Idle || execution.activeToken != address(0))
        {
            revert ICookCore.ReentrantCall();
        }
        execution.state = CookTypes.ExecutionState.Buyback;
        execution.activeToken = token;

        if (
            liability.value < target
                || IERC20Buyback(market.pairedAsset).balanceOf(address(this)) < liability.value
        ) {
            revert ICookCore.InsufficientAssetBacking();
        }
        accounting.ledger.buyback = snapshot - target;
        liability.value -= target;
        _safeTransfer(market.pairedAsset, swapExecutor, target);

        uint128 actualSpent;
        uint128 received;
        (actualSpent, received) = ICookSwapExecutor(swapExecutor)
            .executeBuyback(key, token, market.memeIsToken0, target, limit);
        if (actualSpent > target) revert ICookCore.PriceLimitExceeded();

        uint128 unused = target - actualSpent;
        accounting.ledger.buyback += unused;
        liability.value += unused;
        if (IERC20Buyback(market.pairedAsset).balanceOf(address(this)) < liability.value) {
            revert ICookCore.InsufficientAssetBacking();
        }
        if (actualSpent < minimum) {
            revert ICookCore.BuybackMinimumSpendNotMet(minimum, actualSpent);
        }
        uint256 minimumOutput =
            CookBuybackMath.minimumMemeOutput(actualSpent, limit, market.memeIsToken0);
        if (received < minimumOutput) revert ICookCore.PriceLimitExceeded();

        ICookToken(token).burnFromCore(received);
        market.lastSuccessfulBuyback = timestamp;
        market.consecutiveBuybacks = market.consecutiveBuybacks
            >= MAX_BUYBACKS_WITHOUT_INCOME_REFRESH
            ? 1
            : market.consecutiveBuybacks + 1;
        market.buybackIncomeCheckpoint = uint128(cumulativeIncome);
        if (market.consecutiveBuybacks == 1 || actualSpent > market.buybackIncomeRefreshMinimum) {
            market.buybackIncomeRefreshMinimum = actualSpent;
        }
        execution.state = CookTypes.ExecutionState.Idle;
        execution.activeToken = address(0);

        spent = actualSpent;
        burned = received;
        emit BuybackExecuted(token, msg.sender, spent, burned, accounting.ledger.buyback);
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) {
            revert ICookCore.AssetTransferFailed();
        }
    }
}
