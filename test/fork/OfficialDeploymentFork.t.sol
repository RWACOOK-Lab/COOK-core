// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { NetworkConfig } from "../../src/config/NetworkConfig.sol";

contract OfficialDeploymentForkTest is Test {
    function test_bscLatestDeployment() external {
        vm.createSelectFork(_rpcUrl("BSC_RPC_URL"));
        _assertDeployment(NetworkConfig.deployment(56));
    }

    function test_bscFixedDeployment() external {
        NetworkConfig.Deployment memory config = NetworkConfig.deployment(56);
        vm.createSelectFork(_rpcUrl("BSC_ARCHIVE_RPC_URL"), config.forkBlock);
        assertEq(block.number, config.forkBlock);
        _assertDeployment(config);

        vm.rollFork(config.forkBlock + 1);
        assertEq(blockhash(config.forkBlock), config.forkBlockHash);
    }

    function _rpcUrl(string memory envName) private view returns (string memory rpcUrl) {
        rpcUrl = vm.envOr(envName, string(""));
        require(bytes(rpcUrl).length != 0, string.concat(envName, " must be configured"));
    }

    function _assertDeployment(NetworkConfig.Deployment memory config) private view {
        assertEq(block.chainid, 56);
        assertEq(config.poolManager.codehash, config.poolManagerRuntimeHash);
        assertEq(config.positionManager.codehash, config.positionManagerRuntimeHash);
        assertEq(config.stateView.codehash, config.stateViewRuntimeHash);
        assertEq(config.quoter.codehash, config.quoterRuntimeHash);
        assertEq(config.universalRouter.codehash, config.universalRouterRuntimeHash);
        assertEq(config.permit2.codehash, config.permit2RuntimeHash);

        _assertAddressGetter(config.positionManager, "poolManager()", config.poolManager);
        _assertAddressGetter(config.stateView, "poolManager()", config.poolManager);
        _assertAddressGetter(config.quoter, "poolManager()", config.poolManager);
        _assertAddressGetter(config.positionManager, "permit2()", config.permit2);
        _assertAddressGetter(config.positionManager, "WETH9()", config.wrappedNative);
    }

    function _assertAddressGetter(address target, string memory signature, address expected)
        private
        view
    {
        (bool success, bytes memory result) = target.staticcall(abi.encodeWithSignature(signature));
        assertTrue(success);
        assertEq(abi.decode(result, (address)), expected);
    }
}
