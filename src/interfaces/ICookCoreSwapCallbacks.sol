// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Internal callback used by the immutable swap executor while PoolManager is unlocked.
interface ICookCoreSwapCallbacks {
    function materializeTradeFee(address token, uint128 fee, uint128 lpPaid) external;
}
