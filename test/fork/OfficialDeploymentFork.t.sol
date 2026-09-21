// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { NetworkConfig } from "../../src/config/NetworkConfig.sol";

contract OfficialDeploymentForkTest is Test {
    function test_sepoliaFixedDeployment() external {
        _checkFork("SEPOLIA_RPC_URL", 11_155_111);
    }

    function test_bscFixedDeployment() external {
        _checkFork("BSC_RPC_URL", 56);
    }

    function _checkFork(string memory envName, uint256 expectedChainId) private {
        string memory rpcUrl = vm.envOr(envName, string(""));
        if (bytes(rpcUrl).length == 0) {
            vm.skip(true, string.concat(envName, " is not configured"));
        }

        NetworkConfig.Deployment memory config = NetworkConfig.deployment(expectedChainId);
        vm.createSelectFork(rpcUrl, config.forkBlock);
        assertEq(block.chainid, expectedChainId);
        assertEq(block.number, config.forkBlock);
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

        vm.rollFork(config.forkBlock + 1);
        assertEq(blockhash(config.forkBlock), config.forkBlockHash);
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
