// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ICookToken } from "../interfaces/ICookToken.sol";
import { ICookTokenAccounting } from "../interfaces/ICookTokenAccounting.sol";
import { CookRewardMath } from "./CookRewardMath.sol";
import { CookSafeTransfer } from "./CookSafeTransfer.sol";
import { CookTypes } from "../types/CookTypes.sol";

interface IERC20PayoutBalance {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Holder and fixed-beneficiary paired-asset payouts for CookCore.
library CookPayouts {
    error NothingToClaim();
    error InsufficientPurposeBalance();
    error InsufficientAssetBacking();
    error AssetTransferFailed();

    event HolderDividendsClaimed(address indexed token, address indexed holder, uint256 amount);
    event PairedIncomeClaimed(
        address indexed token, address indexed beneficiary, uint8 purpose, uint256 amount
    );
    event TradeFeeAllocated(address indexed token, uint256 fee, uint256 cumulativeTradeFees);
    event LaunchRevenueRecycled(
        address indexed token,
        uint256 revenue,
        uint256 holderAmount,
        uint256 buybackAmount,
        uint256 devAmount
    );

    function allocateTradeFee(
        CookTypes.AccountingState storage state,
        CookTypes.AssetLiability storage liability,
        address token,
        address pairedAsset,
        uint128 fee,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight,
        uint40 timestamp
    ) public {
        _requireIncomeCapacity(state, fee);
        uint256 eligibleSupply = ICookToken(token).eligibleSupply();
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, eligibleSupply, timestamp
        );
        uint256 nextLiability = liability.value + fee;
        if (IERC20PayoutBalance(pairedAsset).balanceOf(address(this)) < nextLiability) {
            revert InsufficientAssetBacking();
        }
        state.cumulativeTradeFees = CookRewardMath.allocateTradeFee(
            state.ledger,
            state.holderStream,
            state.lpStream,
            state.cumulativeTradeFees,
            fee,
            holderWeight,
            buybackWeight,
            devWeight,
            token,
            eligibleSupply,
            state.holderCollapseTimestamp != timestamp
        );
        liability.value = nextLiability;
        emit TradeFeeAllocated(token, fee, state.cumulativeTradeFees);
    }

    function allocateLaunchRevenue(
        CookTypes.AccountingState storage state,
        CookTypes.AssetLiability storage liability,
        address token,
        address pairedAsset,
        uint128 revenue,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight,
        uint40 timestamp
    ) public {
        _requireIncomeCapacity(state, revenue);
        uint256 eligibleSupply = ICookToken(token).eligibleSupply();
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, eligibleSupply, timestamp
        );
        uint256 nextLiability = liability.value + revenue;
        if (IERC20PayoutBalance(pairedAsset).balanceOf(address(this)) < nextLiability) {
            revert InsufficientAssetBacking();
        }
        CookTypes.PurposeAmounts memory allocated;
        (state.cumulativeLaunchRevenue, allocated) = CookRewardMath.allocateLaunchRevenue(
            state.ledger,
            state.holderStream,
            state.launchSplitReserve,
            state.cumulativeLaunchRevenue,
            revenue,
            holderWeight,
            buybackWeight,
            devWeight,
            token,
            eligibleSupply,
            state.holderCollapseTimestamp != timestamp
        );
        state.launchSplitReserve = uint128(allocated.reserve);
        liability.value = nextLiability;
        emit LaunchRevenueRecycled(
            token, revenue, allocated.holder, allocated.buyback, allocated.dev
        );
    }

    function claimHolder(
        CookTypes.AccountingState storage state,
        CookTypes.AssetLiability storage liability,
        address token,
        address pairedAsset,
        address holder,
        uint40 timestamp
    ) public returns (uint256 amount) {
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, ICookToken(token).eligibleSupply(), timestamp
        );
        uint128 consumed = ICookTokenAccounting(token).consumeDividends(holder);
        if (consumed == 0) revert NothingToClaim();
        if (state.ledger.holder < consumed) revert InsufficientPurposeBalance();
        state.ledger.holder -= consumed;
        liability.value -= consumed;
        _safeTransfer(pairedAsset, holder, consumed);
        amount = consumed;
        emit HolderDividendsClaimed(token, holder, amount);
    }

    function claimFixedIncome(
        CookTypes.AccountingState storage state,
        CookTypes.AssetLiability storage liability,
        address token,
        address pairedAsset,
        address beneficiary,
        CookTypes.Purpose purpose,
        uint40 timestamp
    ) public returns (uint256 amount) {
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, ICookToken(token).eligibleSupply(), timestamp
        );
        if (purpose == CookTypes.Purpose.Dev) {
            amount = state.ledger.dev;
            state.ledger.dev = 0;
        } else {
            amount = state.ledger.platform;
            state.ledger.platform = 0;
        }
        if (amount == 0) revert NothingToClaim();
        liability.value -= amount;
        _safeTransfer(pairedAsset, beneficiary, amount);
        emit PairedIncomeClaimed(token, beneficiary, uint8(purpose), amount);
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) revert AssetTransferFailed();
    }

    function _requireIncomeCapacity(CookTypes.AccountingState storage state, uint128 income)
        private
        view
    {
        if (state.cumulativeTradeFees + state.cumulativeLaunchRevenue + income > type(uint128).max) revert CookRewardMath.RewardRangeExceeded();
    }
}
