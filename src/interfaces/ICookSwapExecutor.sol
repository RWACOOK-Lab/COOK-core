// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookCore } from "./ICookCore.sol";
import { CookTypes } from "../types/CookTypes.sol";

/// @notice Core-owned V4 locker seam. Users call Core but approve this adapter for inputs.
interface ICookSwapExecutor {
    function preview(
        PoolKey calldata key,
        uint16 tradeFeeBps,
        bool memeIsToken0,
        ICookCore.ExactInputParams calldata params
    ) external returns (ICookCore.SwapPreview memory result, CookTypes.SwapSegment[] memory route);

    function execute(
        PoolKey calldata key,
        address payer,
        bool memeIsToken0,
        uint16 tradeFeeBps,
        ICookCore.ExactInputParams calldata params,
        ICookCore.SwapPreview calldata expected,
        CookTypes.SwapSegment[] calldata route,
        uint256 cumulativeTradeFees
    ) external returns (ICookCore.SwapPreview memory result);

    /// @dev Core pre-funds `target` paired units. The executor spends at most
    /// that amount, returns the unused paired asset, and sends MEME to Core.
    function executeBuyback(
        PoolKey calldata key,
        address token,
        bool memeIsToken0,
        uint128 target,
        uint160 sqrtPriceLimitX96
    ) external returns (uint128 spent, uint128 received);

    function core() external view returns (address);
    function poolManager() external view returns (IPoolManager);
}
