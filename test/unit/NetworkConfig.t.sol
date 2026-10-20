// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { NetworkConfig } from "../../src/config/NetworkConfig.sol";

contract NetworkConfigHarness {
    function manager(uint256 chainId) external pure returns (address) {
        return NetworkConfig.poolManager(chainId);
    }
}

contract NetworkConfigTest is Test {
    NetworkConfigHarness internal harness = new NetworkConfigHarness();

    function test_officialBscDeploymentIsBound() external view {
        assertEq(harness.manager(56), 0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF);
    }

    function test_bscTestnetRequiresADeploymentManifest() external {
        vm.expectRevert(abi.encodeWithSelector(NetworkConfig.UnsupportedChain.selector, 97));
        harness.manager(97);
    }

    function test_unknownChainFailsClosed() external {
        vm.expectRevert(abi.encodeWithSelector(NetworkConfig.UnsupportedChain.selector, 31_337));
        harness.manager(31_337);
    }
}

