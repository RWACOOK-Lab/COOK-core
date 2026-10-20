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
    event CreatorIncomeClaimed(
        address indexed token, address indexed creator, uint256 pairedAmount, uint256 memeAmount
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
        uint128 lpPaid,
        uint40 timestamp
    ) public {
        _requireIncomeCapacity(state, fee);
        uint256 eligibleSupply = ICookToken(token).eligibleSupply();
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, eligibleSupply, timestamp
        );
        if (lpPaid > fee) revert CookRewardMath.RewardRangeExceeded();
        uint256 nextLiability = liability.value + fee - lpPaid;
        if (IERC20PayoutBalance(pairedAsset).balanceOf(address(this)) < nextLiability) {
            revert InsufficientAssetBacking();
        }
        state.cumulativeTradeFees = CookRewardMath.allocateTradeFee(
            state.ledger,
            state.holderStream,
            state.cumulativeTradeFees,
            fee,
            holderWeight,
            buybackWeight,
            devWeight,
            token,
            eligibleSupply,
            state.holderCollapseTimestamp != timestamp,
            lpPaid
        );
        liability.value = nextLiability;
        emit TradeFeeAllocated(token, fee, state.cumulativeTradeFees);
    }

    function claimCreator(
        CookTypes.CreatorRewards storage rewards,
        CookTypes.AssetLiability storage liability,
        address token,
        address pairedAsset,
        address creator
    ) public returns (uint256 pairedAmount, uint256 memeAmount) {
        pairedAmount = rewards.paired;
        memeAmount = rewards.meme;
        if (pairedAmount == 0 && memeAmount == 0) revert NothingToClaim();
        rewards.paired = 0;
        rewards.meme = 0;
        if (pairedAmount != 0) _payPairedAsset(liability, pairedAsset, creator, pairedAmount);
        if (memeAmount != 0) _safeTransfer(token, creator, memeAmount);
        emit CreatorIncomeClaimed(token, creator, pairedAmount, memeAmount);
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
        _payPairedAsset(liability, pairedAsset, holder, consumed);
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
        _payPairedAsset(liability, pairedAsset, beneficiary, amount);
        emit PairedIncomeClaimed(token, beneficiary, uint8(purpose), amount);
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) revert AssetTransferFailed();
    }

    function _payPairedAsset(
        CookTypes.AssetLiability storage liability,
        address asset,
        address recipient,
        uint256 amount
    ) private {
        if (IERC20PayoutBalance(asset).balanceOf(address(this)) < liability.value) {
            revert InsufficientAssetBacking();
        }
        liability.value -= amount;
        _safeTransfer(asset, recipient, amount);
        if (IERC20PayoutBalance(asset).balanceOf(address(this)) < liability.value) {
            revert InsufficientAssetBacking();
        }
    }

    function _requireIncomeCapacity(CookTypes.AccountingState storage state, uint128 income)
        private
        view
    {
        if (state.cumulativeTradeFees + income > type(uint128).max) {
            revert CookRewardMath.RewardRangeExceeded();
        }
    }
}
