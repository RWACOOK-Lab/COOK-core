// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency, CurrencyLibrary } from "v4-core/src/types/Currency.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { MockERC20 } from "solmate/src/test/utils/mocks/MockERC20.sol";
import { FeeMath } from "../../src/experiments/FeeMath.sol";
import { P0CompositeHook } from "../../src/experiments/P0CompositeHook.sol";
import { RevertingInputQuoter } from "../../src/experiments/RevertingInputQuoter.sol";

contract P0CompositeHookTest is Deployers {
    using CurrencyLibrary for Currency;

    uint160 internal constant EXPECTED_FLAGS = 0x05cc;
    uint160 internal constant SQRT_PRICE_99_100_LOCAL = 78_831_026_366_734_652_303_669_931_531;
    uint160 internal constant SQRT_PRICE_101_100_LOCAL = 79_623_317_895_830_914_510_639_640_423;

    RevertingInputQuoter internal quoter;
    P0CompositeHook internal hook;

    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        quoter = new RevertingInputQuoter(manager);

        P0CompositeHook implementation = new P0CompositeHook(manager, address(quoter));
        address flaggedAddress = address(EXPECTED_FLAGS);
        vm.etch(flaggedAddress, address(implementation).code);
        hook = P0CompositeHook(flaggedAddress);
        assertEq(hook.permissionMask(), EXPECTED_FLAGS);
        hook.setRouter(address(swapRouter));

        key = PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: 3_000,
            tickSpacing: 60,
            hooks: IHooks(flaggedAddress)
        });
        hook.configure(key, currency0, 200);
        manager.initialize(key, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(key, LIQUIDITY_PARAMS, ZERO_BYTES);
        vm.warp(1_000);
        hook.activate(key);
    }

    function test_buyPartialFillChargesOnlyActualPairedInput() external {
        uint256 gross = 1 ether;
        uint256 maximumPoolInput = FeeMath.maxPoolInput(gross, 200);
        IPoolManager.SwapParams memory previewParams = IPoolManager.SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(maximumPoolInput),
            sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        BalanceDelta preview = quoter.quote(key, previewParams, _preflightData());
        uint256 actualPoolInput = uint256(uint128(-preview.amount0()));
        FeeMath.BuyResult memory expected = FeeMath.settleBuy(gross, actualPoolInput, 200);
        uint256 feeBalanceBefore = currency0.balanceOf(address(hook));

        BalanceDelta actual = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -int256(gross),
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(actualPoolInput)
        );

        assertEq(uint256(uint128(-actual.amount0())), expected.spent);
        assertEq(actual.amount1(), preview.amount1());
        assertEq(currency0.balanceOf(address(hook)) - feeBalanceBefore, expected.fee);
        assertGt(expected.unused, 0);
    }

    function test_sellPartialFillChargesPairedOutput() external {
        IPoolManager.SwapParams memory params = IPoolManager.SwapParams({
            zeroForOne: false,
            amountSpecified: -1 ether,
            sqrtPriceLimitX96: SQRT_PRICE_101_100_LOCAL
        });
        BalanceDelta preview = quoter.quote(key, params, _preflightData());
        uint256 pairedOutput = uint256(uint128(preview.amount0()));
        (uint256 expectedFee, uint256 expectedNet) = FeeMath.settleSell(pairedOutput, 200);
        uint256 feeBalanceBefore = currency0.balanceOf(address(hook));

        BalanceDelta actual = swapRouter.swap(
            key,
            params,
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(pairedOutput)
        );

        assertEq(uint256(uint128(actual.amount0())), expectedNet);
        assertEq(actual.amount1(), preview.amount1());
        assertEq(currency0.balanceOf(address(hook)) - feeBalanceBefore, expectedFee);
    }

    function test_buyFeeWorksWhenPairedAssetIsToken1() external {
        PoolKey memory reversed = PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: 500,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        hook.configure(reversed, currency1, 100);
        manager.initialize(reversed, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(reversed, LIQUIDITY_PARAMS, ZERO_BYTES);

        uint256 gross = 1 ether;
        uint256 maximumPoolInput = FeeMath.maxPoolInput(gross, 100);
        IPoolManager.SwapParams memory previewParams = IPoolManager.SwapParams({
            zeroForOne: false,
            amountSpecified: -int256(maximumPoolInput),
            sqrtPriceLimitX96: SQRT_PRICE_101_100_LOCAL
        });
        BalanceDelta preview =
            quoter.quote(reversed, previewParams, abi.encode(uint8(0), uint16(100), uint128(0)));
        uint256 actualPoolInput = uint256(uint128(-preview.amount1()));
        FeeMath.BuyResult memory expected = FeeMath.settleBuy(gross, actualPoolInput, 100);
        uint256 feeBalanceBefore = currency1.balanceOf(address(hook));

        BalanceDelta actual = swapRouter.swap(
            reversed,
            IPoolManager.SwapParams({
                zeroForOne: false,
                amountSpecified: -int256(gross),
                sqrtPriceLimitX96: SQRT_PRICE_101_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            abi.encode(uint8(1), uint16(100), uint128(actualPoolInput))
        );

        assertEq(uint256(uint128(-actual.amount1())), expected.spent);
        assertEq(actual.amount0(), preview.amount0());
        assertEq(currency1.balanceOf(address(hook)) - feeBalanceBefore, expected.fee);
    }

    function test_externalCallerCannotUsePreflightBypass() external {
        vm.expectRevert();
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -1 ether,
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _preflightData()
        );
    }

    function test_executionPayloadCannotBeForgedByUnapprovedRouter() external {
        PoolSwapTest attackerRouter = new PoolSwapTest(manager);
        MockERC20(Currency.unwrap(currency0)).approve(address(attackerRouter), type(uint256).max);
        vm.expectRevert();
        attackerRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -1 ether,
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(1)
        );
    }

    function test_configurationIsOwnerOnlyAndImmutable() external {
        vm.expectRevert(P0CompositeHook.AlreadyConfigured.selector);
        hook.configure(key, currency0, 200);

        vm.prank(address(0xBEEF));
        vm.expectRevert(P0CompositeHook.OnlyOwner.selector);
        hook.configure(key, currency0, 200);
    }

    function test_stateChangeAfterQuoteInvalidatesExecutionPayload() external {
        uint256 gross = 1 ether;
        uint256 maximumPoolInput = FeeMath.maxPoolInput(gross, 200);
        IPoolManager.SwapParams memory previewParams = IPoolManager.SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(maximumPoolInput),
            sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        BalanceDelta stalePreview = quoter.quote(key, previewParams, _preflightData());
        uint256 stalePoolInput = uint256(uint128(-stalePreview.amount0()));

        uint256 interveningGross = 1e15;
        uint256 interveningMaximum = FeeMath.maxPoolInput(interveningGross, 200);
        IPoolManager.SwapParams memory interveningPreviewParams = IPoolManager.SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(interveningMaximum),
            sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        BalanceDelta interveningPreview =
            quoter.quote(key, interveningPreviewParams, _preflightData());
        uint256 interveningPoolInput = uint256(uint128(-interveningPreview.amount0()));
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -int256(interveningGross),
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(interveningPoolInput)
        );

        vm.expectRevert();
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -int256(gross),
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(stalePoolInput)
        );
    }

    function test_preflightDoesNotDoubleCountTimeAndExecutionCheckpointsOnce() external {
        vm.warp(1_060);
        uint256 maximumPoolInput = FeeMath.maxPoolInput(1 ether, 200);
        IPoolManager.SwapParams memory previewParams = IPoolManager.SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(maximumPoolInput),
            sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        BalanceDelta preview = quoter.quote(key, previewParams, _preflightData());
        (,,, uint256 afterPreviewSeconds) = hook.resourceState(key);
        assertEq(afterPreviewSeconds, 0);

        uint256 actualPoolInput = uint256(uint128(-preview.amount0()));
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true,
                amountSpecified: -1 ether,
                sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            _executionData(actualPoolInput)
        );
        (,,, uint256 afterExecutionSeconds) = hook.resourceState(key);
        assertEq(afterExecutionSeconds, 60);
    }

    function _preflightData() private pure returns (bytes memory) {
        return abi.encode(uint8(0), uint16(200), uint128(0));
    }

    function _executionData(uint256 expectedPoolAmount) private pure returns (bytes memory) {
        return abi.encode(uint8(1), uint16(200), uint128(expectedPoolAmount));
    }
}
