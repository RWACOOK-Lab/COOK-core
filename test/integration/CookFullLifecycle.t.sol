// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "forge-std/interfaces/IERC20.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { LiquidityAmounts } from "v4-core/test/utils/LiquidityAmounts.sol";
import { IPositionManager } from "v4-periphery/src/interfaces/IPositionManager.sol";
import { PosmTestSetup } from "v4-periphery/test/shared/PosmTestSetup.sol";
import { PositionConfig } from "v4-periphery/test/shared/PositionConfig.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { NetworkConfig } from "../../src/config/NetworkConfig.sol";
import { CookCreate2Factory } from "../../src/deployment/CookCreate2Factory.sol";
import { CookSequenceDeployer } from "../../src/deployment/CookSequenceDeployer.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract SepoliaFullLifecycleTest is PosmTestSetup {
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant FIRST_BUYER = address(0xA11CE);
    address internal constant HOLDER = address(0xB0B);
    address internal constant BUYBACK_CALLER = address(0xBEEF);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;
    PoolKey internal cookKey;
    PositionConfig internal lpPosition;
    uint256 internal lpTokenId;
    uint128 internal lpLiquidity;
    uint40 internal lifecycleStart;

    function test_sepoliaOneMarketCompletesTheEntireTestAssetLifecycleInOrder() external {
        _deploy();
        _create();
        _fundAndApproveActors();

        vm.warp(lifecycleStart + 1);
        ICookCore.SwapPreview memory firstBuy = _trade(FIRST_BUYER, true, 2 ether);
        assertGt(firstBuy.amountOut, 0);
        assertEq(token.balanceOf(FIRST_BUYER), firstBuy.amountOut);

        ICookCore.SwapPreview memory creatorBuy = _trade(CREATOR, true, 2 ether);
        assertGt(creatorBuy.amountOut, 0);
        uint256 creatorPairedBeforeSell = paired.balanceOf(CREATOR);
        ICookCore.SwapPreview memory creatorSell =
            _trade(CREATOR, false, uint128(creatorBuy.amountOut / 2));
        assertGt(creatorSell.amountOut, 0);
        assertEq(paired.balanceOf(CREATOR), creatorPairedBeforeSell + creatorSell.amountOut);

        uint256 transferred = firstBuy.amountOut / 3;
        vm.prank(FIRST_BUYER);
        token.transfer(HOLDER, transferred);
        assertEq(token.balanceOf(HOLDER), transferred);

        _addExternalLiquidity();
        assertEq(lpm.getPositionLiquidity(lpTokenId), lpLiquidity);
        assertGt(_trade(FIRST_BUYER, true, 1 ether).cookFee, 0);

        vm.warp(lifecycleStart + 7_201);
        uint256 holderBefore = paired.balanceOf(HOLDER);
        vm.prank(HOLDER);
        uint256 holderClaimed = token.claimDividends();
        assertGt(holderClaimed, 0);
        assertEq(paired.balanceOf(HOLDER), holderBefore + holderClaimed);

        uint256 lpBefore = paired.balanceOf(CREATOR);
        vm.prank(CREATOR);
        collect(lpTokenId, lpPosition, bytes(""));
        assertGt(paired.balanceOf(CREATOR), lpBefore);

        ICookCore.AccountingView memory beforeLaunchSettlement = core.accounting(address(token));
        uint256 supplyBeforeLaunchSettlement = token.totalSupply();
        (uint256 pairedRevenue, uint256 launchMemeRevenue) =
            core.settleLaunchPosition(address(token));
        assertGt(pairedRevenue, 0);
        assertEq(launchMemeRevenue, 0);
        assertEq(token.totalSupply(), supplyBeforeLaunchSettlement);
        ICookCore.AccountingView memory afterLaunchSettlement = core.accounting(address(token));
        assertEq(
            afterLaunchSettlement.cumulativeLaunchRevenue,
            beforeLaunchSettlement.cumulativeLaunchRevenue + pairedRevenue
        );
        assertEq(afterLaunchSettlement.buybackBudget, beforeLaunchSettlement.buybackBudget);
        assertEq(afterLaunchSettlement.devClaimable, beforeLaunchSettlement.devClaimable);
        assertEq(afterLaunchSettlement.platformClaimable, beforeLaunchSettlement.platformClaimable);
        (uint256 creatorPairedClaimable,) = core.creatorClaimable(address(token));
        assertEq(creatorPairedClaimable, pairedRevenue);
        uint256 creatorBeforeClaim = paired.balanceOf(CREATOR);
        vm.prank(CREATOR);
        core.claimCreatorIncome(address(token));
        assertEq(paired.balanceOf(CREATOR), creatorBeforeClaim + pairedRevenue);

        uint256 devBefore = paired.balanceOf(DEV);
        vm.prank(DEV);
        uint256 devClaimed = core.claimDevIncome(address(token));
        assertGt(devClaimed, 0);
        assertEq(paired.balanceOf(DEV), devBefore + devClaimed);

        uint256 platformPairedBefore = paired.balanceOf(PLATFORM);
        vm.prank(PLATFORM);
        uint256 platformClaimed = core.claimPlatformIncome(address(token));
        assertGt(platformClaimed, 0);
        assertEq(paired.balanceOf(PLATFORM), platformPairedBefore + platformClaimed);

        uint256 platformNativeBefore = PLATFORM.balance;
        vm.prank(PLATFORM);
        assertEq(factory.claimNativePlatformFees(), ISSUANCE_FEE);
        assertEq(PLATFORM.balance, platformNativeBefore + ISSUANCE_FEE);

        uint256 supplyBeforeBuyback = token.totalSupply();
        vm.prank(BUYBACK_CALLER);
        (uint256 buybackSpent, uint256 buybackBurned) = core.executeBuyback(address(token));
        assertGt(buybackSpent, 0);
        assertGt(buybackBurned, 0);
        assertEq(token.totalSupply(), supplyBeforeBuyback - buybackBurned);

        uint256 creatorBeforeExit = paired.balanceOf(CREATOR);
        vm.prank(CREATOR);
        decreaseLiquidity(lpTokenId, lpPosition, lpLiquidity, bytes(""));
        assertEq(lpm.getPositionLiquidity(lpTokenId), 0);
        assertGe(paired.balanceOf(CREATOR), creatorBeforeExit);
        vm.prank(CREATOR);
        burn(lpTokenId, lpPosition, bytes(""));

        assertTrue(factory.isCookToken(address(token)));
        assertLe(core.pairedAssetLiability(address(paired)), paired.balanceOf(address(core)));
        assertEq(paired.balanceOf(core.swapExecutor()), 0);
        assertEq(token.balanceOf(core.swapExecutor()), 0);
    }

    function _deploy() private {
        string memory rpcUrl = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) {
            vm.skip(true, "SEPOLIA_RPC_URL is not configured");
        }
        NetworkConfig.Deployment memory network = NetworkConfig.deployment(11_155_111);
        vm.createSelectFork(rpcUrl, network.forkBlock);
        assertEq(block.chainid, 11_155_111);
        assertEq(block.number, network.forkBlock);
        assertEq(network.poolManager.codehash, network.poolManagerRuntimeHash);
        assertEq(network.positionManager.codehash, network.positionManagerRuntimeHash);

        lifecycleStart = uint40(block.timestamp);
        _deadline = type(uint256).max;
        manager = IPoolManager(network.poolManager);
        lpm = IPositionManager(network.positionManager);
        permit2 = IAllowanceTransfer(network.permit2);

        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);

        CookCreate2Factory create2Factory = new CookCreate2Factory();
        (bytes32 salt, address sequenceAddress) = _mineSequenceAddress(create2Factory);
        CookSequenceDeployer sequence =
            CookSequenceDeployer(create2Factory.deploy(salt, address(this)));
        address expectedExecutor = vm.computeCreateAddress(sequenceAddress, 1);
        address expectedCore = vm.computeCreateAddress(sequenceAddress, 2);
        address expectedFactory = vm.computeCreateAddress(sequenceAddress, 3);

        sequence.deploy(
            abi.encodePacked(
                type(CookSwapExecutor).creationCode, abi.encode(expectedCore, address(manager))
            ),
            expectedExecutor
        );
        sequence.deploy(
            abi.encodePacked(
                type(CookCore).creationCode,
                abi.encode(expectedFactory, address(manager), expectedExecutor, PLATFORM)
            ),
            expectedCore
        );
        sequence.deploy(
            abi.encodePacked(
                type(CookFactory).creationCode,
                abi.encode(expectedCore, address(registry), ISSUANCE_FEE, PLATFORM)
            ),
            expectedFactory
        );

        core = CookCore(expectedCore);
        factory = CookFactory(expectedFactory);
        assertEq(uint160(address(core)) & 0x3fff, EXPECTED_HOOK_FLAGS);
        assertEq(core.factory(), address(factory));
        assertEq(factory.core(), address(core));
    }

    function _create() private {
        vm.deal(CREATOR, 1 ether);
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: address(paired),
            name: "COOK Full Lifecycle",
            symbol: "COOKE2E",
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
        token = CookToken(tokenAddress);
        cookKey = _poolKey();
        assertTrue(factory.isCookToken(tokenAddress));
    }

    function _fundAndApproveActors() private {
        paired.mint(FIRST_BUYER, 100 ether);
        paired.mint(CREATOR, 100 ether);
        address executor = core.swapExecutor();

        vm.startPrank(FIRST_BUYER);
        paired.approve(executor, type(uint256).max);
        token.approve(executor, type(uint256).max);
        vm.stopPrank();

        vm.startPrank(CREATOR);
        paired.approve(executor, type(uint256).max);
        token.approve(executor, type(uint256).max);
        paired.approve(address(permit2), type(uint256).max);
        token.approve(address(permit2), type(uint256).max);
        permit2.approve(address(paired), address(lpm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token), address(lpm), type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    function _trade(address actor, bool buyMeme, uint128 grossAmountIn)
        private
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = buyMeme
            ? !core.market(address(token)).memeIsToken0
            : core.market(address(token)).memeIsToken0;
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: grossAmountIn,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: actor,
            buyMeme: buyMeme
        });
        vm.prank(actor);
        result = core.exactInput(params);
    }

    function _addExternalLiquidity() private {
        PoolKey memory key = cookKey;
        lpPosition = PositionConfig({
            poolKey: key,
            tickLower: TickMath.minUsableTick(60),
            tickUpper: TickMath.maxUsableTick(60)
        });
        (uint160 sqrtPriceX96,,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        address asset0 = Currency.unwrap(key.currency0);
        address asset1 = Currency.unwrap(key.currency1);
        lpLiquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(lpPosition.tickLower),
            TickMath.getSqrtPriceAtTick(lpPosition.tickUpper),
            IERC20(asset0).balanceOf(CREATOR) / 4,
            IERC20(asset1).balanceOf(CREATOR) / 4
        );
        assertGt(lpLiquidity, 0);
        lpTokenId = lpm.nextTokenId();
        vm.prank(CREATOR);
        mint(lpPosition, lpLiquidity, CREATOR, bytes(""));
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
            hooks: IHooks(address(core))
        });
    }

    function _mineSequenceAddress(CookCreate2Factory create2Factory)
        private
        returns (bytes32 salt, address sequenceAddress)
    {
        bytes32 initCodeHash = create2Factory.sequenceInitCodeHash(address(this));
        for (uint256 candidate; candidate < 100_000; ++candidate) {
            salt = bytes32(candidate);
            sequenceAddress = vm.computeCreate2Address(salt, initCodeHash, address(create2Factory));
            address expectedCore = vm.computeCreateAddress(sequenceAddress, 2);
            if ((uint160(expectedCore) & 0x3fff) == EXPECTED_HOOK_FLAGS) {
                return (salt, sequenceAddress);
            }
        }
        fail();
    }
}
