// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { CookCreate2Factory } from "../../src/deployment/CookCreate2Factory.sol";
import { CookSequenceDeployer } from "../../src/deployment/CookSequenceDeployer.sol";

contract CookSystemDeploymentTest is Deployers {
    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant PLATFORM = address(0xCAFE);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;

    function test_create2FactoryRejectsThirdPartyFrontRun() external {
        CookCreate2Factory create2Factory = new CookCreate2Factory();
        (bytes32 salt, address expected) = _mineSequenceAddress(create2Factory);

        vm.prank(address(0xBAD));
        vm.expectRevert(CookCreate2Factory.Unauthorized.selector);
        create2Factory.deploy(salt, address(this));
        assertEq(expected.code.length, 0);

        assertEq(create2Factory.deploy(salt, address(this)), expected);
        assertEq(CookSequenceDeployer(expected).owner(), address(this));
    }

    function test_sequenceDeployerRejectsNonOwner() external {
        CookCreate2Factory create2Factory = new CookCreate2Factory();
        (bytes32 salt,) = _mineSequenceAddress(create2Factory);
        CookSequenceDeployer sequence =
            CookSequenceDeployer(create2Factory.deploy(salt, address(this)));

        vm.prank(address(0xBAD));
        vm.expectRevert(CookSequenceDeployer.Unauthorized.selector);
        sequence.deploy(
            type(MockAssetRegistry).creationCode, vm.computeCreateAddress(address(sequence), 1)
        );
        assertEq(sequence.deploymentCount(), 0);
    }

    function test_deploysFullyBoundSystemAtARealHookAddress() external {
        deployFreshManagerAndRouters();
        MockAssetRegistry registry = new MockAssetRegistry();
        CookCreate2Factory create2Factory = new CookCreate2Factory();

        (bytes32 salt, address sequenceAddress) = _mineSequenceAddress(create2Factory);
        CookSequenceDeployer sequence =
            CookSequenceDeployer(create2Factory.deploy(salt, address(this)));
        assertEq(address(sequence), sequenceAddress);

        address expectedExecutor = vm.computeCreateAddress(sequenceAddress, 1);
        address expectedCore = vm.computeCreateAddress(sequenceAddress, 2);
        address expectedFactory = vm.computeCreateAddress(sequenceAddress, 3);
        assertEq(uint160(expectedCore) & 0x3fff, EXPECTED_HOOK_FLAGS);

        address executor = sequence.deploy(
            abi.encodePacked(
                type(CookSwapExecutor).creationCode, abi.encode(expectedCore, address(manager))
            ),
            expectedExecutor
        );
        address core = sequence.deploy(
            abi.encodePacked(
                type(CookCore).creationCode,
                abi.encode(expectedFactory, address(manager), expectedExecutor)
            ),
            expectedCore
        );
        address factory = sequence.deploy(
            abi.encodePacked(
                type(CookFactory).creationCode,
                abi.encode(expectedCore, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
            ),
            expectedFactory
        );

        assertEq(executor, expectedExecutor);
        assertEq(core, expectedCore);
        assertEq(factory, expectedFactory);
        assertEq(CookSwapExecutor(executor).core(), core);
        assertEq(address(CookSwapExecutor(executor).poolManager()), address(manager));
        assertEq(CookCore(core).factory(), factory);
        assertEq(CookCore(core).swapExecutor(), executor);
        assertEq(CookCore(core).poolManager(), address(manager));
        assertEq(CookFactory(factory).core(), core);
        assertEq(CookFactory(factory).assetRegistry(), address(registry));
    }

    function _mineSequenceAddress(CookCreate2Factory create2Factory)
        private
        returns (bytes32 salt, address sequenceAddress)
    {
        bytes32 initCodeHash = create2Factory.sequenceInitCodeHash(address(this));
        for (uint256 candidate; candidate < 100_000; ++candidate) {
            salt = bytes32(candidate);
            sequenceAddress = vm.computeCreate2Address(salt, initCodeHash, address(create2Factory));
            address core = vm.computeCreateAddress(sequenceAddress, 2);
            if ((uint160(core) & 0x3fff) == EXPECTED_HOOK_FLAGS) return (salt, sequenceAddress);
        }
        fail();
    }
}
