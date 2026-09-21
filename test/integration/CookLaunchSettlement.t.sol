// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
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
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { CookTypes } from "../../src/types/CookTypes.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookLaunchSettlementTest is Deployers {
    using StateLibrary for IPoolManager;

    uint40 internal constant START = 7_200;
    address internal constant HOOK_ADDRESS = address(0x2fcc);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I08");

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;
    PoolKey internal cookKey;

    function setUp() external {
        vm.warp(START);
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 1 ether);
        token = _createMarket();
        cookKey = _poolKey();

        paired.mint(ALICE, 1_000 ether);
        vm.startPrank(ALICE);
        paired.approve(core.swapExecutor(), type(uint256).max);
        paired.approve(address(donateRouter), type(uint256).max);
        token.approve(core.swapExecutor(), type(uint256).max);
        token.approve(address(donateRouter), type(uint256).max);
        vm.stopPrank();
        vm.warp(START + 1);
        _buy(ALICE, 20 ether);
    }

    function test_zeroIntegerFeesDoNotAdvanceLaunchPositionSnapshot() external {
        (int24 lower, int24 upper, bytes32 salt, uint128 launchLiquidity,) =
            core.launchPosition(address(token));
        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        (uint128 liquidityBefore, uint256 last0Before, uint256 last1Before) =
            manager.getPositionInfo(poolId, address(core), lower, upper, salt);
        assertEq(liquidityBefore, launchLiquidity);

        _donate(1, 1);
        (uint256 current0, uint256 current1) = manager.getFeeGrowthInside(poolId, lower, upper);
        assertTrue(current0 != last0Before || current1 != last1Before);

        vm.prank(BOB);
        (uint256 pairedRevenue, uint256 memeBurned) = core.settleLaunchPosition(address(token));
        assertEq(pairedRevenue, 0);
        assertEq(memeBurned, 0);

        (uint128 liquidityAfter, uint256 last0After, uint256 last1After) =
            manager.getPositionInfo(poolId, address(core), lower, upper, salt);
        assertEq(liquidityAfter, launchLiquidity);
        assertEq(last0After, last0Before);
        assertEq(last1After, last1Before);
        assertEq(core.accounting(address(token)).cumulativeLaunchRevenue, 0);
    }

    function test_positivePairedAndMemeFeesRecycleOnlyActualRevenueAndBurnMeme() external {
        _donate(60 ether, 12 ether);
        ICookCore.AccountingView memory beforeAccounting = core.accounting(address(token));
        uint256 liabilityBefore = core.pairedAssetLiability(address(paired));
        uint256 pairedBalanceBefore = paired.balanceOf(address(core));
        uint256 coreMemeBefore = token.balanceOf(address(core));
        uint256 supplyBefore = token.totalSupply();
        (int24 lower, int24 upper, bytes32 salt, uint128 launchLiquidity,) =
            core.launchPosition(address(token));

        vm.prank(BOB);
        uint256 gasBefore = gasleft();
        (uint256 pairedRevenue, uint256 memeBurned) = core.settleLaunchPosition(address(token));
        uint256 gasUsed = gasBefore - gasleft();

        emit log_named_uint("launch settlement gas", gasUsed);
        assertLe(gasUsed, 650_000);
        assertGt(pairedRevenue, 0);
        assertGt(memeBurned, 0);
        assertEq(paired.balanceOf(address(core)), pairedBalanceBefore + pairedRevenue);
        assertEq(core.pairedAssetLiability(address(paired)), liabilityBefore + pairedRevenue);
        assertEq(token.balanceOf(address(core)), coreMemeBefore);
        assertEq(token.totalSupply(), supplyBefore - memeBurned);
        (uint128 liquidityAfter,,) = manager.getPositionInfo(
            PoolId.wrap(core.market(address(token)).poolId), address(core), lower, upper, salt
        );
        assertEq(liquidityAfter, launchLiquidity);

        CookTypes.PurposeAmounts memory expected =
            CookRewardMath.launchEntitlements(pairedRevenue, 30, 20, 10);
        ICookCore.AccountingView memory afterAccounting = core.accounting(address(token));
        assertEq(afterAccounting.cumulativeLaunchRevenue, pairedRevenue);
        assertEq(
            afterAccounting.holderCollecting, beforeAccounting.holderCollecting + expected.holder
        );
        assertEq(afterAccounting.buybackBudget, beforeAccounting.buybackBudget + expected.buyback);
        assertEq(afterAccounting.devClaimable, beforeAccounting.devClaimable + expected.dev);
        assertEq(afterAccounting.launchSplitReserve, expected.reserve);
        assertEq(afterAccounting.lpCollecting, beforeAccounting.lpCollecting);
        assertEq(afterAccounting.platformClaimable, beforeAccounting.platformClaimable);
        assertEq(afterAccounting.tradeSplitReserve, beforeAccounting.tradeSplitReserve);
        assertEq(afterAccounting.cumulativeTradeFees, beforeAccounting.cumulativeTradeFees);

        _donate(2, 0);
        (uint256 secondRevenue, uint256 secondMemeBurned) =
            core.settleLaunchPosition(address(token));
        assertGt(secondRevenue, 0);
        assertEq(secondMemeBurned, 0);
        uint256 cumulativeRevenue = pairedRevenue + secondRevenue;
        CookTypes.PurposeAmounts memory cumulativeExpected =
            CookRewardMath.launchEntitlements(cumulativeRevenue, 30, 20, 10);
        afterAccounting = core.accounting(address(token));
        assertEq(afterAccounting.cumulativeLaunchRevenue, cumulativeRevenue);
        assertEq(
            afterAccounting.holderCollecting,
            beforeAccounting.holderCollecting + cumulativeExpected.holder
        );
        assertEq(
            afterAccounting.buybackBudget,
            beforeAccounting.buybackBudget + cumulativeExpected.buyback
        );
        assertEq(
            afterAccounting.devClaimable, beforeAccounting.devClaimable + cumulativeExpected.dev
        );
        assertEq(afterAccounting.launchSplitReserve, cumulativeExpected.reserve);

        (pairedRevenue, memeBurned) = core.settleLaunchPosition(address(token));
        assertEq(pairedRevenue, 0);
        assertEq(memeBurned, 0);
        assertEq(core.accounting(address(token)).cumulativeLaunchRevenue, cumulativeRevenue);
    }

    function test_settlementAdvancesDueLpDonationBeforeRecyclingLaunchShare() external {
        ICookCore.AccountingView memory beforeAccounting = core.accounting(address(token));
        assertGt(beforeAccounting.lpCollecting, 0);
        vm.warp(START + 5_400);

        (uint256 pairedRevenue, uint256 memeBurned) = core.settleLaunchPosition(address(token));
        assertGt(pairedRevenue, 0);
        assertEq(memeBurned, 0);

        ICookCore.AccountingView memory afterAccounting = core.accounting(address(token));
        CookTypes.PurposeAmounts memory expected =
            CookRewardMath.launchEntitlements(pairedRevenue, 30, 20, 10);
        assertEq(afterAccounting.cumulativeLaunchRevenue, pairedRevenue);
        assertEq(afterAccounting.platformClaimable, beforeAccounting.platformClaimable);
        assertEq(afterAccounting.holderCollecting, expected.holder);
        assertEq(afterAccounting.buybackBudget, beforeAccounting.buybackBudget + expected.buyback);
        assertEq(afterAccounting.devClaimable, beforeAccounting.devClaimable + expected.dev);
        assertEq(afterAccounting.launchSplitReserve, expected.reserve);
    }

    function test_launchHolderShareRedirectsToBuybackWhenNoEligibleHolderExists() external {
        _sell(ALICE, uint128(token.balanceOf(ALICE)));
        assertEq(token.eligibleSupply(), 0);
        _donate(60 ether, 0);
        ICookCore.AccountingView memory beforeAccounting = core.accounting(address(token));

        (uint256 pairedRevenue, uint256 memeBurned) = core.settleLaunchPosition(address(token));
        assertGt(pairedRevenue, 0);
        assertEq(memeBurned, 0);

        CookTypes.PurposeAmounts memory expected =
            CookRewardMath.launchEntitlements(pairedRevenue, 30, 20, 10);
        ICookCore.AccountingView memory afterAccounting = core.accounting(address(token));
        assertEq(afterAccounting.holderCollecting, beforeAccounting.holderCollecting);
        assertEq(
            afterAccounting.buybackBudget,
            beforeAccounting.buybackBudget + expected.holder + expected.buyback
        );
        assertEq(afterAccounting.devClaimable, beforeAccounting.devClaimable + expected.dev);
    }

    function test_positiveSettlementWorksForBothTokenOrderings() external {
        MockSPCX implementation = new MockSPCX("Ordering SPCX", "ORDER", 18);
        address[2] memory assets = [address(0x10000), address(type(uint160).max - 1)];
        for (uint256 index; index < assets.length; ++index) {
            address pairedAsset = assets[index];
            vm.etch(pairedAsset, address(implementation).code);
            registry.setRegistered(pairedAsset, true);
            CookToken marketToken =
                _createMarket(pairedAsset, string.concat("COOKO", vm.toString(index)));
            assertEq(core.market(address(marketToken)).memeIsToken0, index == 1);
            MockSPCX(pairedAsset).mint(ALICE, 100 ether);
            vm.startPrank(ALICE);
            MockSPCX(pairedAsset).approve(core.swapExecutor(), type(uint256).max);
            MockSPCX(pairedAsset).approve(address(donateRouter), type(uint256).max);
            marketToken.approve(address(donateRouter), type(uint256).max);
            vm.stopPrank();
            _buyMarket(marketToken, pairedAsset, ALICE, 20 ether);

            PoolKey memory key = _poolKeyFor(address(marketToken), pairedAsset);
            bool memeIsToken0 = core.market(address(marketToken)).memeIsToken0;
            vm.prank(ALICE);
            donateRouter.donate(
                key, memeIsToken0 ? 3 ether : 5 ether, memeIsToken0 ? 5 ether : 3 ether, ZERO_BYTES
            );
            uint256 supplyBefore = marketToken.totalSupply();
            (uint256 pairedRevenue, uint256 memeBurned) =
                core.settleLaunchPosition(address(marketToken));
            assertGt(pairedRevenue, 0);
            assertGt(memeBurned, 0);
            assertEq(marketToken.totalSupply(), supplyBefore - memeBurned);
            assertEq(core.accounting(address(marketToken)).cumulativeLaunchRevenue, pairedRevenue);
        }
    }

    function _donate(uint256 pairedAmount, uint256 memeAmount) private {
        bool memeIsToken0 = core.market(address(token)).memeIsToken0;
        vm.prank(ALICE);
        donateRouter.donate(
            cookKey,
            memeIsToken0 ? memeAmount : pairedAmount,
            memeIsToken0 ? pairedAmount : memeAmount,
            ZERO_BYTES
        );
    }

    function _buy(address recipient, uint128 gross)
        private
        returns (ICookCore.SwapPreview memory result)
    {
        result = _buyMarket(token, address(paired), recipient, gross);
    }

    function _buyMarket(
        CookToken marketToken,
        address pairedAsset,
        address recipient,
        uint128 gross
    ) private returns (ICookCore.SwapPreview memory result) {
        bool zeroForOne = pairedAsset < address(marketToken);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(marketToken),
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

    function _sell(address sender, uint128 gross)
        private
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = address(token) < address(paired);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: gross,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: sender,
            buyMeme: false
        });
        vm.prank(sender);
        result = core.exactInput(params);
    }

    function _createMarket() private returns (CookToken marketToken) {
        marketToken = _createMarket(address(paired), "COOKL");
    }

    function _createMarket(address pairedAsset, string memory symbol)
        private
        returns (CookToken marketToken)
    {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: pairedAsset,
            name: "COOK Launch Market",
            symbol: symbol,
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
        CookSwapExecutor executor = new CookSwapExecutor(HOOK_ADDRESS, manager);
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor), PLATFORM);
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCore(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM
        );
        assertEq(address(deployedFactory), predictedFactory);
    }

    function _poolKey() private view returns (PoolKey memory key) {
        key = _poolKeyFor(address(token), address(paired));
    }

    function _poolKeyFor(address marketToken, address pairedAsset)
        private
        pure
        returns (PoolKey memory key)
    {
        (address asset0, address asset1) =
            marketToken < pairedAsset ? (marketToken, pairedAsset) : (pairedAsset, marketToken);
        key = PoolKey({
            currency0: Currency.wrap(asset0),
            currency1: Currency.wrap(asset1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(HOOK_ADDRESS)
        });
    }
}
