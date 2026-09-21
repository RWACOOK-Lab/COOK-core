// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { PoolSwapTest } from "v4-core/src/test/PoolSwapTest.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";

/// @notice E01 baseline: deploys the pinned real V4 PoolManager, initializes a
/// pool, settles liquidity and executes swaps in both directions.
contract V4SettlementTest is Deployers {
    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        (key,) = initPoolAndAddLiquidity(
            currency0, currency1, IHooks(address(0)), 3_000, SQRT_PRICE_1_1
        );
    }

    function test_exactInputSettlesAgainstRealPoolManager() external {
        BalanceDelta forward = swap(key, true, -1e12, bytes(""));
        assertLt(forward.amount0(), 0);
        assertGt(forward.amount1(), 0);

        BalanceDelta reverse = swap(key, false, -1e12, bytes(""));
        assertGt(reverse.amount0(), 0);
        assertLt(reverse.amount1(), 0);
    }

    function test_priceLimitProducesPartialFill() external {
        uint160 closeLimit = SQRT_PRICE_1_1 - 1;
        BalanceDelta delta = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1e18, sqrtPriceLimitX96: closeLimit
            }),
            PoolSwapTest.TestSettings({ takeClaims: false, settleUsingBurn: false }),
            bytes("")
        );
        uint256 actualInput = uint256(uint128(-delta.amount0()));
        assertGt(actualInput, 0);
        assertLt(actualInput, 1e18);
    }
}
