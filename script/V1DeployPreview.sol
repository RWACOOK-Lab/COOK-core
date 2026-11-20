// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IV1FactoryPreview {
    function vault() external view returns (address);
    function nativeIssuanceFee() external view returns (uint256);
}

/// @notice Runtime injected by eth_call only. Runs the actual CREATEs at the supplied account nonce.
contract V1DeployPreview {
    function simulate(bytes memory policy, bytes memory factory)
        external
        returns (
            address[3] memory addresses,
            uint256[3] memory sizes,
            bytes32[3] memory hashes,
            uint256 nativeIssuanceFee
        )
    {
        addresses[0] = _create(policy);
        addresses[1] = _create(factory);
        IV1FactoryPreview launchedFactory = IV1FactoryPreview(addresses[1]);
        addresses[2] = launchedFactory.vault();
        nativeIssuanceFee = launchedFactory.nativeIssuanceFee();
        for (uint256 i; i < addresses.length; ++i) {
            sizes[i] = addresses[i].code.length;
            hashes[i] = addresses[i].codehash;
        }
    }

    function _create(bytes memory initcode) private returns (address created) {
        assembly ("memory-safe") {
            created := create(0, add(initcode, 32), mload(initcode))
            if iszero(created) {
                let scratch := mload(0x40)
                returndatacopy(scratch, 0, returndatasize())
                revert(scratch, returndatasize())
            }
        }
    }
}
