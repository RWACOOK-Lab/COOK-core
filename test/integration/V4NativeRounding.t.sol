// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";

/// @notice V03 evidence for the native Q128 fee-growth rounding behavior.
contract V4NativeRoundingTest is Deployers {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    IPoolManager.ModifyLiquidityParams internal tinyPosition = IPoolManager.ModifyLiquidityParams({
        tickLower: -120, tickUpper: 120, liquidityDelta: 3, salt: bytes32(uint256(7))
    });

    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        (key,) = initPool(currency0, currency1, IHooks(address(0)), 3_000, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(key, tinyPosition, ZERO_BYTES);
    }

    function test_pokingEveryDonationLosesAllSubUnitFees() external {
        int256 collected;
        for (uint256 i; i < 100; i++) {
            donateRouter.donate(key, 1, 0, ZERO_BYTES);
            BalanceDelta delta = modifyLiquidityRouter.modifyLiquidity(key, _poke(), ZERO_BYTES);
            collected += delta.amount0();
        }
        assertEq(collected, 0);
    }

    function test_batchedPokeCollectsNinetyNine() external {
        for (uint256 i; i < 100; i++) {
            donateRouter.donate(key, 1, 0, ZERO_BYTES);
        }
        BalanceDelta delta = modifyLiquidityRouter.modifyLiquidity(key, _poke(), ZERO_BYTES);
        assertEq(delta.amount0(), 99);
    }

    function test_newPositionCannotClaimFeesDonatedBeforeItJoined() external {
        donateRouter.donate(key, 100, 0, ZERO_BYTES);
        IPoolManager.ModifyLiquidityParams memory newcomer = IPoolManager.ModifyLiquidityParams({
            tickLower: -120, tickUpper: 120, liquidityDelta: 3, salt: bytes32(uint256(8))
        });
        modifyLiquidityRouter.modifyLiquidity(key, newcomer, ZERO_BYTES);

        BalanceDelta incumbentFees = modifyLiquidityRouter.modifyLiquidity(key, _poke(), ZERO_BYTES);
        newcomer.liquidityDelta = 0;
        BalanceDelta newcomerFees = modifyLiquidityRouter.modifyLiquidity(key, newcomer, ZERO_BYTES);
        assertEq(incumbentFees.amount0(), 99);
        assertEq(newcomerFees.amount0(), 0);
    }

    function test_zeroLiquidityDeltaClaimsFeesWithoutMovingPrincipal() external {
        donateRouter.donate(key, 100, 0, ZERO_BYTES);
        BalanceDelta delta = modifyLiquidityRouter.modifyLiquidity(key, _poke(), ZERO_BYTES);
        assertEq(delta.amount0(), 99);
        assertEq(delta.amount1(), 0);
        (uint128 liquidity,,) = manager.getPositionInfo(
            key.toId(),
            address(modifyLiquidityRouter),
            tinyPosition.tickLower,
            tinyPosition.tickUpper,
            tinyPosition.salt
        );
        assertEq(liquidity, 3);
    }

    function _poke() private view returns (IPoolManager.ModifyLiquidityParams memory params) {
        params = tinyPosition;
        params.liquidityDelta = 0;
    }
}
