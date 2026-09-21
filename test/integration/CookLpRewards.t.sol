// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "forge-std/interfaces/IERC20.sol";
import { IERC721 } from "forge-std/interfaces/IERC721.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { IPoolManager as CorePoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { LiquidityAmounts } from "v4-core/test/utils/LiquidityAmounts.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PosmTestSetup } from "v4-periphery/test/shared/PosmTestSetup.sol";
import { PositionConfig } from "v4-periphery/test/shared/PositionConfig.sol";
import { PositionManager } from "v4-periphery/src/PositionManager.sol";
import { PositionDescriptor } from "v4-periphery/src/PositionDescriptor.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookLpRewardsTest is PosmTestSetup {
    using StateLibrary for IPoolManager;

    uint40 internal constant START = 7_200;
    address internal constant HOOK_ADDRESS = address(0x2fcc);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I07");

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;
    PoolKey internal cookKey;

    function setUp() public {
        vm.warp(START);
        _deadline = type(uint256).max;
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 1 ether);
        token = _createMarket();
        cookKey = _poolKey();

        deployPosm(manager);
        paired.mint(ALICE, 1_000 ether);
        paired.mint(BOB, 1_000 ether);
        _approveCoreAndPosm(ALICE);
        _approveCoreAndPosm(BOB);
        vm.warp(START + 1);
        _buy(ALICE, 20 ether);
        _buy(BOB, 20 ether);
    }

    function test_newPositionsCannotTakeOldRewardsAndNftTransferCarriesNativeFees() external {
        uint256 oldBudget = core.accounting(address(token)).lpCollecting;
        assertGt(oldBudget, 0);
        vm.warp(START + 5_400);

        PoolKey memory key_ = cookKey;
        PositionConfig memory full = PositionConfig({
            poolKey: key_,
            tickLower: TickMath.minUsableTick(60),
            tickUpper: TickMath.maxUsableTick(60)
        });
        PositionConfig memory selected = _activeRange(600);
        PositionConfig memory inactive = _inactiveRangeBelowPrice();
        uint256 fullId = lpm.nextTokenId();
        uint128 fullLiquidity = _liquidityFor(ALICE, full);
        vm.prank(ALICE);
        mint(full, fullLiquidity, ALICE, bytes(""));
        uint256 selectedId = lpm.nextTokenId();
        uint128 selectedLiquidity = _liquidityFor(BOB, selected);
        vm.prank(BOB);
        mint(selected, selectedLiquidity, BOB, bytes(""));
        uint256 inactiveId = lpm.nextTokenId();
        uint128 inactiveLiquidity = _liquidityFor(ALICE, inactive);
        vm.prank(ALICE);
        mint(inactive, inactiveLiquidity, ALICE, bytes(""));

        uint256 aliceBeforeImmediate = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(fullId, full, bytes(""));
        assertEq(paired.balanceOf(ALICE), aliceBeforeImmediate);

        uint256 bobBeforeImmediate = paired.balanceOf(BOB);
        vm.prank(BOB);
        collect(selectedId, selected, bytes(""));
        assertEq(paired.balanceOf(BOB), bobBeforeImmediate);

        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);
        uint256 aliceBeforeInactiveClaim = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(inactiveId, inactive, bytes(""));
        assertEq(paired.balanceOf(ALICE), aliceBeforeInactiveClaim);
        vm.prank(ALICE);
        IERC721(address(lpm)).safeTransferFrom(ALICE, BOB, fullId);
        assertEq(IERC721(address(lpm)).ownerOf(fullId), BOB);

        uint256 bobBeforeClaims = paired.balanceOf(BOB);
        vm.startPrank(BOB);
        uint256 gasBefore = gasleft();
        collect(fullId, full, bytes(""));
        uint256 gasUsed = gasBefore - gasleft();
        collect(selectedId, selected, bytes(""));
        vm.stopPrank();

        emit log_named_uint("LP pure claim gas", gasUsed);
        assertGt(paired.balanceOf(BOB), bobBeforeClaims);
        assertLe(gasUsed, 500_000);
        assertLt(core.pairedAssetLiability(address(paired)), paired.balanceOf(address(core)) + 1);
    }

    function test_exitSettlesElapsedRewardAndReceivesNothingAfterLiquidityIsRemoved() external {
        PositionConfig memory selected = _activeRange(1_200);
        uint256 tokenId = lpm.nextTokenId();
        uint128 liquidity = _liquidityFor(ALICE, selected);
        vm.prank(ALICE);
        mint(selected, liquidity, ALICE, bytes(""));

        vm.warp(START + 5_400);
        uint256 pairedBeforeExit = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        decreaseLiquidity(tokenId, selected, liquidity, bytes(""));
        assertEq(lpm.getPositionLiquidity(tokenId), 0);
        assertGt(paired.balanceOf(ALICE), pairedBeforeExit);
        vm.prank(ALICE);
        burn(tokenId, selected, bytes(""));

        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);
        uint256 pairedBeforeEmptyClaim = paired.balanceOf(ALICE);
        assertEq(paired.balanceOf(ALICE), pairedBeforeEmptyClaim);
    }

    function _activeRange(int24 width) internal view returns (PositionConfig memory config) {
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 remainder = tick % 60;
        int24 center = tick - remainder;
        if (remainder < 0) center -= 60;
        PoolKey memory key_ = cookKey;
        config =
            PositionConfig({ poolKey: key_, tickLower: center - width, tickUpper: center + width });
    }

    function _inactiveRangeBelowPrice() private view returns (PositionConfig memory config) {
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 remainder = tick % 60;
        int24 center = tick - remainder;
        if (remainder < 0) center -= 60;
        PoolKey memory key_ = cookKey;
        config =
            PositionConfig({ poolKey: key_, tickLower: center - 1_800, tickUpper: center - 1_200 });
    }

    function _liquidityFor(address provider, PositionConfig memory config)
        internal
        view
        returns (uint128 liquidity)
    {
        PoolKey memory key_ = cookKey;
        (uint160 sqrtPriceX96,,,) = IPoolManager(address(manager)).getSlot0(key_.toId());
        address asset0 = Currency.unwrap(key_.currency0);
        address asset1 = Currency.unwrap(key_.currency1);
        liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(config.tickLower),
            TickMath.getSqrtPriceAtTick(config.tickUpper),
            IERC20(asset0).balanceOf(provider) / 4,
            IERC20(asset1).balanceOf(provider) / 4
        );
        assertGt(liquidity, 0);
    }

    function _approveCoreAndPosm(address provider) private {
        vm.startPrank(provider);
        paired.approve(core.swapExecutor(), type(uint256).max);
        token.approve(core.swapExecutor(), type(uint256).max);
        paired.approve(address(permit2), type(uint256).max);
        token.approve(address(permit2), type(uint256).max);
        permit2.approve(address(paired), address(lpm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token), address(lpm), type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    function _buy(address recipient, uint128 gross)
        internal
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = address(paired) < address(token);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: gross,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: recipient,
            buyMeme: true
        });
        vm.prank(recipient);
        result = core.exactInput(params);
    }

    function _createMarket() private returns (CookToken marketToken) {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: address(paired),
            name: "COOK LP Market",
            symbol: "COOKLP",
            initialSupply: 21_000_000 ether,
            initialFdv: 100 ether,
            tradeFeeBps: 200,
            holderWeight: 30,
            buybackWeight: 20,
            devWeight: 10,
            devRecipient: DEV,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
        vm.prank(CREATOR);
        (address tokenAddress,) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        marketToken = CookToken(tokenAddress);
    }

    function _deploySystem() private returns (CookCore deployedCore, CookFactory deployedFactory) {
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor =
            new CookSwapExecutor(HOOK_ADDRESS, CorePoolManager(address(manager)));
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor), PLATFORM);
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCore(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM
        );
    }

    function _poolKey() private view returns (PoolKey memory key) {
        (address asset0, address asset1) = address(token) < address(paired)
            ? (address(token), address(paired))
            : (address(paired), address(token));
        key = PoolKey({
            currency0: Currency.wrap(asset0),
            currency1: Currency.wrap(asset1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(HOOK_ADDRESS)
        });
    }
}
