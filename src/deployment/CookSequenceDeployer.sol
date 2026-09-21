// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Owner-controlled CREATE deployer used to make the mutually bound
/// Executor/Core/Factory addresses knowable before their constructors run.
contract CookSequenceDeployer {
    address public immutable owner;
    uint256 public deploymentCount;

    error Unauthorized();
    error DeploymentFailed();
    error UnexpectedDeploymentAddress(address expected, address actual);

    event ContractDeployed(
        uint256 indexed sequence, address indexed deployed, bytes32 initCodeHash
    );

    constructor(address owner_) {
        if (owner_ == address(0)) revert Unauthorized();
        owner = owner_;
    }

    function deploy(bytes calldata initCode, address expected) external returns (address deployed) {
        if (msg.sender != owner) revert Unauthorized();
        bytes32 initCodeHash = keccak256(initCode);
        uint256 sequence = deploymentCount + 1;
        assembly ("memory-safe") {
            let data := mload(0x40)
            calldatacopy(data, initCode.offset, initCode.length)
            deployed := create(0, data, initCode.length)
        }
        if (deployed == address(0)) revert DeploymentFailed();
        if (deployed != expected) revert UnexpectedDeploymentAddress(expected, deployed);
        deploymentCount = sequence;
        emit ContractDeployed(sequence, deployed, initCodeHash);
    }
}
