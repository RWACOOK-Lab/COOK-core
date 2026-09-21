// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Token-to-Core seam. Calls happen only around CookToken balance changes
/// or through the holder's explicit dividend-claim entrypoint.
interface ICookCoreTokenCallbacks {
    function onTokenBalanceChange(uint256 eligibleSupplyBefore, uint256 eligibleSupplyAfter)
        external;
    function onHolderRemainderRecycled(uint128 amount) external;
    function claimHolderDividends(address token, address holder) external returns (uint256 amount);
}
