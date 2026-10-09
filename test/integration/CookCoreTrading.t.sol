// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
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

contract CookCoreTradingTest is Deployers {
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant HOOK_ADDRESS = address(EXPECTED_HOOK_FLAGS);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant TRADER = address(0xA11CE);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I05");

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;

    function setUp() external {
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 100 ether);
        token = _createMarket(address(paired), 200, "COOKM");
        paired.mint(TRADER, 10_000 ether);
        address executor = core.swapExecutor();
        vm.prank(TRADER);
        paired.approve(executor, type(uint256).max);
    }

    function test_previewLeavesNoStateAndFirstBuyMatchesImmediateExecution() external {
        ICookCore.ExactInputParams memory params =
            _swapParams(address(token), true, 1 ether, _wideLimit(address(token), true), TRADER);
        ICookCore.AccountingView memory beforeAccounting = core.accounting(address(token));
        uint256 traderPairedBefore = paired.balanceOf(TRADER);
        uint256 managerMemeBefore = token.balanceOf(address(manager));
        (uint160 priceBefore,,,) = manager.getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        ICookCore.ObservationView memory observationBefore = core.observation(address(token));

        vm.prank(TRADER);
        ICookCore.SwapPreview memory preview = core.previewExactInput(params);

        assertGt(preview.actualAmountIn, 0);
        assertGt(preview.amountOut, 0);
        assertGt(preview.cookFee, 0);
        assertEq(paired.balanceOf(TRADER), traderPairedBefore);
        assertEq(token.balanceOf(address(manager)), managerMemeBefore);
        assertEq(
            core.accounting(address(token)).cumulativeTradeFees,
            beforeAccounting.cumulativeTradeFees
        );
        (uint160 priceAfterPreview,,,) =
            manager.getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        assertEq(priceAfterPreview, priceBefore);
        assertEq(
            keccak256(abi.encode(core.observation(address(token)))),
            keccak256(abi.encode(observationBefore))
        );
        params.minimumAmountOut = preview.amountOut;
        vm.prank(TRADER);
        ICookCore.SwapPreview memory result = core.exactInput(params);

        _assertSameSwap(preview, result);
        assertEq(traderPairedBefore - paired.balanceOf(TRADER), result.actualAmountIn);
        assertEq(token.balanceOf(TRADER), result.amountOut);
        assertEq(managerMemeBefore - token.balanceOf(address(manager)), result.amountOut);
        uint256 lpPaid = result.cookFee * 30 / 100;
        assertEq(paired.balanceOf(address(core)), result.cookFee - lpPaid);
        assertEq(core.pairedAssetLiability(address(paired)), result.cookFee - lpPaid);
        assertEq(core.accounting(address(token)).cumulativeTradeFees, result.cookFee);
    }

    function test_failedCreatorBuyCannotUndoTheEarlierMarketCreation() external {
        assertTrue(CREATOR != TRADER);
        assertTrue(factory.isCookToken(address(token)));
        assertEq(factory.nativeIssuanceFeesAccrued(), ISSUANCE_FEE);
        bytes32 poolId = factory.poolIdOf(address(token));
        uint256 supplyBefore = token.totalSupply();

        paired.mint(CREATOR, 1 ether);
        vm.prank(CREATOR);
        paired.approve(core.swapExecutor(), 1 ether);
        ICookCore.ExactInputParams memory params =
            _swapParams(address(token), true, 1 ether, _wideLimit(address(token), true), CREATOR);
        params.minimumAmountOut = type(uint128).max;

        vm.prank(CREATOR);
        vm.expectPartialRevert(ICookCore.InsufficientOutput.selector);
        core.exactInput(params);

        assertTrue(factory.isCookToken(address(token)));
        assertEq(factory.poolIdOf(address(token)), poolId);
        assertEq(factory.nativeIssuanceFeesAccrued(), ISSUANCE_FEE);
        assertEq(token.totalSupply(), supplyBefore);
    }

    function test_observationInitializationAndRealSwapCoverBothTokenOrderings() external {
        MockSPCX implementation = new MockSPCX("Ordering SPCX", "ORDER", 18);
        address[2] memory assets = [address(0x10000), address(type(uint160).max - 1)];
        for (uint256 index; index < assets.length; ++index) {
            address pairedAsset = assets[index];
            vm.etch(pairedAsset, address(implementation).code);
            registry.setRegistered(pairedAsset, true);
            CookToken marketToken =
                _createMarket(pairedAsset, 200, string.concat("OB", vm.toString(index)));

            ICookCore.MarketView memory market_ = core.market(address(marketToken));
            PoolId poolId = PoolId.wrap(market_.poolId);
            (, int24 initialTick,,) = manager.getSlot0(poolId);
            uint128 initialLiquidity = manager.getLiquidity(poolId);
            ICookCore.ObservationView memory beforeSwap = core.observation(address(marketToken));
            assertEq(beforeSwap.count, 1);
            assertEq(beforeSwap.tickAfter, initialTick);
            assertEq(beforeSwap.activeAfter, initialLiquidity != 0);
            assertEq(
                beforeSwap.validSince,
                initialLiquidity == 0 ? uint40(0) : beforeSwap.latestTimestamp
            );

            MockSPCX(pairedAsset).mint(TRADER, 10 ether);
            address executor = core.swapExecutor();
            vm.prank(TRADER);
            MockSPCX(pairedAsset).approve(executor, type(uint256).max);
            uint40 swapTimestamp = beforeSwap.latestTimestamp + 10;
            vm.warp(swapTimestamp);
            ICookCore.ExactInputParams memory params = _swapParams(
                address(marketToken), true, 1 ether, _wideLimit(address(marketToken), true), TRADER
            );
            vm.prank(TRADER);
            core.previewExactInput(params);
            assertEq(
                keccak256(abi.encode(core.observation(address(marketToken)))),
                keccak256(abi.encode(beforeSwap))
            );

            vm.prank(TRADER);
            core.exactInput(params);
            ICookCore.ObservationView memory afterSwap = core.observation(address(marketToken));
            (, int24 currentTick,,) = manager.getSlot0(poolId);
            assertEq(afterSwap.latestTimestamp, swapTimestamp);
            assertEq(afterSwap.tickAfter, currentTick);
            assertEq(afterSwap.activeAfter, manager.getLiquidity(poolId) != 0);
            assertEq(
                afterSwap.tickCumulative,
                beforeSwap.tickCumulative + int64(int256(beforeSwap.tickAfter) * 10)
            );
        }
    }

    function test_externalLpAndLaunchSettlementCheckpointObservation() external {
        _trade(address(token), true, 2 ether, _wideLimit(address(token), true), TRADER);
        vm.startPrank(TRADER);
        token.approve(address(modifyLiquidityRouter), type(uint256).max);
        paired.approve(address(modifyLiquidityRouter), type(uint256).max);
        vm.stopPrank();

        PoolKey memory key = _poolKey(address(token), address(paired));
        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        (, int24 tick,,) = manager.getSlot0(poolId);
        int24 lower = (tick / 60) * 60;
        if (tick < 0 && tick % 60 != 0) lower -= 60;
        int24 upper = lower + 60;
        bytes32 salt = bytes32(uint256(9));
        ICookCore.ObservationView memory previous = core.observation(address(token));

        uint40 addTimestamp = uint40(block.timestamp + 10);
        vm.warp(addTimestamp);
        vm.prank(TRADER);
        modifyLiquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: 1e10, salt: salt
            }),
            ZERO_BYTES
        );
        ICookCore.ObservationView memory afterAdd = core.observation(address(token));
        assertEq(afterAdd.latestTimestamp, addTimestamp);
        assertEq(
            afterAdd.tickCumulative,
            previous.tickCumulative + int64(int256(previous.tickAfter) * 10)
        );

        uint40 claimTimestamp = addTimestamp + 1;
        vm.warp(claimTimestamp);
        vm.prank(TRADER);
        modifyLiquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: 0, salt: salt
            }),
            ZERO_BYTES
        );
        ICookCore.ObservationView memory afterClaim = core.observation(address(token));
        assertEq(afterClaim.latestTimestamp, claimTimestamp);
        assertEq(afterClaim.count, afterAdd.count + 1);

        uint40 removeTimestamp = claimTimestamp + 1;
        vm.warp(removeTimestamp);
        vm.prank(TRADER);
        modifyLiquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: -1e10, salt: salt
            }),
            ZERO_BYTES
        );
        ICookCore.ObservationView memory afterRemove = core.observation(address(token));
        assertEq(afterRemove.latestTimestamp, removeTimestamp);
        assertEq(afterRemove.count, afterClaim.count + 1);

        uint40 settlementTimestamp = removeTimestamp + 37;
        vm.warp(settlementTimestamp);
        core.settleLaunchPosition(address(token));
        ICookCore.ObservationView memory afterSettlement = core.observation(address(token));
        assertEq(afterSettlement.latestTimestamp, settlementTimestamp);
        assertEq(afterSettlement.count, afterRemove.count + 1);
        assertEq(
            afterSettlement.tickCumulative,
            afterRemove.tickCumulative + int64(int256(afterRemove.tickAfter) * 37)
        );
    }

    function test_idleConsultRequiresAFullActiveWindowAfterRecovery() external {
        _trade(address(token), true, 2 ether, _wideLimit(address(token), true), TRADER);
        ICookCore.ObservationView memory active = core.observation(address(token));
        assertTrue(active.activeAfter);
        assertGt(active.validSince, 0);

        uint40 beforeWindow = active.validSince + 1_799;
        vm.warp(beforeWindow);
        vm.expectRevert(ICookCore.InsufficientBuybackHistory.selector);
        core.consultTwap(address(token));

        uint40 fullWindow = active.validSince + 1_800;
        vm.warp(fullWindow);
        uint256 gasBefore = gasleft();
        (int24 arithmeticMeanTick, uint160 sqrtPriceX96) = core.consultTwap(address(token));
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("core idle TWAP consult gas", gasUsed);
        assertEq(arithmeticMeanTick, active.tickAfter);
        assertEq(sqrtPriceX96, TickMath.getSqrtPriceAtTick(active.tickAfter));
        assertLt(gasUsed, 150_000);
    }

    function test_buyAndSellChargePairedAssetAndAllocateCumulatively() external {
        ICookCore.SwapPreview memory buy =
            _trade(address(token), true, 3 ether, _wideLimit(address(token), true), TRADER);
        address executor = core.swapExecutor();
        vm.prank(TRADER);
        token.approve(executor, type(uint256).max);

        uint256 pairedBefore = paired.balanceOf(TRADER);
        ICookCore.SwapPreview memory sell = _trade(
            address(token), false, buy.amountOut / 2, _wideLimit(address(token), false), TRADER
        );

        assertEq(paired.balanceOf(TRADER) - pairedBefore, sell.amountOut);
        uint256 cumulativeFee = buy.cookFee + sell.cookFee;
        uint256 lpPaid = cumulativeFee * 30 / 100;
        assertEq(cumulativeFee - lpPaid, paired.balanceOf(address(core)));
        assertEq(cumulativeFee - lpPaid, core.pairedAssetLiability(address(paired)));
        _assertAccounting(address(token), buy.cookFee + sell.cookFee);
    }

    function test_smallFeesRecoverCumulativeSplitRemainder() external {
        uint160 limit = _wideLimit(address(token), true);
        for (uint256 index; index < 9; ++index) {
            ICookCore.SwapPreview memory result = _trade(address(token), true, 2, limit, TRADER);
            assertEq(result.cookFee, 1);
        }

        ICookCore.AccountingView memory atNine = core.accounting(address(token));
        assertEq(atNine.cumulativeTradeFees, 9);
        assertEq(atNine.platformClaimable, 0);
        assertEq(atNine.holderCollecting, 2);
        assertEq(atNine.buybackBudget, 1);
        assertEq(atNine.devClaimable, 0);
        assertEq(atNine.tradeSplitReserve, 4);

        _trade(address(token), true, 2, limit, TRADER);
        ICookCore.AccountingView memory atTen = core.accounting(address(token));
        assertEq(atTen.cumulativeTradeFees, 10);
        assertEq(atTen.platformClaimable, 1);
        assertEq(atTen.holderCollecting, 3);
        assertEq(atTen.buybackBudget, 2);
        assertEq(atTen.devClaimable, 1);
        assertEq(atTen.tradeSplitReserve, 0);
    }

    function test_partialBuyChargesOnlyActualFillAndLeavesUnusedInputWithPayer() external {
        ICookCore.MarketView memory market_ = core.market(address(token));
        (, int24 tick,,) = manager.getSlot0(PoolId.wrap(market_.poolId));
        int24 targetTick = market_.memeIsToken0 ? tick + 60 : tick - 60;
        uint160 limit = TickMath.getSqrtPriceAtTick(targetTick);
        ICookCore.ExactInputParams memory params =
            _swapParams(address(token), true, 100 ether, limit, TRADER);

        vm.prank(TRADER);
        ICookCore.SwapPreview memory preview = core.previewExactInput(params);
        assertGt(preview.unusedAmountIn, 0);
        assertEq(uint256(preview.actualAmountIn) + preview.unusedAmountIn, params.grossAmountIn);
        assertEq(uint256(preview.actualAmountIn) - preview.cookFee > 0, true);

        uint256 pairedBefore = paired.balanceOf(TRADER);
        vm.prank(TRADER);
        ICookCore.SwapPreview memory result = core.exactInput(params);
        _assertSameSwap(preview, result);
        assertEq(pairedBefore - paired.balanceOf(TRADER), result.actualAmountIn);
        assertLt(result.actualAmountIn, params.grossAmountIn);
        _assertAccounting(address(token), result.cookFee);
    }

    function test_segmentCapPartiallyFillsAndQuotesTheSameExecutedPath() external {
        bool memeIsToken0 = core.market(address(token)).memeIsToken0;
        _trade(address(token), true, 1 ether, _wideLimit(address(token), true), TRADER);
        PoolKey memory key = _poolKey(address(token), address(paired));
        (, int24 tick,,) = manager.getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 center = tick - (tick % 60);
        if (tick < 0 && tick % 60 != 0) center -= 60;
        vm.startPrank(TRADER);
        paired.approve(address(modifyLiquidityRouter), type(uint256).max);
        token.approve(address(modifyLiquidityRouter), type(uint256).max);
        for (uint256 index; index < 18; ++index) {
            int24 lower = memeIsToken0
                ? center + int24(uint24(index + 1)) * 60
                : center - int24(uint24(index + 2)) * 60;
            modifyLiquidityRouter.modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: lower,
                    tickUpper: lower + 60,
                    liquidityDelta: 1e18,
                    salt: bytes32(index + 1)
                }),
                ZERO_BYTES
            );
        }
        vm.stopPrank();

        ICookCore.ExactInputParams memory params = _swapParams(
            address(token), true, 1_000 ether, _wideLimit(address(token), true), TRADER
        );
        vm.prank(TRADER);
        ICookCore.SwapPreview memory quote = core.previewExactInput(params);
        assertGt(quote.amountOut, 0);
        assertGt(quote.unusedAmountIn, 0);
        params.minimumAmountOut = quote.amountOut;
        uint256 pairedBefore = paired.balanceOf(TRADER);
        vm.prank(TRADER);
        uint256 gasBefore = gasleft();
        ICookCore.SwapPreview memory executed = core.exactInput(params);
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("sixteen-step exact-input gas", gasUsed);
        assertLe(gasUsed, 2_500_000);
        _assertSameSwap(quote, executed);
        assertEq(pairedBefore - paired.balanceOf(TRADER), executed.actualAmountIn);
        assertEq(uint256(executed.actualAmountIn) + executed.unusedAmountIn, params.grossAmountIn);
    }

    function test_batchRequotesEachItemAndFailureRollsBackEarlierItems() external {
        CookToken second = _createMarket(address(paired), 300, "COOK2");
        ICookCore.ExactInputParams[] memory params = new ICookCore.ExactInputParams[](2);
        params[0] =
            _swapParams(address(token), true, 1 ether, _wideLimit(address(token), true), TRADER);
        params[1] =
            _swapParams(address(second), true, 1 ether, _wideLimit(address(second), true), TRADER);
        bytes32 firstPool = core.market(address(token)).poolId;
        (uint160 firstPriceBefore,,,) = manager.getSlot0(PoolId.wrap(firstPool));
        uint256 pairedBefore = paired.balanceOf(TRADER);

        params[1].minimumAmountOut = type(uint128).max;
        vm.prank(TRADER);
        vm.expectRevert();
        core.batchExactInput(params);
        (uint160 firstPriceAfterFailure,,,) = manager.getSlot0(PoolId.wrap(firstPool));
        assertEq(firstPriceAfterFailure, firstPriceBefore);
        assertEq(paired.balanceOf(TRADER), pairedBefore);
        assertEq(core.accounting(address(token)).cumulativeTradeFees, 0);

        params[1].minimumAmountOut = 0;
        vm.prank(TRADER);
        ICookCore.SwapPreview[] memory results = core.batchExactInput(params);
        assertEq(results.length, 2);
        assertGt(results[0].amountOut, 0);
        assertGt(results[1].amountOut, 0);
        assertEq(
            pairedBefore - paired.balanceOf(TRADER),
            uint256(results[0].actualAmountIn) + results[1].actualAmountIn
        );
    }

    function test_validationAndUntrustedRouterFailWithoutCharging() external {
        ICookCore.ExactInputParams memory params =
            _swapParams(address(token), true, 1 ether, _wideLimit(address(token), true), TRADER);

        params.recipient = address(0);
        vm.prank(TRADER);
        vm.expectRevert(ICookCore.InvalidRecipient.selector);
        core.exactInput(params);

        params.recipient = TRADER;
        params.grossAmountIn = 0;
        vm.prank(TRADER);
        vm.expectRevert(ICookCore.ZeroExecution.selector);
        core.exactInput(params);

        params.grossAmountIn = 1 ether;
        vm.warp(100);
        params.deadline = 99;
        vm.prank(TRADER);
        vm.expectRevert(ICookCore.DeadlineExpired.selector);
        core.exactInput(params);

        ICookCore.MarketView memory market_ = core.market(address(token));
        PoolKey memory key = _poolKey(address(token), address(paired));
        uint160 limit = _wideLimit(address(token), true);
        vm.prank(TRADER);
        vm.expectRevert();
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: !market_.memeIsToken0,
                amountSpecified: -int256(1 ether),
                sqrtPriceLimitX96: limit
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            bytes("forged")
        );
        assertEq(core.accounting(address(token)).cumulativeTradeFees, 0);
    }

    function test_feeTiersWorkForBothTokenOrderingsAndBothDirections() external {
        uint16[3] memory fees = [uint16(100), 200, 300];
        for (uint256 index; index < fees.length; ++index) {
            MockSPCX implementation = new MockSPCX("Ordering SPCX", "ORDER", 18);
            address lowPaired = address(uint160(0x10000 + index));
            address highPaired = address(type(uint160).max - uint160(index + 1));
            vm.etch(lowPaired, address(implementation).code);
            vm.etch(highPaired, address(implementation).code);
            registry.setRegistered(lowPaired, true);
            registry.setRegistered(highPaired, true);
            _roundTrip(lowPaired, fees[index], string.concat("L", vm.toString(index)), false);
            _roundTrip(highPaired, fees[index], string.concat("H", vm.toString(index)), true);
        }
    }

    function test_singleExactInputStaysWithinGasGate() external {
        vm.warp(block.timestamp + 1);
        ICookCore.ExactInputParams memory params =
            _swapParams(address(token), true, 1 ether, _buyLimitWithoutCoreRead(), TRADER);

        vm.prank(TRADER);
        uint256 gasBefore = gasleft();
        core.exactInput(params);
        uint256 gasUsed = gasBefore - gasleft();

        emit log_named_uint("single exact-input gas", gasUsed);
        assertLe(gasUsed, 850_000);
    }

    function test_twoItemBatchStaysWithinGasGateAndRequotes() external {
        ICookCore.ExactInputParams[] memory params = new ICookCore.ExactInputParams[](2);
        uint160 limit = _buyLimitWithoutCoreRead();
        params[0] = _swapParams(address(token), true, 1 ether, limit, TRADER);
        params[1] = _swapParams(address(token), true, 1 ether, limit, TRADER);

        vm.prank(TRADER);
        uint256 gasBefore = gasleft();
        ICookCore.SwapPreview[] memory results = core.batchExactInput(params);
        uint256 gasUsed = gasBefore - gasleft();

        emit log_named_uint("two-item batch gas", gasUsed);
        assertLe(gasUsed, 1_350_000);
        assertTrue(results[0].sqrtPriceAfterX96 != results[1].sqrtPriceAfterX96);
    }

    function _roundTrip(address pairedAsset, uint16 feeBps, string memory symbol, bool memeIsToken0)
        private
    {
        CookToken marketToken = _createMarket(pairedAsset, feeBps, symbol);
        assertEq(core.market(address(marketToken)).memeIsToken0, memeIsToken0);
        MockSPCX(pairedAsset).mint(TRADER, 10 ether);
        address executor = core.swapExecutor();
        vm.prank(TRADER);
        MockSPCX(pairedAsset).approve(executor, type(uint256).max);

        ICookCore.SwapPreview memory buy = _trade(
            address(marketToken), true, 1 ether, _wideLimit(address(marketToken), true), TRADER
        );
        vm.prank(TRADER);
        marketToken.approve(executor, type(uint256).max);
        ICookCore.SwapPreview memory sell = _trade(
            address(marketToken),
            false,
            buy.amountOut / 2,
            _wideLimit(address(marketToken), false),
            TRADER
        );
        assertGt(buy.cookFee, 0);
        assertGt(sell.cookFee, 0);
        _assertAccounting(address(marketToken), buy.cookFee + sell.cookFee);
    }

    function _trade(
        address marketToken,
        bool buyMeme,
        uint128 grossAmountIn,
        uint160 limit,
        address recipient
    ) private returns (ICookCore.SwapPreview memory result) {
        ICookCore.ExactInputParams memory params =
            _swapParams(marketToken, buyMeme, grossAmountIn, limit, recipient);
        vm.prank(TRADER);
        result = core.exactInput(params);
    }

    function test_tradeRecipientRotationCoversAllMarketsAndPastAndFutureFees() external {
        CookToken second = _createMarket(address(paired), 300, "SECOND");
        ICookCore.ExactInputParams memory buy =
            _swapParams(address(token), true, 1 ether, _wideLimit(address(token), true), TRADER);
        vm.prank(TRADER);
        core.exactInput(buy);
        uint256 historic = core.accounting(address(token)).platformClaimable;
        assertGt(historic, 0);
        address next = address(0x1234);
        vm.prank(PLATFORM);
        factory.setTradeFeeRecipient(next);
        assertEq(factory.issuanceFeeRecipient(), PLATFORM);
        vm.prank(TRADER);
        core.exactInput(buy);
        buy.token = address(second);
        buy.sqrtPriceLimitX96 = _wideLimit(address(second), true);
        vm.prank(TRADER);
        core.exactInput(buy);
        ICookCore.AccountingView memory firstState = core.accounting(address(token));
        ICookCore.AccountingView memory secondState = core.accounting(address(second));
        assertGt(firstState.platformClaimable, historic);
        uint256 beforeLiability = core.pairedAssetLiability(address(paired));
        vm.prank(PLATFORM);
        assertEq(core.claimPlatformTradeFees(address(token)), firstState.platformClaimable);
        vm.prank(TRADER);
        assertEq(core.claimPlatformTradeFees(address(second)), secondState.platformClaimable);
        uint256 total = firstState.platformClaimable + secondState.platformClaimable;
        assertEq(paired.balanceOf(next), total);
        assertEq(paired.balanceOf(PLATFORM), 0);
        assertEq(core.pairedAssetLiability(address(paired)), beforeLiability - total);
        assertEq(core.accounting(address(token)).devClaimable, firstState.devClaimable);
        assertEq(core.accounting(address(token)).buybackBudget, firstState.buybackBudget);
        assertEq(core.accounting(address(second)).devClaimable, secondState.devClaimable);
        vm.expectRevert(ICookCore.NothingToClaim.selector);
        core.claimPlatformTradeFees(address(token));
    }

    function _assertAccounting(address marketToken, uint256 cumulativeFee) private view {
        ICookCore.MarketView memory market_ = core.market(marketToken);
        CookTypes.PurposeAmounts memory expected = CookRewardMath.tradeEntitlements(
            cumulativeFee, market_.holderWeight, market_.buybackWeight, market_.devWeight
        );
        ICookCore.AccountingView memory actual = core.accounting(marketToken);
        assertEq(actual.cumulativeTradeFees, cumulativeFee);
        assertEq(actual.platformClaimable, expected.platform);
        assertEq(actual.holderCollecting, expected.holder);
        assertEq(actual.buybackBudget, expected.buyback);
        assertEq(actual.devClaimable, expected.dev);
        assertEq(actual.tradeSplitReserve, expected.reserve);
    }

    function _assertSameSwap(ICookCore.SwapPreview memory left, ICookCore.SwapPreview memory right)
        private
        pure
    {
        assertEq(left.actualAmountIn, right.actualAmountIn);
        assertEq(left.amountOut, right.amountOut);
        assertEq(left.cookFee, right.cookFee);
        assertEq(left.unusedAmountIn, right.unusedAmountIn);
        assertEq(left.sqrtPriceAfterX96, right.sqrtPriceAfterX96);
    }

    function _swapParams(
        address marketToken,
        bool buyMeme,
        uint128 grossAmountIn,
        uint160 limit,
        address recipient
    ) private view returns (ICookCore.ExactInputParams memory params) {
        params = ICookCore.ExactInputParams({
            token: marketToken,
            grossAmountIn: grossAmountIn,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: limit,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: recipient,
            buyMeme: buyMeme
        });
    }

    function _wideLimit(address marketToken, bool buyMeme) private view returns (uint160) {
        bool zeroForOne = buyMeme
            ? !core.market(marketToken).memeIsToken0
            : core.market(marketToken).memeIsToken0;
        return zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
    }

    function _buyLimitWithoutCoreRead() private view returns (uint160) {
        bool zeroForOne = address(paired) < address(token);
        return zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
    }

    function _createMarket(address pairedAsset, uint16 tradeFeeBps, string memory symbol)
        private
        returns (CookToken marketToken)
    {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: pairedAsset,
            name: "COOK Market",
            symbol: symbol,
            initialSupply: 21_000_000 ether,
            initialFdv: 100 ether,
            tradeFeeBps: tradeFeeBps,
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
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(HOOK_ADDRESS, manager);
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor));
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCore(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM
        );
        assertEq(address(deployedFactory), predictedFactory);
    }

    function _poolKey(address marketToken, address pairedAsset)
        private
        pure
        returns (PoolKey memory key)
    {
        (address currency0, address currency1) =
            marketToken < pairedAsset ? (marketToken, pairedAsset) : (pairedAsset, marketToken);
        key = PoolKey({
            currency0: Currency.wrap(currency0),
            currency1: Currency.wrap(currency1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(HOOK_ADDRESS)
        });
    }
}
