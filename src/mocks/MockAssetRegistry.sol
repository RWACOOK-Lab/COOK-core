// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test double only. The production Stove ABI and validation rules remain a P2 input.
contract MockAssetRegistry {
    mapping(address => bool) public isRegistered;

    event RegistrationSet(address indexed asset, bool registered);

    function setRegistered(address asset, bool registered) external {
        require(asset != address(0), "ZERO_ASSET");
        isRegistered[asset] = registered;
        emit RegistrationSet(asset, registered);
    }
}

