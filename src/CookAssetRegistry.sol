// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IAssetRegistry } from "./interfaces/IAssetRegistry.sol";

/// @notice COOK-owned allowlist of paired Stove stock tokens.
/// @dev The deployer is the initial admin. Register/unregister operations skip entries that are
/// already in the requested state so that batches can be replayed safely.
contract CookAssetRegistry is IAssetRegistry {
    address public admin;
    mapping(address asset => bool registered) public override isRegistered;

    error Unauthorized();
    error InvalidAdmin();
    error InvalidAsset();

    event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);
    event AssetRegistered(address indexed asset);
    event AssetUnregistered(address indexed asset);
    event AssetsRegistered(uint256 requested, uint256 added, uint256 skipped);
    event AssetsUnregistered(uint256 requested, uint256 removed, uint256 skipped);

    constructor() {
        admin = msg.sender;
        emit AdminTransferred(address(0), msg.sender);
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }

    /// @notice Registers every previously unknown asset and skips duplicates.
    /// @return added Number of new registrations written by this call.
    /// @return skipped Number of entries that were already registered, including duplicates
    /// within the same input batch.
    function registerAssets(address[] calldata assets)
        external
        onlyAdmin
        returns (uint256 added, uint256 skipped)
    {
        uint256 length = assets.length;
        for (uint256 index; index < length; ++index) {
            address asset = assets[index];
            if (asset == address(0)) revert InvalidAsset();
            if (isRegistered[asset]) {
                ++skipped;
                continue;
            }
            isRegistered[asset] = true;
            ++added;
            emit AssetRegistered(asset);
        }
        emit AssetsRegistered(length, added, skipped);
    }

    /// @notice Removes every currently registered asset and skips unknown assets.
    /// @return removed Number of registrations removed by this call.
    /// @return skipped Number of entries that were already absent, including duplicates within
    /// the same input batch.
    function unregisterAssets(address[] calldata assets)
        external
        onlyAdmin
        returns (uint256 removed, uint256 skipped)
    {
        uint256 length = assets.length;
        for (uint256 index; index < length; ++index) {
            address asset = assets[index];
            if (asset == address(0)) revert InvalidAsset();
            if (!isRegistered[asset]) {
                ++skipped;
                continue;
            }
            isRegistered[asset] = false;
            ++removed;
            emit AssetUnregistered(asset);
        }
        emit AssetsUnregistered(length, removed, skipped);
    }

    /// @notice Replaces the only account allowed to register or remove assets.
    function transferAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert InvalidAdmin();
        address previousAdmin = admin;
        admin = newAdmin;
        emit AdminTransferred(previousAdmin, newAdmin);
    }
}
