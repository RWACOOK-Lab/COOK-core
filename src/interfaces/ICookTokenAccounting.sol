// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Core-only holder-accounting seam implemented by every CookToken.
/// It is deliberately separate from the frontend-facing token interface.
interface ICookTokenAccounting {
    function distributeDividends(uint128 amount) external;
    function consumeDividends(address holder) external returns (uint128 amount);
    function previewDividends(address holder, uint128 additionalDistribution)
        external
        view
        returns (uint256 amount);
}
