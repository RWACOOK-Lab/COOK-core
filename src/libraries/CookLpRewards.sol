// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { CookRewardMath } from "./CookRewardMath.sol";
import { CookSafeTransfer } from "./CookSafeTransfer.sol";
import { CookTypes } from "../types/CookTypes.sol";

/// @notice Atomic LP time-stream advancement and V4-native fee donation.
library CookLpRewards {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    error AssetTransferFailed();

    function advanceAndDonate(
        CookTypes.HourlyStream storage stream,
        CookTypes.PurposeLedger storage ledger,
        CookTypes.AssetLiability storage liability,
        address poolManager,
        PoolKey memory key,
        address pairedAsset,
        bool memeIsToken0,
        uint40 timestamp
    ) public returns (uint128 amount) {
        uint128 activeLiquidity = IPoolManager(poolManager).getLiquidity(key.toId());
        amount = CookRewardMath.advanceLp(stream, ledger, timestamp, activeLiquidity);
        if (amount == 0) return 0;

        liability.value -= amount;
        IPoolManager(poolManager)
            .donate(key, memeIsToken0 ? 0 : amount, memeIsToken0 ? amount : 0, bytes(""));
        Currency paired = Currency.wrap(pairedAsset);
        IPoolManager(poolManager).sync(paired);
        _safeTransfer(pairedAsset, poolManager, amount);
        if (IPoolManager(poolManager).settle() != amount) revert AssetTransferFailed();
    }

    function rescheduleAfterLiquidityChange(
        CookTypes.HourlyStream storage stream,
        address poolManager,
        PoolKey memory key
    ) public {
        CookRewardMath.rescheduleLp(stream, IPoolManager(poolManager).getLiquidity(key.toId()));
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) revert AssetTransferFailed();
    }
}
