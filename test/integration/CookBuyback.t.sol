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
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookCoreBuybackHarness is CookCore {
    constructor(address factory_, address poolManager_, address swapExecutor_)
        CookCore(factory_, poolManager_, swapExecutor_)
    { }

    function creditBuyback(address token, uint128 amount) external {
        _accounting[token].ledger.buyback =
            CookRewardMath.addAccountedIncome(_accounting[token].ledger.buyback, amount);
        pairedAssetLiability[_markets[token].pairedAsset].value += amount;
    }

    // State-machine boundaries only; economic tests must generate fees through trades.
    function creditTradeFees(address token, uint256 amount) external {
        _accounting[token].cumulativeTradeFees += amount;
    }

    function buybackStateHash(address token) external view returns (bytes32) {
        return keccak256(
            abi.encode(_markets[token], _accounting[token], _observations[token], _execution)
        );
    }
}

contract CookBuybackTest is Deployers {
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant HOOK_ADDRESS = address(EXPECTED_HOOK_FLAGS);
    address internal constant LOW_PAIRED = address(0x10000);
    address internal constant HIGH_PAIRED = address(type(uint160).max - 1);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant CALLER = address(0xBEEF);
    address internal constant TRADER = address(0xA11CE);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I10");

    MockAssetRegistry internal registry;
    CookCoreBuybackHarness internal core;
    CookFactory internal factory;
    CookToken internal tokenLow;
    CookToken internal tokenHigh;

    event BuybackExecuted(
        address indexed token,
        address indexed caller,
        uint256 spent,
        uint256 burned,
        uint256 remainingBudget
    );

    function setUp() external {
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        MockSPCX implementation = new MockSPCX("Mock SPCX", "mSPCX", 18);
        vm.etch(LOW_PAIRED, address(implementation).code);
        vm.etch(HIGH_PAIRED, address(implementation).code);
        registry.setRegistered(LOW_PAIRED, true);
        registry.setRegistered(HIGH_PAIRED, true);
        (core, factory) = _deploySystem();

        vm.deal(CREATOR, 100 ether);
        vm.warp(1_000);
        tokenLow = _createMarket(LOW_PAIRED, "LOW");
        tokenHigh = _createMarket(HIGH_PAIRED, "HIGH");
        assertFalse(core.market(address(tokenLow)).memeIsToken0);
        assertTrue(core.market(address(tokenHigh)).memeIsToken0);

        // The token1 launch range starts exactly at its exclusive upper tick.
        // A dust buy crosses into active liquidity without allocating buyback income.
        MockSPCX(LOW_PAIRED).mint(TRADER, 100);
        address executor = core.swapExecutor();
        vm.prank(TRADER);
        MockSPCX(LOW_PAIRED).approve(executor, type(uint256).max);
        _trade(address(tokenLow), 50, TRADER);
        assertTrue(core.observation(address(tokenLow)).activeAfter);
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 0);
    }

    function test_publicBuybackBurnsForBothTokenOrderingsWithoutCookFee() external {
        _credit(address(tokenLow), LOW_PAIRED, 1 ether);
        _credit(address(tokenHigh), HIGH_PAIRED, 1 ether);
        vm.warp(2_800);

        _assertSuccessfulBuyback(tokenLow, LOW_PAIRED);
        _assertSuccessfulBuyback(tokenHigh, HIGH_PAIRED);
    }

    function test_1799HistoryFailsAnd1800HistorySucceeds() external {
        _credit(address(tokenLow), LOW_PAIRED, 1 ether);
        vm.warp(2_799);
        vm.expectRevert(ICookCore.InsufficientBuybackHistory.selector);
        core.executeBuyback(address(tokenLow));
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 1 ether);

        vm.warp(2_800);
        (uint256 spent, uint256 burned) = core.executeBuyback(address(tokenLow));
        assertGt(spent, 0);
        assertGt(burned, 0);
    }

    function test_299SecondsFailsAnd300SecondsSucceeds() external {
        _credit(address(tokenLow), LOW_PAIRED, 2 ether);
        vm.warp(2_800);
        core.executeBuyback(address(tokenLow));
        uint256 budgetAfterFirst = core.accounting(address(tokenLow)).buybackBudget;

        vm.warp(3_099);
        vm.expectRevert(ICookCore.BuybackCooldownActive.selector);
        core.executeBuyback(address(tokenLow));
        assertEq(core.accounting(address(tokenLow)).buybackBudget, budgetAfterFirst);

        vm.warp(3_100);
        core.executeBuyback(address(tokenLow));
        assertEq(core.market(address(tokenLow)).lastSuccessfulBuyback, 3_100);
    }

    function test_zeroAndNineUnitBudgetsCannotExecute() external {
        vm.expectRevert(abi.encodeWithSelector(ICookCore.BuybackMinimumSpendNotMet.selector, 1, 0));
        core.executeBuyback(address(tokenLow));

        _credit(address(tokenLow), LOW_PAIRED, 9);
        vm.expectRevert(abi.encodeWithSelector(ICookCore.BuybackMinimumSpendNotMet.selector, 1, 0));
        core.executeBuyback(address(tokenLow));
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 9);
    }

    function test_tenUnitBudgetExecutesOneUnit() external {
        _credit(address(tokenLow), LOW_PAIRED, 10);
        vm.warp(2_800);

        (uint256 spent, uint256 burned) = core.executeBuyback(address(tokenLow));

        assertEq(spent, 1);
        assertGt(burned, 0);
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 9);
    }

    function test_partialSpendBelowOldOnePercentFloorStillBurnsAndReducesBudget() external {
        _credit(address(tokenLow), LOW_PAIRED, 1_000_000 ether);
        vm.warp(2_800);
        PoolId poolId = PoolId.wrap(core.market(address(tokenLow)).poolId);
        (uint160 priceBefore,,,) = manager.getSlot0(poolId);
        uint256 supplyBefore = tokenLow.totalSupply();

        (uint256 spent, uint256 burned) = core.executeBuyback(address(tokenLow));

        (uint160 priceAfter,,,) = manager.getSlot0(poolId);
        assertNotEq(priceAfter, priceBefore);
        assertGt(spent, 0);
        assertLt(spent, 10_000 ether);
        assertEq(tokenLow.totalSupply(), supplyBefore - burned);
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 1_000_000 ether - spent);
        assertEq(core.market(address(tokenLow)).lastSuccessfulBuyback, 2_800);

        uint256 traderMemeBefore = tokenLow.balanceOf(TRADER);
        MockSPCX(LOW_PAIRED).mint(TRADER, 1 ether);
        _trade(address(tokenLow), 1 ether, TRADER);
        assertGt(tokenLow.balanceOf(TRADER), traderMemeBefore);
    }

    function test_partialSpendBetweenOneAndTenPercentSucceeds() external {
        _credit(address(tokenLow), LOW_PAIRED, 10 ether);
        vm.warp(2_800);

        (uint256 spent, uint256 burned) = core.executeBuyback(address(tokenLow));

        assertGe(spent, 0.1 ether);
        assertLt(spent, 1 ether);
        assertGt(burned, 0);
        assertEq(core.accounting(address(tokenLow)).buybackBudget, 10 ether - spent);
        assertEq(core.market(address(tokenLow)).lastSuccessfulBuyback, 2_800);
    }

    function test_startPriceBeyondTwapCapRollsBackOnlyBuyback() external {
        _credit(address(tokenLow), LOW_PAIRED, 1 ether);
        MockSPCX(LOW_PAIRED).mint(TRADER, 100 ether);
        vm.warp(2_800);
        _trade(address(tokenLow), 10 ether, TRADER);

        uint256 budgetBefore = core.accounting(address(tokenLow)).buybackBudget;
        uint256 supplyBefore = tokenLow.totalSupply();
        PoolId poolId = PoolId.wrap(core.market(address(tokenLow)).poolId);
        (uint160 priceBefore,,,) = manager.getSlot0(poolId);
        ICookCore.ObservationView memory observationBefore = core.observation(address(tokenLow));

        vm.expectRevert(ICookCore.PriceLimitExceeded.selector);
        core.executeBuyback(address(tokenLow));

        (uint160 priceAfter,,,) = manager.getSlot0(poolId);
        assertEq(priceAfter, priceBefore);
        assertEq(tokenLow.totalSupply(), supplyBefore);
        assertEq(core.accounting(address(tokenLow)).buybackBudget, budgetBefore);
        assertEq(core.market(address(tokenLow)).lastSuccessfulBuyback, 0);
        assertEq(
            keccak256(abi.encode(core.observation(address(tokenLow)))),
            keccak256(abi.encode(observationBefore))
        );
    }

    function test_buybackGasStaysBelowGate() external {
        _credit(address(tokenLow), LOW_PAIRED, 1 ether);
        vm.warp(2_800);
        uint256 gasBefore = gasleft();
        core.executeBuyback(address(tokenLow));
        uint256 gasUsed = gasBefore - gasleft();
        emit log_named_uint("production buyback gas", gasUsed);
        assertLt(gasUsed, 900_000);
    }

    function test_incomeRefreshUsesGenerationMaximumAndExactBoundaryForBothOrderings() external {
        _assertIncomeGenerations(tokenLow, LOW_PAIRED);
        _assertIncomeGenerations(tokenHigh, HIGH_PAIRED);
    }

    function test_incomeRefreshSatisfiedThenPriceFailureRollsBackForBothOrderings() external {
        _assertIncomeRefreshPriceRollback(tokenLow, LOW_PAIRED);
        _assertIncomeRefreshPriceRollback(tokenHigh, HIGH_PAIRED);
    }

    function _assertIncomeGenerations(CookToken marketToken, address pairedAsset) private {
        address token = address(marketToken);
        _credit(token, pairedAsset, 0.01 ether);
        vm.warp(vm.getBlockTimestamp() + 1_800);
        (uint256 firstSpent,) = core.executeBuyback(token);
        _assertIncomeState(token, 1, firstSpent);

        _credit(token, pairedAsset, 0.1 ether);
        core.creditTradeFees(token, 7);
        vm.warp(vm.getBlockTimestamp() + 1_800);
        (uint256 secondSpent,) = core.executeBuyback(token);
        assertGt(secondSpent, firstSpent, "second spend must raise generation maximum");
        _assertIncomeState(token, 2, secondSpent);

        uint256 required = secondSpent;
        for (uint256 generation = 0; generation < 2; ++generation) {
            core.creditTradeFees(token, required - 1);
            vm.warp(vm.getBlockTimestamp() + 1_800);
            bytes32 stateBefore = core.buybackStateHash(token);
            vm.expectRevert(
                abi.encodeWithSelector(
                    ICookCore.BuybackIncomeRefreshRequired.selector, required, required - 1
                )
            );
            core.executeBuyback(token);
            assertEq(core.buybackStateHash(token), stateBefore);

            core.creditTradeFees(token, 1);
            (uint256 refreshedSpent,) = core.executeBuyback(token);
            assertLt(refreshedSpent, required, "new generation must discard previous maximum");
            _assertIncomeState(token, 1, refreshedSpent);

            // The free second execution checkpoints even income below the refresh gate.
            core.creditTradeFees(token, 13);
            vm.warp(vm.getBlockTimestamp() + 1_800);
            (uint256 nextSpent,) = core.executeBuyback(token);
            assertLt(nextSpent, refreshedSpent);
            _assertIncomeState(token, 2, refreshedSpent);
            required = refreshedSpent;

            vm.warp(vm.getBlockTimestamp() + 300);
            vm.expectRevert(
                abi.encodeWithSelector(ICookCore.BuybackIncomeRefreshRequired.selector, required, 0)
            );
            core.executeBuyback(token);
        }
    }

    function _assertIncomeState(address token, uint8 count, uint256 required) private view {
        ICookCore.MarketView memory market_ = core.market(token);
        assertEq(market_.consecutiveBuybacks, count);
        assertEq(market_.buybackIncomeRefreshMinimum, required);
        assertEq(market_.buybackIncomeCheckpoint, core.accounting(token).cumulativeTradeFees);
        assertEq(market_.lastSuccessfulBuyback, vm.getBlockTimestamp());
    }

    function _assertIncomeRefreshPriceRollback(CookToken marketToken, address pairedAsset) private {
        address token = address(marketToken);
        _credit(token, pairedAsset, 0.01 ether);
        for (uint256 i = 0; i < 2; ++i) {
            vm.warp(vm.getBlockTimestamp() + 1_800);
            core.executeBuyback(token);
        }

        vm.warp(vm.getBlockTimestamp() + 1_800);
        MockSPCX(pairedAsset).mint(TRADER, 100 ether);
        address executor = core.swapExecutor();
        vm.prank(TRADER);
        MockSPCX(pairedAsset).approve(executor, type(uint256).max);
        _trade(token, 10 ether, TRADER);
        ICookCore.MarketView memory market_ = core.market(token);
        uint256 newIncome =
            core.accounting(token).cumulativeTradeFees - market_.buybackIncomeCheckpoint;
        if (newIncome < market_.buybackIncomeRefreshMinimum) {
            core.creditTradeFees(token, market_.buybackIncomeRefreshMinimum - newIncome);
        }
        assertGe(
            core.accounting(token).cumulativeTradeFees - market_.buybackIncomeCheckpoint,
            market_.buybackIncomeRefreshMinimum
        );

        bytes32 stateBefore = core.buybackStateHash(token);
        uint256 supplyBefore = marketToken.totalSupply();
        uint256 liabilityBefore = core.pairedAssetLiability(pairedAsset);
        uint256 balanceBefore = MockSPCX(pairedAsset).balanceOf(address(core));
        uint256 executorBalanceBefore = MockSPCX(pairedAsset).balanceOf(core.swapExecutor());
        PoolId poolId = PoolId.wrap(market_.poolId);
        (uint160 priceBefore, int24 tickBefore, uint24 protocolFeeBefore, uint24 lpFeeBefore) =
            manager.getSlot0(poolId);

        vm.expectRevert(ICookCore.PriceLimitExceeded.selector);
        core.executeBuyback(token);

        assertEq(core.buybackStateHash(token), stateBefore);
        assertEq(marketToken.totalSupply(), supplyBefore);
        assertEq(core.pairedAssetLiability(pairedAsset), liabilityBefore);
        assertEq(MockSPCX(pairedAsset).balanceOf(address(core)), balanceBefore);
        assertEq(MockSPCX(pairedAsset).balanceOf(core.swapExecutor()), executorBalanceBefore);
        (uint160 priceAfter, int24 tickAfter, uint24 protocolFeeAfter, uint24 lpFeeAfter) =
            manager.getSlot0(poolId);
        assertEq(priceAfter, priceBefore);
        assertEq(tickAfter, tickBefore);
        assertEq(protocolFeeAfter, protocolFeeBefore);
        assertEq(lpFeeAfter, lpFeeBefore);
    }

    function _assertSuccessfulBuyback(CookToken marketToken, address pairedAsset) private {
        uint256 supplyBefore = marketToken.totalSupply();
        uint256 liabilityBefore = core.pairedAssetLiability(pairedAsset);
        uint256 cumulativeFeesBefore = core.accounting(address(marketToken)).cumulativeTradeFees;
        vm.expectEmit(true, true, false, false);
        emit BuybackExecuted(address(marketToken), CALLER, 0, 0, 0);
        vm.prank(CALLER);
        (uint256 spent, uint256 burned) = core.executeBuyback(address(marketToken));

        assertGe(spent, 0.01 ether);
        assertLe(spent, 0.1 ether);
        assertGt(burned, 0);
        assertEq(marketToken.totalSupply(), supplyBefore - burned);
        assertEq(marketToken.balanceOf(address(core)), 0);
        assertEq(MockSPCX(pairedAsset).balanceOf(core.swapExecutor()), 0);
        assertEq(core.accounting(address(marketToken)).buybackBudget, 1 ether - spent);
        assertEq(core.pairedAssetLiability(pairedAsset), liabilityBefore - spent);
        assertEq(core.accounting(address(marketToken)).cumulativeTradeFees, cumulativeFeesBefore);
        assertEq(core.market(address(marketToken)).lastSuccessfulBuyback, 2_800);
        assertEq(core.observation(address(marketToken)).latestTimestamp, 2_800);
    }

    function _credit(address marketToken, address pairedAsset, uint128 amount) internal {
        MockSPCX(pairedAsset).mint(address(core), amount);
        core.creditBuyback(marketToken, amount);
    }

    function _trade(address marketToken, uint128 grossAmountIn, address trader) internal {
        ICookCore.MarketView memory market_ = core.market(marketToken);
        bool zeroForOne = !market_.memeIsToken0;
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: marketToken,
            grossAmountIn: grossAmountIn,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp),
            recipient: trader,
            buyMeme: true
        });
        vm.prank(trader);
        core.exactInput(params);
    }

    function _createMarket(address pairedAsset, string memory symbol)
        internal
        returns (CookToken marketToken)
    {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: pairedAsset,
            name: "COOK Market",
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

    function _deploySystem()
        private
        returns (CookCoreBuybackHarness deployedCore, CookFactory deployedFactory)
    {
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(HOOK_ADDRESS, manager);
        CookCoreBuybackHarness implementation =
            new CookCoreBuybackHarness(predictedFactory, address(manager), address(executor));
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCoreBuybackHarness(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM
        );
        assertEq(address(deployedFactory), predictedFactory);
    }
}
