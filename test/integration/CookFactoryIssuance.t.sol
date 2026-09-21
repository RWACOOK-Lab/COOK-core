// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { Hooks } from "v4-core/src/libraries/Hooks.sol";
import { CustomRevert } from "v4-core/src/libraries/CustomRevert.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { CookFeeMath } from "../../src/libraries/CookFeeMath.sol";
import { CookIssuanceMath } from "../../src/libraries/CookIssuanceMath.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract ForceNative {
    constructor() payable { }

    function force(address payable recipient) external {
        selfdestruct(recipient);
    }
}

contract CookFactoryIssuanceTest is Deployers {
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant HOOK_ADDRESS = address(EXPECTED_HOOK_FLAGS);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I04");

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;

    function setUp() external {
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) =
            _deploySystem(HOOK_ADDRESS, FACTORY_SALT, address(registry), ISSUANCE_FEE, PLATFORM);
        vm.deal(CREATOR, 100 ether);
    }

    function test_createAtomicallySeedsLockedCorePositionAndBurnsTail() external {
        ICookFactory.CreateMarketParams memory params =
            _params(address(paired), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        ICookFactory.CreationPreview memory preview = factory.previewCreation(params);
        address predicted = factory.predictTokenAddress(CREATOR, params);
        assertEq(factory.creatorNonce(CREATOR), 0);
        assertEq(factory.nativePlatformFeesAccrued(), 0);
        assertEq(predicted.code.length, 0);

        vm.prank(CREATOR);
        (address tokenAddress, bytes32 poolId) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        CookToken token = CookToken(tokenAddress);

        assertEq(tokenAddress, predicted);
        assertEq(token.name(), "COOK Market");
        assertEq(token.symbol(), "COOKM");
        assertEq(token.totalSupply(), preview.pooledMeme);
        assertEq(token.balanceOf(address(factory)), 0);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(token.balanceOf(address(manager)), preview.pooledMeme);
        assertEq(token.balanceOf(CREATOR), 0);
        assertEq(token.eligibleSupply(), 0);

        assertTrue(factory.isCookToken(tokenAddress));
        assertEq(factory.poolIdOf(tokenAddress), poolId);
        assertEq(factory.creatorNonce(CREATOR), 1);
        assertEq(factory.nativePlatformFeesAccrued(), ISSUANCE_FEE);
        assertEq(core.platformBeneficiary(), PLATFORM);
        assertEq(core.pairedAssetLiability(address(paired)), 0);

        ICookCore.MarketView memory market_ = core.market(tokenAddress);
        assertEq(market_.devRecipient, DEV);
        assertEq(market_.poolId, poolId);
        assertEq(market_.memeIsToken0, tokenAddress < address(paired));

        (
            int24 lower,
            int24 upper,
            bytes32 positionSalt,
            uint128 launchLiquidity,
            bool initialized
        ) = core.launchPosition(tokenAddress);
        assertTrue(initialized);
        assertEq(launchLiquidity, preview.liquidity);
        (uint128 storedLiquidity,,) = manager.getPositionInfo(
            PoolId.wrap(poolId), address(core), lower, upper, positionSalt
        );
        assertEq(storedLiquidity, preview.liquidity);

        (uint160 sqrtPriceX96, int24 tick,,) = manager.getSlot0(PoolId.wrap(poolId));
        assertEq(sqrtPriceX96, preview.initialSqrtPriceX96);
        assertEq(tick, preview.initialTick);
        assertEq(
            manager.getLiquidity(PoolId.wrap(poolId)), market_.memeIsToken0 ? preview.liquidity : 0
        );
    }

    function test_onlyFactoryCanSeedAndLaunchPositionCannotBeSeededTwice() external {
        ICookFactory.CreateMarketParams memory params =
            _params(address(paired), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        (address token,) = factory.createMarket{ value: ISSUANCE_FEE }(params);

        vm.prank(CREATOR);
        vm.expectRevert(ICookCore.UnauthorizedFactory.selector);
        core.seedLaunchPosition(token, 1, 1, 1);

        vm.prank(address(factory));
        vm.expectRevert(ICookCore.LaunchAlreadyInitialized.selector);
        core.seedLaunchPosition(token, 1, 1, 1);
    }

    function test_creatorCanBeDefaultDevOrFixADifferentRecipient() external {
        ICookFactory.CreateMarketParams memory creatorDev =
            _params(address(paired), 21_000_000 ether, CREATOR);
        vm.prank(CREATOR);
        (address tokenOne,) = factory.createMarket{ value: ISSUANCE_FEE }(creatorDev);
        assertEq(core.market(tokenOne).devRecipient, CREATOR);

        ICookFactory.CreateMarketParams memory separateDev =
            _params(address(paired), 1_000_000_000 ether, DEV);
        vm.prank(CREATOR);
        (address tokenTwo,) = factory.createMarket{ value: ISSUANCE_FEE }(separateDev);
        assertEq(core.market(tokenTwo).devRecipient, DEV);
        assertTrue(tokenOne != tokenTwo);
    }

    function test_exactNativeFeeAndPoolInitializationCannotBeFrontRun() external {
        ICookFactory.CreateMarketParams memory params =
            _params(address(paired), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        vm.expectRevert(
            abi.encodeWithSelector(
                ICookFactory.IncorrectNativeFee.selector, ISSUANCE_FEE, ISSUANCE_FEE - 1
            )
        );
        factory.createMarket{ value: ISSUANCE_FEE - 1 }(params);

        vm.prank(CREATOR);
        vm.expectRevert(
            abi.encodeWithSelector(
                ICookFactory.IncorrectNativeFee.selector, ISSUANCE_FEE, ISSUANCE_FEE + 1
            )
        );
        factory.createMarket{ value: ISSUANCE_FEE + 1 }(params);
        assertEq(factory.creatorNonce(CREATOR), 0);
        assertEq(factory.nativePlatformFeesAccrued(), 0);

        address predicted = factory.predictTokenAddress(CREATOR, params);
        PoolKey memory occupied = _poolKey(predicted, address(paired), address(core));
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(core),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(ICookCore.UnauthorizedCallback.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        manager.initialize(occupied, TickMath.getSqrtPriceAtTick(0));
        (uint160 occupiedSqrtPriceX96,,,) =
            manager.getSlot0(PoolId.wrap(core.computePoolId(predicted, address(paired))));
        assertEq(occupiedSqrtPriceX96, 0);

        vm.prank(CREATOR);
        (address token,) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        assertEq(token, predicted);
        assertEq(factory.creatorNonce(CREATOR), 1);
        assertEq(factory.nativePlatformFeesAccrued(), ISSUANCE_FEE);
        assertGt(predicted.code.length, 0);
        assertEq(address(factory).balance, ISSUANCE_FEE);
    }

    function test_sourceDevAndBusinessInputsFailClosed() external {
        MockSPCX unregistered = new MockSPCX("Unregistered", "NO", 18);
        ICookFactory.CreateMarketParams memory params =
            _params(address(unregistered), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        vm.expectRevert(ICookFactory.InvalidPairedAsset.selector);
        factory.previewCreation(params);

        MockSPCX wrongDecimals = new MockSPCX("Wrong Decimals", "D12", 12);
        registry.setRegistered(address(wrongDecimals), true);
        params = _params(address(wrongDecimals), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        vm.expectRevert(CookIssuanceMath.InvalidPairedDecimals.selector);
        factory.previewCreation(params);

        params = _params(address(paired), 21_000_000 ether, address(0));
        vm.prank(CREATOR);
        vm.expectRevert(ICookFactory.InvalidDevRecipient.selector);
        factory.previewCreation(params);

        params = _params(address(paired), 22_000_000 ether, DEV);
        vm.prank(CREATOR);
        vm.expectRevert(CookIssuanceMath.InvalidSupplyTier.selector);
        factory.previewCreation(params);

        params = _params(address(paired), 21_000_000 ether, DEV);
        params.tradeFeeBps = 250;
        vm.prank(CREATOR);
        vm.expectRevert(CookFeeMath.InvalidTradeFee.selector);
        factory.previewCreation(params);
    }

    function test_threeSupplyTiersAndDecimalsWorkInBothTokenOrderings() external {
        uint256[3] memory supplies =
            [uint256(21_000_000 ether), 1_000_000_000 ether, 10_000_000_000 ether];
        uint8[3] memory decimals = [uint8(6), 8, 18];

        for (uint256 decimalIndex; decimalIndex < decimals.length; ++decimalIndex) {
            MockSPCX implementation = new MockSPCX("Ordering SPCX", "ORDER", decimals[decimalIndex]);
            address lowPaired = address(uint160(0x10000 + decimalIndex));
            address highPaired = address(type(uint160).max - uint160(decimalIndex + 1));
            vm.etch(lowPaired, address(implementation).code);
            vm.etch(highPaired, address(implementation).code);
            registry.setRegistered(lowPaired, true);
            registry.setRegistered(highPaired, true);

            for (uint256 supplyIndex; supplyIndex < supplies.length; ++supplyIndex) {
                ICookFactory.CreateMarketParams memory low =
                    _params(lowPaired, supplies[supplyIndex], DEV);
                low.initialFdv = 100 * 10 ** decimals[decimalIndex];
                assertGt(uint160(factory.predictTokenAddress(CREATOR, low)), uint160(lowPaired));
                vm.prank(CREATOR);
                (address tokenLow,) = factory.createMarket{ value: ISSUANCE_FEE }(low);
                assertFalse(core.market(tokenLow).memeIsToken0);

                ICookFactory.CreateMarketParams memory high =
                    _params(highPaired, supplies[supplyIndex], DEV);
                high.initialFdv = 100 * 10 ** decimals[decimalIndex];
                assertLt(uint160(factory.predictTokenAddress(CREATOR, high)), uint160(highPaired));
                vm.prank(CREATOR);
                (address tokenHigh,) = factory.createMarket{ value: ISSUANCE_FEE }(high);
                assertTrue(core.market(tokenHigh).memeIsToken0);
            }
        }
        assertEq(factory.creatorNonce(CREATOR), 18);
    }

    function test_nativeClaimUsesAccruedAmountAndIgnoresForcedBalance() external {
        ICookFactory.CreateMarketParams memory params =
            _params(address(paired), 21_000_000 ether, DEV);
        vm.prank(CREATOR);
        factory.createMarket{ value: ISSUANCE_FEE }(params);

        ForceNative force = new ForceNative{ value: 1 ether }();
        force.force(payable(address(factory)));
        assertEq(address(factory).balance, ISSUANCE_FEE + 1 ether);
        assertEq(factory.nativePlatformFeesAccrued(), ISSUANCE_FEE);

        vm.prank(CREATOR);
        vm.expectRevert(ICookFactory.Unauthorized.selector);
        factory.claimNativePlatformFees();

        uint256 beforeBalance = PLATFORM.balance;
        vm.prank(PLATFORM);
        assertEq(factory.claimNativePlatformFees(), ISSUANCE_FEE);
        assertEq(PLATFORM.balance - beforeBalance, ISSUANCE_FEE);
        assertEq(factory.nativePlatformFeesAccrued(), 0);
        assertEq(address(factory).balance, 1 ether);
    }

    function test_zeroNativeFeeFactoryCreatesWithoutAccruingAClaim() external {
        (CookCore zeroFeeCore, CookFactory zeroFeeFactory) = _deploySystem(
            address(0x6fcc), keccak256("COOK_FACTORY_I04_ZERO_FEE"), address(registry), 0, PLATFORM
        );
        ICookFactory.CreateMarketParams memory params =
            _params(address(paired), 21_000_000 ether, DEV);

        vm.prank(CREATOR);
        (address token,) = zeroFeeFactory.createMarket(params);

        assertTrue(zeroFeeFactory.isCookToken(token));
        (,,,, bool initialized) = zeroFeeCore.launchPosition(token);
        assertTrue(initialized);
        assertEq(zeroFeeFactory.nativePlatformFeesAccrued(), 0);
        assertEq(address(zeroFeeFactory).balance, 0);

        vm.prank(PLATFORM);
        vm.expectRevert(ICookFactory.NothingToClaim.selector);
        zeroFeeFactory.claimNativePlatformFees();
    }

    function test_factoryRejectsMismatchedCorePlatformBeneficiary() external {
        address hookAddress = address(0x6fcc);
        bytes32 salt = keccak256("COOK_FACTORY_I11_WRONG_PLATFORM");
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(hookAddress, address(registry), ISSUANCE_FEE, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(salt, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(hookAddress, manager);
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor), address(0xBAD));
        vm.etch(hookAddress, address(implementation).code);

        vm.expectRevert(ICookFactory.Unauthorized.selector);
        new CookFactory{ salt: salt }(hookAddress, address(registry), ISSUANCE_FEE, PLATFORM);
    }

    function _deploySystem(
        address hookAddress,
        bytes32 salt,
        address registry_,
        uint256 fee,
        address platform
    ) private returns (CookCore deployedCore, CookFactory deployedFactory) {
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode, abi.encode(hookAddress, registry_, fee, platform)
        );
        address predictedFactory =
            vm.computeCreate2Address(salt, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(hookAddress, manager);
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor), platform);
        vm.etch(hookAddress, address(implementation).code);
        deployedCore = CookCore(hookAddress);
        deployedFactory = new CookFactory{ salt: salt }(hookAddress, registry_, fee, platform);
        assertEq(address(deployedFactory), predictedFactory);
        assertEq(uint160(hookAddress) & 0x3fff, EXPECTED_HOOK_FLAGS);
    }

    function _params(address pairedAsset, uint256 supply, address devRecipient)
        private
        pure
        returns (ICookFactory.CreateMarketParams memory params)
    {
        params = ICookFactory.CreateMarketParams({
            pairedAsset: pairedAsset,
            name: "COOK Market",
            symbol: "COOKM",
            initialSupply: supply,
            initialFdv: 100 ether,
            tradeFeeBps: 200,
            holderWeight: 30,
            buybackWeight: 20,
            devWeight: 10,
            devRecipient: devRecipient,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
    }

    function _poolKey(address token, address pairedAsset, address hook)
        private
        pure
        returns (PoolKey memory key_)
    {
        (address currency0_, address currency1_) =
            token < pairedAsset ? (token, pairedAsset) : (pairedAsset, token);
        key_ = PoolKey({
            currency0: Currency.wrap(currency0_),
            currency1: Currency.wrap(currency1_),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(hook)
        });
    }
}
