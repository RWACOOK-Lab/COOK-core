// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IUnlockCallback } from "v4-core/src/interfaces/callback/IUnlockCallback.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";

/// @notice P0-only on-chain preflight primitive. The swap is deliberately
/// reverted and the exact caller delta is authenticated by a custom selector.
contract RevertingInputQuoter is IUnlockCallback {
    IPoolManager public immutable manager;

    error QuoteDelta(int256 delta);
    error InvalidQuotePayload();
    error QuoteDidNotRevert();
    error OnlyPoolManager();

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    function quote(PoolKey calldata key, IPoolManager.SwapParams calldata params)
        external
        returns (BalanceDelta delta)
    {
        return quote(key, params, bytes("COOK_P0_PREFLIGHT"));
    }

    function quote(
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes memory hookData
    ) public returns (BalanceDelta delta) {
        if (params.amountSpecified >= 0) revert InvalidQuotePayload();
        try manager.unlock(abi.encode(key, params, hookData)) returns (bytes memory) {
            revert QuoteDidNotRevert();
        } catch (bytes memory reason) {
            if (reason.length != 36) revert InvalidQuotePayload();
            bytes4 selector;
            int256 rawDelta;
            assembly ("memory-safe") {
                selector := mload(add(reason, 0x20))
                rawDelta := mload(add(reason, 0x24))
            }
            if (selector != QuoteDelta.selector) revert InvalidQuotePayload();
            delta = BalanceDelta.wrap(rawDelta);
        }
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        (PoolKey memory key, IPoolManager.SwapParams memory params, bytes memory hookData) =
            abi.decode(data, (PoolKey, IPoolManager.SwapParams, bytes));
        BalanceDelta delta = manager.swap(key, params, hookData);
        revert QuoteDelta(BalanceDelta.unwrap(delta));
    }
}

