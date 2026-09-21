// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CookSequenceDeployer } from "./CookSequenceDeployer.sol";

/// @notice Small bootstrap factory. Its address may vary by network; callers
/// mine a salt for the child sequence deployer so that its second CREATE is a
/// valid Uniswap V4 Hook address.
contract CookCreate2Factory {
    error Unauthorized();
    error DeploymentFailed();

    event SequenceDeployerCreated(
        address indexed sequenceDeployer, address indexed owner, bytes32 indexed salt
    );

    function deploy(bytes32 salt, address owner) external returns (address sequenceDeployer) {
        if (msg.sender != owner) revert Unauthorized();
        sequenceDeployer = address(new CookSequenceDeployer{ salt: salt }(owner));
        if (sequenceDeployer == address(0)) revert DeploymentFailed();
        emit SequenceDeployerCreated(sequenceDeployer, owner, salt);
    }

    function sequenceInitCodeHash(address owner) external pure returns (bytes32) {
        return keccak256(bytes.concat(type(CookSequenceDeployer).creationCode, abi.encode(owner)));
    }
}
