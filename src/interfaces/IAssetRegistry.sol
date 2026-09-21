// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Minimal read interface used by CookFactory to validate paired assets.
interface IAssetRegistry {
    function isRegistered(address asset) external view returns (bool);
}
