// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20Minimal } from "v4-core/src/interfaces/external/IERC20Minimal.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { BuybackMath } from "./BuybackMath.sol";
import { ObservationModel } from "./ObservationModel.sol";
import { P0ExactInputRouter } from "./P0ExactInputRouter.sol";

/// @notice P0-only executor proving budget snapshot, exact sqrt-price limits,
/// atomic minimum spend, cooldown and true burn through the standard route.
contract P0BuybackExecutor {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    IPoolManager public immutable manager;
    P0ExactInputRouter public immutable router;
    ObservationModel public immutable observation;
    Currency public immutable meme;
    Currency public immutable paired;
    uint16 public immutable feeBps;
    bool public immutable memeIsToken0;

    PoolKey internal key;
    uint128 public budget;
    uint40 public lastSuccess;
    uint256 public totalBurned;

    error InvalidMarket();
    error InsufficientBudget();
    error CooldownActive();
    error MinimumSpendNotMet(uint256 minimum, uint256 actual);
    error TransferFailed();

    constructor(
        IPoolManager manager_,
        P0ExactInputRouter router_,
        ObservationModel observation_,
        PoolKey memory key_,
        Currency meme_,
        Currency paired_,
        uint16 feeBps_
    ) {
        bool meme0 = meme_ == key_.currency0 && paired_ == key_.currency1;
        bool meme1 = meme_ == key_.currency1 && paired_ == key_.currency0;
        if (!meme0 && !meme1) revert InvalidMarket();
        manager = manager_;
        router = router_;
        observation = observation_;
        key = key_;
        meme = meme_;
        paired = paired_;
        feeBps = feeBps_;
        memeIsToken0 = meme0;
        if (!IERC20Minimal(Currency.unwrap(paired_)).approve(address(router_), type(uint256).max)) {
            revert TransferFailed();
        }
    }

    function poolKey() external view returns (PoolKey memory) {
        return key;
    }

    function fund(uint128 amount) external {
        if (amount == 0) return;
        uint256 nextBudget = uint256(budget) + amount;
        if (nextBudget > type(uint128).max) revert InsufficientBudget();
        bool success =
            IERC20Minimal(Currency.unwrap(paired)).transferFrom(msg.sender, address(this), amount);
        if (!success) revert TransferFailed();
        budget = uint128(nextBudget);
    }

    function execute() external returns (uint256 spent, uint256 burned) {
        uint40 timestamp = uint40(block.timestamp);
        if (lastSuccess != 0 && timestamp - lastSuccess < 300) revert CooldownActive();

        uint256 snapshot = budget;
        (uint256 minimum, uint256 target) = BuybackMath.spendBounds(snapshot);
        if (minimum == 0 || target < minimum) revert InsufficientBudget();

        int24 meanTick = observation.consult(timestamp);
        uint160 twapSqrtPriceX96 = TickMath.getSqrtPriceAtTick(meanTick);
        (uint160 startSqrtPriceX96,,,) = manager.getSlot0(key.toId());
        uint160 limit =
            BuybackMath.exactSqrtPriceLimit(twapSqrtPriceX96, startSqrtPriceX96, memeIsToken0);

        BalanceDelta delta = router.exactInput(
            P0ExactInputRouter.ExactInputParams({
                key: key,
                zeroForOne: !memeIsToken0,
                grossAmountIn: uint128(target),
                minAmountOut: 1,
                sqrtPriceLimitX96: limit,
                deadline: timestamp,
                feeBps: feeBps,
                recipient: address(this)
            })
        );
        int128 pairedDelta = memeIsToken0 ? delta.amount1() : delta.amount0();
        int128 memeDelta = memeIsToken0 ? delta.amount0() : delta.amount1();
        spent = uint256(uint128(-pairedDelta));
        burned = uint256(uint128(memeDelta));
        if (spent < minimum) revert MinimumSpendNotMet(minimum, spent);
        budget = uint128(snapshot - spent);
        IBurnableToken(Currency.unwrap(meme)).burn(burned);
        totalBurned += burned;
        lastSuccess = timestamp;
    }
}

interface IBurnableToken {
    function burn(uint256 amount) external;
}
