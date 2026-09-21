// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookAssetRegistry } from "../../src/CookAssetRegistry.sol";

contract CookAssetRegistryTest is Test {
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant NEW_ADMIN = address(0xAD411);

    CookAssetRegistry internal registry;

    function setUp() external {
        registry = new CookAssetRegistry();
    }

    function test_deployerIsInitialAdminAndCanRegisterBatch() external {
        address[] memory assets = new address[](3);
        assets[0] = ALICE;
        assets[1] = BOB;
        assets[2] = ALICE;

        (uint256 added, uint256 skipped) = registry.registerAssets(assets);

        assertEq(registry.admin(), address(this));
        assertEq(added, 2);
        assertEq(skipped, 1);
        assertTrue(registry.isRegistered(ALICE));
        assertTrue(registry.isRegistered(BOB));
    }

    function test_replayedBatchSkipsEveryRegisteredAsset() external {
        address[] memory assets = new address[](2);
        assets[0] = ALICE;
        assets[1] = BOB;
        registry.registerAssets(assets);

        (uint256 added, uint256 skipped) = registry.registerAssets(assets);

        assertEq(added, 0);
        assertEq(skipped, 2);
    }

    function test_onlyCurrentAdminCanRegister() external {
        address[] memory assets = new address[](1);
        assets[0] = ALICE;

        vm.prank(ALICE);
        vm.expectRevert(CookAssetRegistry.Unauthorized.selector);
        registry.registerAssets(assets);
    }

    function test_adminCanUnregisterBatchAndSkipAbsentAssets() external {
        address[] memory initial = new address[](2);
        initial[0] = ALICE;
        initial[1] = BOB;
        registry.registerAssets(initial);

        address[] memory assets = new address[](3);
        assets[0] = ALICE;
        assets[1] = ALICE;
        assets[2] = address(0xCAFE);
        (uint256 removed, uint256 skipped) = registry.unregisterAssets(assets);

        assertEq(removed, 1);
        assertEq(skipped, 2);
        assertFalse(registry.isRegistered(ALICE));
        assertTrue(registry.isRegistered(BOB));
    }

    function test_onlyCurrentAdminCanUnregister() external {
        address[] memory assets = new address[](1);
        assets[0] = ALICE;

        vm.prank(ALICE);
        vm.expectRevert(CookAssetRegistry.Unauthorized.selector);
        registry.unregisterAssets(assets);
    }

    function test_zeroAssetRevertsTheWholeUnregisterBatch() external {
        address[] memory initial = new address[](1);
        initial[0] = ALICE;
        registry.registerAssets(initial);

        address[] memory assets = new address[](2);
        assets[0] = ALICE;
        assets[1] = address(0);
        vm.expectRevert(CookAssetRegistry.InvalidAsset.selector);
        registry.unregisterAssets(assets);

        assertTrue(registry.isRegistered(ALICE));
    }

    function test_zeroAssetRevertsTheWholeBatch() external {
        address[] memory assets = new address[](2);
        assets[0] = ALICE;
        assets[1] = address(0);

        vm.expectRevert(CookAssetRegistry.InvalidAsset.selector);
        registry.registerAssets(assets);

        assertFalse(registry.isRegistered(ALICE));
    }

    function test_adminCanTransferAuthority() external {
        registry.transferAdmin(NEW_ADMIN);
        assertEq(registry.admin(), NEW_ADMIN);

        address[] memory assets = new address[](1);
        assets[0] = ALICE;
        vm.expectRevert(CookAssetRegistry.Unauthorized.selector);
        registry.registerAssets(assets);

        vm.prank(NEW_ADMIN);
        registry.registerAssets(assets);
        assertTrue(registry.isRegistered(ALICE));

        vm.prank(NEW_ADMIN);
        registry.unregisterAssets(assets);
        assertFalse(registry.isRegistered(ALICE));
    }

    function test_adminCannotTransferToZero() external {
        vm.expectRevert(CookAssetRegistry.InvalidAdmin.selector);
        registry.transferAdmin(address(0));
    }

    function test_onlyCurrentAdminCanTransferAdmin() external {
        vm.prank(ALICE);
        vm.expectRevert(CookAssetRegistry.Unauthorized.selector);
        registry.transferAdmin(NEW_ADMIN);
    }
}
