// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Factory-to-Core issuance seam. It is separate from the frontend-facing Core interface.
interface ICookCoreIssuance {
    function seedLaunchPosition(
        address token,
        uint160 initialSqrtPriceX96,
        uint128 liquidity,
        uint256 pooledMeme
    ) external;
}
