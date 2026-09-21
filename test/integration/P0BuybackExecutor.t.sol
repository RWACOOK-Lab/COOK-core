// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { MockERC20 } from "solmate/src/test/utils/mocks/MockERC20.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { BuybackMath } from "../../src/experiments/BuybackMath.sol";
import { ObservationModel } from "../../src/experiments/ObservationModel.sol";
import { P0BuybackExecutor } from "../../src/experiments/P0BuybackExecutor.sol";
import { P0CompositeHook } from "../../src/experiments/P0CompositeHook.sol";
import { P0ExactInputRouter } from "../../src/experiments/P0ExactInputRouter.sol";
import { RevertingInputQuoter } from "../../src/experiments/RevertingInputQuoter.sol";

contract BuybackBurnableToken is MockERC20 {
    constructor(string memory symbol_) MockERC20(symbol_, symbol_, 18) { }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

contract P0BuybackExecutorTest is Deployers {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_FLAGS = 0x05cc;
    uint160 internal constant SQRT_PRICE_101_100_LOCAL = 79_623_317_895_830_914_510_639_640_423;
    uint160 internal constant SQRT_PRICE_102_100_LOCAL = 80_016_521_857_016_594_389_520_272_648;

    BuybackBurnableToken internal tokenA;
    BuybackBurnableToken internal tokenB;
    RevertingInputQuoter internal quoter;
    P0CompositeHook internal hook;
    P0ExactInputRouter internal router;
    Currency internal token0;
    Currency internal token1;
    uint24 internal nextFee = 700;

    function setUp() external {
        deployFreshManagerAndRouters();
        tokenA = new BuybackBurnableToken("A");
        tokenB = new BuybackBurnableToken("B");
        tokenA.mint(address(this), 1e30);
        tokenB.mint(address(this), 1e30);
        (token0, token1) = address(tokenA) < address(tokenB)
            ? (Currency.wrap(address(tokenA)), Currency.wrap(address(tokenB)))
            : (Currency.wrap(address(tokenB)), Currency.wrap(address(tokenA)));
        MockERC20(Currency.unwrap(token0))
            .approve(address(modifyLiquidityRouter), type(uint256).max);
        MockERC20(Currency.unwrap(token1))
            .approve(address(modifyLiquidityRouter), type(uint256).max);

        quoter = new RevertingInputQuoter(manager);
        P0CompositeHook implementation = new P0CompositeHook(manager, address(quoter));
        vm.etch(address(EXPECTED_FLAGS), address(implementation).code);
        hook = P0CompositeHook(address(EXPECTED_FLAGS));
        router = new P0ExactInputRouter(manager, quoter);
        hook.setRouter(address(router));
        MockERC20(Currency.unwrap(token0)).approve(address(router), type(uint256).max);
        MockERC20(Currency.unwrap(token1)).approve(address(router), type(uint256).max);
        vm.warp(1_000);
    }

    function test_publicBuybackBurnsForBothTokenOrderings() external {
        (PoolKey memory first, P0BuybackExecutor firstExecutor) = _market(token0, token1, 1e24);
        (PoolKey memory second, P0BuybackExecutor secondExecutor) = _market(token1, token0, 1e24);
        _fund(firstExecutor, token1, 1e12);
        _fund(secondExecutor, token0, 1e12);
        vm.warp(2_800);

        uint256 firstSupply = MockERC20(Currency.unwrap(token0)).totalSupply();
        vm.prank(address(0xBEEF));
        (uint256 firstSpent, uint256 firstBurned) = firstExecutor.execute();
        assertGe(firstSpent, 1e10);
        assertGt(firstBurned, 0);
        assertEq(MockERC20(Currency.unwrap(token0)).totalSupply(), firstSupply - firstBurned);

        uint256 secondSupply = MockERC20(Currency.unwrap(token1)).totalSupply();
        vm.prank(address(0xCAFE));
        (uint256 secondSpent, uint256 secondBurned) = secondExecutor.execute();
        assertGe(secondSpent, 1e10);
        assertGt(secondBurned, 0);
        assertEq(MockERC20(Currency.unwrap(token1)).totalSupply(), secondSupply - secondBurned);
        assertEq(firstExecutor.budget(), 1e12 - firstSpent);
        assertEq(secondExecutor.budget(), 1e12 - secondSpent);
        assertTrue(address(first.hooks) == address(second.hooks));
    }

    function test_299SecondsFailsAnd300SecondsSucceeds() external {
        (, P0BuybackExecutor executor) = _market(token0, token1, 1e24);
        _fund(executor, token1, 1e12);
        vm.warp(2_800);
        executor.execute();

        vm.warp(3_099);
        vm.expectRevert(P0BuybackExecutor.CooldownActive.selector);
        executor.execute();
        vm.warp(3_100);
        executor.execute();
        assertEq(executor.lastSuccess(), 3_100);
    }

    function test_1799HistoryFailsAnd1800HistorySucceeds() external {
        (, P0BuybackExecutor executor) = _market(token0, token1, 1e24);
        _fund(executor, token1, 1e12);
        vm.warp(2_799);
        vm.expectRevert(ObservationModel.InactiveWindow.selector);
        executor.execute();
        assertEq(executor.budget(), 1e12);

        vm.warp(2_800);
        executor.execute();
    }

    function test_liquidityGapResetsWindowAndLpCallbacksWriteObservation() external {
        (PoolKey memory pool, P0BuybackExecutor executor) = _market(token0, token1, 1e24);
        _fund(executor, token1, 1e12);
        ObservationModel observation = executor.observation();

        vm.warp(1_500);
        _modify(pool, -int256(1e24));
        assertEq(observation.validSince(), 0);
        vm.warp(1_501);
        _modify(pool, int256(1e24));
        assertEq(observation.validSince(), 1_501);

        vm.warp(3_300);
        vm.expectRevert(ObservationModel.InactiveWindow.selector);
        executor.execute();
        vm.warp(3_301);
        executor.execute();
    }

    function test_partialSpendBelowOldOnePercentStillSucceeds() external {
        (PoolKey memory pool, P0BuybackExecutor executor) = _market(token0, token1, 1e12);
        _fund(executor, token1, 1e18);
        vm.warp(2_800);
        (uint160 priceBefore,,,) = manager.getSlot0(pool.toId());
        uint256 supplyBefore = MockERC20(Currency.unwrap(token0)).totalSupply();

        (uint256 spent, uint256 burned) = executor.execute();
        (uint160 priceAfter,,,) = manager.getSlot0(pool.toId());
        assertNotEq(priceAfter, priceBefore);
        assertGt(spent, 0);
        assertLt(spent, 1e16);
        assertEq(executor.budget(), 1e18 - spent);
        assertEq(MockERC20(Currency.unwrap(token0)).totalSupply(), supplyBefore - burned);
        assertEq(executor.lastSuccess(), 2_800);
    }

    function test_partialSpendBetweenOneAndTenPercentSucceeds() external {
        (, P0BuybackExecutor executor) = _market(token0, token1, 2e13);
        _fund(executor, token1, 1e12);
        vm.warp(2_800);

        (uint256 spent, uint256 burned) = executor.execute();
        assertGe(spent, 1e10);
        assertLt(spent, 1e11);
        assertGt(burned, 0);
        assertEq(executor.budget(), 1e12 - spent);
        assertEq(executor.lastSuccess(), 2_800);
    }

    function test_startPriceAboveTwapCapRevertsWithoutCooldownOrBudgetChange() external {
        (PoolKey memory pool, P0BuybackExecutor executor) = _market(token0, token1, 1e24);
        _fund(executor, token1, 1e12);
        vm.warp(2_800);
        router.exactInput(
            P0ExactInputRouter.ExactInputParams({
                key: pool,
                zeroForOne: false,
                grossAmountIn: 1e23,
                minAmountOut: 1,
                sqrtPriceLimitX96: SQRT_PRICE_102_100_LOCAL,
                deadline: 2_800,
                feeBps: 200,
                recipient: address(this)
            })
        );

        vm.expectRevert(BuybackMath.StartPriceOutsideTwapCap.selector);
        executor.execute();
        assertEq(executor.budget(), 1e12);
        assertEq(executor.lastSuccess(), 0);
    }

    function test_budgetBelowExecutableTargetFailsWithoutStateChange() external {
        (, P0BuybackExecutor executor) = _market(token0, token1, 1e24);
        _fund(executor, token1, 9);
        vm.warp(2_800);
        vm.expectRevert(P0BuybackExecutor.InsufficientBudget.selector);
        executor.execute();
        assertEq(executor.budget(), 9);
        assertEq(executor.lastSuccess(), 0);
    }

    function _market(Currency meme, Currency paired, uint128 liquidity)
        private
        returns (PoolKey memory pool, P0BuybackExecutor executor)
    {
        pool = PoolKey({
            currency0: token0,
            currency1: token1,
            fee: nextFee++,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        hook.configure(pool, paired, 200);
        manager.initialize(pool, SQRT_PRICE_1_1);
        _modify(pool, int256(uint256(liquidity)));
        hook.activate(pool);
        (address observation,,,) = hook.resourceState(pool);
        executor = new P0BuybackExecutor(
            manager, router, ObservationModel(observation), pool, meme, paired, 200
        );
    }

    function _modify(PoolKey memory pool, int256 liquidityDelta) private returns (BalanceDelta) {
        return modifyLiquidityRouter.modifyLiquidity(
            pool,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -600, tickUpper: 600, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ZERO_BYTES
        );
    }

    function _fund(P0BuybackExecutor executor, Currency paired, uint128 amount) private {
        MockERC20(Currency.unwrap(paired)).approve(address(executor), amount);
        executor.fund(amount);
    }
}
