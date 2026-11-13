// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { CookAssetRegistry } from "../../src/CookAssetRegistry.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookQuickTradeRouter } from "../../src/CookQuickTradeRouter.sol";
import { CookStoveGateway } from "../../src/CookStoveGateway.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { IStoveRouter } from "../../src/interfaces/IStoveRouter.sol";
import { MockERC20 } from "../gateway/mocks/MockERC20.sol";
import { MockStoveRouter } from "../gateway/mocks/MockStoveRouter.sol";

abstract contract QuickTradeFixture is Deployers {
    address internal constant CORE = address(0x2fcc);
    address internal constant TRADER = address(0xA11CE);
    uint256 private constant SIGNER = 0x1234;
    bytes32 internal constant BUY = keccak256("8701f1de-70f2-4962-81d1-c4a557e1fe15");
    bytes32 internal constant SELL = keccak256("c17d1565-229a-4153-97c4-83dc55969014");

    CookCore internal core;
    CookAssetRegistry internal registry;
    MockERC20 internal usdt;
    MockERC20 internal stock;
    CookToken internal meme;
    MockStoveRouter internal stove;
    CookStoveGateway internal gateway;
    CookQuickTradeRouter internal router;

    function setUp() public virtual {
        deployFreshManagerAndRouters();
        registry = new CookAssetRegistry();
        usdt = new MockERC20("USDT", 18);
        stock = new MockERC20("Stock", 18);
        stove = new MockStoveRouter(vm.addr(SIGNER));
        gateway = new CookStoveGateway(address(stove), address(usdt), address(this));
        stove.setWhitelist(address(gateway), true, true);
        bytes32 salt = keccak256("quick-trade-test");
        bytes memory init = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(CORE, address(registry), uint256(0), address(this), address(this))
        );
        address factoryAddress = vm.computeCreate2Address(salt, keccak256(init), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(CORE, manager);
        CookCore implementation = new CookCore(factoryAddress, address(manager), address(executor));
        vm.etch(CORE, address(implementation).code);
        core = CookCore(CORE);
        new CookFactory{ salt: salt }(CORE, address(registry), 0, address(this), address(this));
        registry.registerAssets(_stocks());
        meme = _createMarket(200);
        uint16[] memory policy = new uint16[](2);
        policy[1] = 3;
        router =
            new CookQuickTradeRouter(CORE, address(gateway), address(usdt), address(this), policy);
        usdt.mint(TRADER, 1000 ether);
        vm.prank(TRADER);
        usdt.approve(address(router), 1000 ether);
    }

    function _createMarket(uint16 fee) internal returns (CookToken) {
        (address token,) = CookFactory(core.factory())
            .createMarket(
                ICookFactory.CreateMarketParams({
                    pairedAsset: address(stock),
                    name: "Quick Trade",
                    symbol: "QUICK",
                    initialSupply: 21_000_000 ether,
                    initialFdv: 100 ether,
                    tradeFeeBps: fee,
                    holderWeight: 30,
                    buybackWeight: 20,
                    devWeight: 10,
                    devRecipient: address(this),
                    minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
                    maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
                    maximumTail: 1e12
                })
            );
        return CookToken(token);
    }

    function _buyParams(uint128 minimum)
        internal
        view
        returns (CookQuickTradeRouter.BuyParams memory)
    {
        return CookQuickTradeRouter.BuyParams(
            BUY, address(meme), 100 ether, minimum, uint40(vm.getBlockTimestamp() + 1 minutes)
        );
    }

    function _sellParams(uint128 amount, uint256 minimum)
        internal
        view
        returns (CookQuickTradeRouter.SellParams memory)
    {
        return CookQuickTradeRouter.SellParams(
            SELL, address(meme), amount, minimum, uint40(vm.getBlockTimestamp() + 1 minutes)
        );
    }

    function _quote(uint256 id, bool buy, uint16 exchange, uint256 amount, uint256 out)
        internal
        view
        returns (IStoveRouter.Quote memory)
    {
        return IStoveRouter.Quote(
            bytes32(id),
            "STOCKs",
            exchange,
            buy,
            block.chainid,
            buy ? "stablecoin_in" : "stocktoken_in",
            amount,
            amount,
            out,
            1 ether,
            address(stock),
            address(usdt),
            10 ether,
            vm.getBlockTimestamp() + 1 minutes
        );
    }

    function _sign(IStoveRouter.Quote memory q) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER, stove.getQuoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    function _previewSell(uint128 amount) internal returns (ICookCore.SwapPreview memory) {
        bool zeroForOne = core.market(address(meme)).memeIsToken0;
        return core.previewExactInput(
            ICookCore.ExactInputParams(
                address(meme),
                amount,
                0,
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1,
                uint40(vm.getBlockTimestamp() + 1 minutes),
                address(router),
                false
            )
        );
    }

    function _stocks() internal view returns (address[] memory assets) {
        assets = new address[](1);
        assets[0] = address(stock);
    }

    function _assertInternalAllowances() internal view {
        assertEq(usdt.allowance(address(router), address(gateway)), 0);
        assertEq(stock.allowance(address(router), address(gateway)), 0);
        assertEq(stock.allowance(address(router), core.swapExecutor()), 0);
        assertEq(meme.allowance(address(router), core.swapExecutor()), 0);
        assertEq(usdt.allowance(address(gateway), address(stove)), 0);
        assertEq(stock.allowance(address(gateway), address(stove)), 0);
    }
}

contract CookQuickTradeRouterTest is QuickTradeFixture {
    function test_buyAndSellUseRealCookAndLeavePreexistingBalances() external {
        usdt.mint(address(router), 13 ether);
        stock.mint(address(router), 17 ether);
        uint256 bought = _buy(0);
        vm.prank(TRADER);
        meme.transfer(address(router), 100);
        uint256 sellAmount = bought / 2;
        ICookCore.SwapPreview memory preview = _previewSell(uint128(sellAmount));
        uint256 redeem = preview.amountOut * 99 / 100;
        IStoveRouter.Quote memory q = _quote(2, false, 3, redeem, 40 ether);
        CookQuickTradeRouter.SellParams memory params = _sellParams(uint128(sellAmount), 40 ether);
        bytes memory sig = _sign(q);
        vm.startPrank(TRADER);
        meme.approve(address(router), sellAmount);
        (uint256 received, uint256 refunded) = router.sell(params, q, sig);
        vm.stopPrank();
        assertEq(received, 40 ether);
        assertEq(refunded, preview.amountOut - redeem);
        assertEq(stock.balanceOf(TRADER), refunded);
        assertEq(meme.balanceOf(TRADER), bought - 100 - sellAmount);
        assertEq(usdt.balanceOf(TRADER), 945 ether);
        assertEq(usdt.balanceOf(address(router)), 13 ether);
        assertEq(stock.balanceOf(address(router)), 17 ether);
        assertEq(meme.balanceOf(address(router)), 100);
        assertEq(usdt.allowance(address(router), address(gateway)), 0);
        assertEq(stock.allowance(address(router), address(gateway)), 0);
        assertEq(stock.allowance(address(router), core.swapExecutor()), 0);
        assertEq(meme.allowance(address(router), core.swapExecutor()), 0);
        assertEq(stove.lastCaller(), address(gateway));
        assertEq(stove.lastRecipient(), address(router));
        assertTrue(router.operationExecuted(TRADER, BUY));
        assertTrue(router.operationExecuted(TRADER, SELL));
    }

    function test_partialCookBuyRollsBackStoveAndAllBalances() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 1e26);
        bytes memory sig = _sign(q);
        vm.expectRevert(CookQuickTradeRouter.PartialFill.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        _assertNoBuy(q.quoteId);
    }

    function test_failedCookMinimumRollsBackFirstLeg() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.expectPartialRevert(ICookCore.InsufficientOutput.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(type(uint128).max), q, sig);
        _assertNoBuy(q.quoteId);
    }

    function test_redeemFailureRollsBackCookAndLeavesOperationReusable() external {
        uint256 bought = _buy(0);
        uint128 amount = uint128(bought / 2);
        uint256 available = _previewSell(amount).amountOut;
        IStoveRouter.Quote memory q = _quote(2, false, 0, available + 1, 30 ether);
        CookQuickTradeRouter.SellParams memory params = _sellParams(amount, 30 ether);
        bytes memory sig = _sign(q);
        vm.prank(TRADER);
        meme.approve(address(router), amount);
        ICookCore.AccountingView memory beforeSwap = core.accounting(address(meme));
        vm.expectPartialRevert(CookQuickTradeRouter.InsufficientStock.selector);
        vm.prank(TRADER);
        router.sell(params, q, sig);
        q.amountIn = available;
        q.amountInUsed = available;
        sig = _sign(q);
        stove.setExecuteFailure(true);
        vm.expectRevert(MockStoveRouter.RouterFailure.selector);
        vm.prank(TRADER);
        router.sell(params, q, sig);
        assertEq(meme.balanceOf(TRADER), bought);
        assertEq(meme.allowance(TRADER, address(router)), amount);
        assertEq(core.accounting(address(meme)).cumulativeTradeFees, beforeSwap.cumulativeTradeFees);
        assertFalse(stove.isQuoteUsed(q.quoteId));
        assertFalse(router.operationExecuted(TRADER, SELL));
        stove.setExecuteFailure(false);
        vm.prank(TRADER);
        router.sell(params, q, sig);
        assertTrue(router.operationExecuted(TRADER, SELL));
    }

    function test_revocationPolicyPriorityAndSignatureTampering() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        q.exchange = 3;
        vm.expectRevert(MockStoveRouter.InvalidSignature.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        q.exchange = 0;
        registry.unregisterAssets(_stocks());
        vm.expectPartialRevert(CookQuickTradeRouter.StockNotRegistered.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        router.setAllowedExchanges(new uint16[](0));
        vm.expectRevert(abi.encodeWithSelector(CookQuickTradeRouter.ExchangeNotAllowed.selector, 0));
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        assertEq(router.allowedExchanges().length, 0);
        assertFalse(router.isExchangeAllowed(0));
        _assertNoBuy(q.quoteId);
    }

    function test_registeredHongKongStillRejectedAndOnlyOwnerCanChangePolicy() external {
        IStoveRouter.Quote memory q = _quote(1, true, 1, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.expectRevert(abi.encodeWithSelector(CookQuickTradeRouter.ExchangeNotAllowed.selector, 1));
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        uint16[] memory duplicate = new uint16[](2);
        vm.expectRevert(CookQuickTradeRouter.InvalidExchangeList.selector);
        router.setAllowedExchanges(duplicate);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", TRADER));
        vm.prank(TRADER);
        router.setAllowedExchanges(duplicate);
        assertTrue(router.isExchangeAllowed(0));
        assertTrue(router.isExchangeAllowed(3));
    }

    function test_replayRejectedAndBudgetIncludesStoveFee() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 100 ether + 1, 10 ether);
        bytes memory sig = _sign(q);
        vm.expectRevert(CookQuickTradeRouter.BudgetExceeded.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        _buy(0);
        q = _quote(2, true, 0, 94 ether, 10 ether);
        sig = _sign(q);
        CookQuickTradeRouter.BuyParams memory p = _buyParams(1);
        vm.expectRevert(CookQuickTradeRouter.OperationAlreadyExecuted.selector);
        vm.prank(TRADER);
        router.buy(p, q, sig);
        p.operationId = SELL;
        q.quoteId = bytes32(uint256(1));
        sig = _sign(q);
        vm.expectRevert(MockStoveRouter.QuoteAlreadyUsed.selector);
        vm.prank(TRADER);
        router.buy(p, q, sig);
        assertFalse(router.operationExecuted(TRADER, SELL));
    }

    function test_qaThreeUsdtBudgetCoversInclusiveFeeAndRefundsRounding() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 3 ether, 2_090_696_401_015_481);
        q.amountInUsed = 2_999_999_999_999_999_655;
        q.feeAmount = 2_031_093_279_839_518_484;
        CookQuickTradeRouter.BuyParams memory params = _buyParams(1);
        params.maxUsdtIn = q.amountIn;
        bytes memory sig = _sign(q);
        stove.configureSettlement(true, q.amountIn + 1, false, 0);
        vm.prank(TRADER);
        (bool ok,) = address(router).call(abi.encodeCall(router.buy, (params, q, sig)));
        assertFalse(ok);
        _assertNoBuy(q.quoteId);

        stove.configureSettlement(false, 0, false, 0);
        vm.prank(TRADER);
        (uint256 spent, uint256 received) = router.buy(params, q, sig);
        assertEq(spent, q.amountInUsed);
        assertEq(q.amountIn - spent, 345);
        assertEq(usdt.balanceOf(TRADER), 1000 ether - spent);
        assertEq(meme.balanceOf(TRADER), received);
        assertTrue(stove.isQuoteUsed(q.quoteId));
        assertTrue(router.operationExecuted(TRADER, BUY));
        assertEq(usdt.allowance(address(router), address(gateway)), 0);
        assertEq(usdt.allowance(address(gateway), address(stove)), 0);
    }

    function test_ownerCallbackCannotChangePolicyDuringTrade() external {
        router.transferOwnership(address(stove));
        stove.setCallback(
            address(router), abi.encodeCall(router.setAllowedExchanges, (new uint16[](0))), false
        );
        _buy(0);
        assertTrue(stove.callbackAttempted());
        assertFalse(stove.callbackSucceeded());
        assertTrue(router.isExchangeAllowed(0));
    }

    function test_taxedFundingAndSilentApprovalRevert() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        usdt.setTaxes(address(router), 1, 0, 0);
        vm.expectPartialRevert(CookQuickTradeRouter.BalanceMismatch.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        usdt.setTaxes(address(router), 0, 0, 0);
        usdt.setApprovalFailure(0, true);
        vm.expectPartialRevert(CookQuickTradeRouter.AllowanceMismatch.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        _assertNoBuy(q.quoteId);
    }

    function test_feeTransferCannotConsumeCorePreexistingSurplus() external {
        stock.mint(CORE, 1 ether);
        stock.setTaxes(CORE, 1, 0, 0);
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.expectRevert(
            abi.encodeWithSelector(CookQuickTradeRouter.BalanceMismatch.selector, address(stock))
        );
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        assertEq(stock.balanceOf(CORE), 1 ether);
        assertEq(core.pairedAssetLiability(address(stock)), 0);
        _assertNoBuy(q.quoteId);
    }

    function test_sellPreservesVestedHolderIncomeWithRealCookToken() external {
        uint256 bought = _buy(0);
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        uint256 vested = core.pendingHolderDividends(address(meme), TRADER);
        assertGt(vested, 0);
        uint128 amount = uint128(bought / 2);
        uint256 available = _previewSell(amount).amountOut;
        IStoveRouter.Quote memory q = _quote(2, false, 0, available, 30 ether);
        bytes memory sig = _sign(q);
        vm.startPrank(TRADER);
        meme.approve(address(router), amount);
        router.sell(_sellParams(amount, 30 ether), q, sig);
        vm.stopPrank();
        assertEq(core.pendingHolderDividends(address(meme), TRADER), vested);
        assertEq(core.pendingHolderDividends(address(meme), address(router)), 0);
        assertEq(meme.eligibleSupply(), bought - amount);
    }

    function testFuzz_fundsAndDividendsAcrossFeesAndPoolOrdering(
        uint8 feeIndex,
        bool highStock,
        uint80 stockSeed,
        uint80 budgetSeed,
        uint32 timeSeed
    ) external {
        uint16 fee = 100 * (uint16(feeIndex % 3) + 1);
        address fixedStock = highStock ? address(type(uint160).max - 1) : address(0x10000);
        vm.etch(fixedStock, address(stock).code);
        stock = MockERC20(fixedStock);
        registry.registerAssets(_stocks());
        meme = _createMarket(fee);
        assertEq(core.market(address(meme)).memeIsToken0, highStock);
        stock.mint(CORE, 77 ether);
        stock.mint(address(router), 17 ether);
        usdt.mint(address(router), 13 ether);
        uint256 budget = bound(uint256(budgetSeed), 3 ether, 100 ether);
        uint256 shares = bound(uint256(stockSeed), 1e14, 100 ether);
        IStoveRouter.Quote memory q = _quote(1, true, 0, budget, shares);
        q.amountInUsed -= stockSeed % 1000;
        q.feeAmount = feeIndex % 2 == 0 ? 0 : q.amountInUsed / 100;
        CookQuickTradeRouter.BuyParams memory p = _buyParams(1);
        p.maxUsdtIn = budget;
        bytes memory sig = _sign(q);
        vm.prank(TRADER);
        (uint256 spent, uint256 bought) = router.buy(p, q, sig);
        assertEq(spent, q.amountInUsed);
        assertLe(spent, budget);
        assertEq(usdt.balanceOf(TRADER), 1000 ether - spent);
        uint256 donated = bought / 10;
        vm.prank(TRADER);
        meme.transfer(address(router), donated);
        vm.warp(vm.getBlockTimestamp() + bound(uint256(timeSeed), 1 hours, 6 hours));
        uint256 userVested = core.pendingHolderDividends(address(meme), TRADER);
        uint256 routerVested = core.pendingHolderDividends(address(meme), address(router));
        assertGt(userVested, 0);
        assertGt(routerVested, 0);
        uint128 amount = uint128((bought - donated) / 2);
        uint256 available = _previewSell(amount).amountOut;
        uint256 redeem = available * 99 / 100;
        q = _quote(2, false, 3, redeem, 30 ether);
        sig = _sign(q);
        vm.startPrank(TRADER);
        meme.approve(address(router), amount);
        (, uint256 refund) = router.sell(_sellParams(amount, 30 ether), q, sig);
        vm.stopPrank();
        assertEq(refund, available - redeem);
        assertEq(stock.balanceOf(TRADER), refund);
        assertEq(core.pendingHolderDividends(address(meme), TRADER), userVested);
        assertEq(core.pendingHolderDividends(address(meme), address(router)), routerVested);
        assertEq(stock.balanceOf(CORE) - core.pairedAssetLiability(address(stock)), 77 ether);
        assertEq(meme.balanceOf(address(router)), donated);
        assertEq(stock.balanceOf(address(router)), 17 ether);
        assertEq(usdt.balanceOf(address(router)), 13 ether);
        _assertInternalAllowances();
    }

    function test_twoMarketsWithSameStockPreserveCoreSurplusAndOtherMarket() external {
        stock.mint(CORE, 77 ether);
        _buy(0);
        CookToken first = meme;
        uint256 firstFees = core.accounting(address(first)).cumulativeTradeFees;
        meme = _createMarket(300);
        CookQuickTradeRouter.BuyParams memory p = _buyParams(1);
        p.operationId = SELL;
        IStoveRouter.Quote memory q = _quote(2, true, 3, 90 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.prank(TRADER);
        router.buy(p, q, sig);
        assertEq(core.accounting(address(first)).cumulativeTradeFees, firstFees);
        assertGt(core.accounting(address(meme)).cumulativeTradeFees, 0);
        assertEq(stock.balanceOf(CORE) - core.pairedAssetLiability(address(stock)), 77 ether);
    }

    function test_registryRevocationDuringStoveExecutionRollsBack() external {
        registry.transferAdmin(address(stove));
        stove.setCallback(
            address(registry), abi.encodeCall(registry.unregisterAssets, (_stocks())), true
        );
        IStoveRouter.Quote memory q = _quote(1, true, 0, 94 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.expectRevert(
            abi.encodeWithSelector(CookQuickTradeRouter.StockNotRegistered.selector, address(stock))
        );
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        assertTrue(registry.isRegistered(address(stock)));
        _assertNoBuy(q.quoteId);
    }

    function test_budgetBoundsRejectSignedDebitAboveCapAndFeeAboveDebit() external {
        IStoveRouter.Quote memory q = _quote(1, true, 0, 100 ether, 10 ether);
        q.amountInUsed += 1;
        bytes memory sig = _sign(q);
        vm.expectRevert(CookQuickTradeRouter.BudgetExceeded.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        q.amountInUsed = q.amountIn;
        q.feeAmount = q.amountInUsed + 1;
        sig = _sign(q);
        vm.expectRevert(CookQuickTradeRouter.InvalidQuote.selector);
        vm.prank(TRADER);
        router.buy(_buyParams(1), q, sig);
        _assertNoBuy(q.quoteId);
    }

    function _buy(uint16 exchange) private returns (uint256 received) {
        IStoveRouter.Quote memory q = _quote(1, true, exchange, 95 ether, 10 ether);
        bytes memory sig = _sign(q);
        vm.prank(TRADER);
        (uint256 spent, uint256 out) = router.buy(_buyParams(1), q, sig);
        assertEq(spent, 95 ether);
        assertGt(out, 0);
        return out;
    }

    function _assertNoBuy(bytes32 quoteId) private view {
        assertFalse(stove.isQuoteUsed(quoteId));
        assertFalse(router.operationExecuted(TRADER, BUY));
        assertEq(usdt.balanceOf(TRADER), 1000 ether);
        assertEq(usdt.allowance(TRADER, address(router)), 1000 ether);
        assertEq(usdt.allowance(address(router), address(gateway)), 0);
        assertEq(core.accounting(address(meme)).cumulativeTradeFees, 0);
    }
}
