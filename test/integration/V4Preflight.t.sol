// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency, CurrencyLibrary } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { RevertingInputQuoter } from "../../src/experiments/RevertingInputQuoter.sol";

contract V4PreflightTest is Deployers {
    using PoolIdLibrary for *;
    using StateLibrary for IPoolManager;
    using CurrencyLibrary for Currency;

    RevertingInputQuoter internal quoter;
    uint160 internal constant SQRT_PRICE_99_100_LOCAL = 78_831_026_366_734_652_303_669_931_531;

    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        (key,) = initPoolAndAddLiquidity(
            currency0, currency1, IHooks(address(0)), 3_000, SQRT_PRICE_1_1
        );
        quoter = new RevertingInputQuoter(manager);
    }

    function test_preflightLeavesNoPoolOrAssetState() external {
        IPoolManager.SwapParams memory params = IPoolManager.SwapParams({
            zeroForOne: true, amountSpecified: -1e18, sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        (uint160 priceBefore, int24 tickBefore,,) = manager.getSlot0(key.toId());
        uint256 manager0Before = currency0.balanceOf(address(manager));
        uint256 manager1Before = currency1.balanceOf(address(manager));

        BalanceDelta preview = quoter.quote(key, params);

        (uint160 priceAfter, int24 tickAfter,,) = manager.getSlot0(key.toId());
        assertEq(priceAfter, priceBefore);
        assertEq(tickAfter, tickBefore);
        assertEq(currency0.balanceOf(address(manager)), manager0Before);
        assertEq(currency1.balanceOf(address(manager)), manager1Before);
        assertLt(preview.amount0(), 0);
        assertGt(preview.amount1(), 0);
        assertGt(preview.amount0(), params.amountSpecified);
    }

    function test_previewMatchesImmediateRealExecution() external {
        IPoolManager.SwapParams memory params = IPoolManager.SwapParams({
            zeroForOne: true, amountSpecified: -1e18, sqrtPriceLimitX96: SQRT_PRICE_99_100_LOCAL
        });
        BalanceDelta preview = quoter.quote(key, params);
        BalanceDelta actual = swapRouter.swap(
            key,
            params,
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            bytes("")
        );
        assertEq(BalanceDelta.unwrap(actual), BalanceDelta.unwrap(preview));
    }
}
