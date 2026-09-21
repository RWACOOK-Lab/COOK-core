// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IUnlockCallback } from "v4-core/src/interfaces/callback/IUnlockCallback.sol";
import { IERC20Minimal } from "v4-core/src/interfaces/external/IERC20Minimal.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency, CurrencyLibrary } from "v4-core/src/types/Currency.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { FeeMath } from "./FeeMath.sol";
import { RevertingInputQuoter } from "./RevertingInputQuoter.sol";

/// @notice P0-only router proving the atomic quote -> execute -> settle path.
/// It intentionally supports exact-input ERC20 swaps only.
contract P0ExactInputRouter is IUnlockCallback {
    using CurrencyLibrary for Currency;

    uint8 internal constant MODE_PREFLIGHT = 0;
    uint8 internal constant MODE_EXECUTE = 1;

    IPoolManager public immutable manager;
    RevertingInputQuoter public immutable quoter;

    bool private entered;

    struct ExactInputParams {
        PoolKey key;
        bool zeroForOne;
        uint128 grossAmountIn;
        uint128 minAmountOut;
        uint160 sqrtPriceLimitX96;
        uint40 deadline;
        uint16 feeBps;
        address recipient;
    }

    struct CallbackData {
        address payer;
        ExactInputParams params;
        uint128 expectedPoolAmount;
        int256 expectedDelta;
    }

    error OnlyPoolManager();
    error ReentrantCall();
    error DeadlineExpired();
    error InvalidRecipient();
    error InvalidSwap();
    error NativeCurrencyUnsupported();
    error InsufficientOutput(uint256 minimum, uint256 actual);
    error PreviewMismatch(int256 expected, int256 actual);
    error TransferFromFailed();

    constructor(IPoolManager manager_, RevertingInputQuoter quoter_) {
        manager = manager_;
        quoter = quoter_;
    }

    modifier nonReentrant() {
        if (entered) revert ReentrantCall();
        entered = true;
        _;
        entered = false;
    }

    function exactInput(ExactInputParams calldata params)
        external
        nonReentrant
        returns (BalanceDelta delta)
    {
        delta = _exactInput(params, msg.sender);
    }

    function batchExactInput(ExactInputParams[] calldata params)
        external
        nonReentrant
        returns (BalanceDelta[] memory deltas)
    {
        uint256 length = params.length;
        deltas = new BalanceDelta[](length);
        for (uint256 i; i < length; ++i) {
            deltas[i] = _exactInput(params[i], msg.sender);
        }
    }

    function _exactInput(ExactInputParams calldata params, address payer)
        private
        returns (BalanceDelta delta)
    {
        if (block.timestamp > params.deadline) revert DeadlineExpired();
        if (params.recipient == address(0)) revert InvalidRecipient();
        if (params.grossAmountIn == 0) revert InvalidSwap();
        if (params.key.currency0.isAddressZero() || params.key.currency1.isAddressZero()) {
            revert NativeCurrencyUnsupported();
        }

        Currency input = params.zeroForOne ? params.key.currency0 : params.key.currency1;
        bool buy = input == _pairedAsset(params.key);
        uint256 quotedInput =
            buy ? FeeMath.maxPoolInput(params.grossAmountIn, params.feeBps) : params.grossAmountIn;
        IPoolManager.SwapParams memory quoteParams = IPoolManager.SwapParams({
            zeroForOne: params.zeroForOne,
            amountSpecified: -int256(quotedInput),
            sqrtPriceLimitX96: params.sqrtPriceLimitX96
        });
        BalanceDelta preview = quoter.quote(
            params.key, quoteParams, abi.encode(MODE_PREFLIGHT, params.feeBps, uint128(0))
        );

        int128 previewInput = params.zeroForOne ? preview.amount0() : preview.amount1();
        int128 previewOutput = params.zeroForOne ? preview.amount1() : preview.amount0();
        if (previewInput >= 0 || previewOutput <= 0) revert InvalidSwap();

        uint128 expectedPoolAmount = buy ? uint128(-previewInput) : uint128(previewOutput);
        int256 expectedDelta = _expectedDelta(params, preview, buy, expectedPoolAmount);

        delta = abi.decode(
            manager.unlock(
                abi.encode(
                    CallbackData({
                        payer: payer,
                        params: params,
                        expectedPoolAmount: expectedPoolAmount,
                        expectedDelta: expectedDelta
                    })
                )
            ),
            (BalanceDelta)
        );
    }

    function unlockCallback(bytes calldata rawData) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        CallbackData memory data = abi.decode(rawData, (CallbackData));
        ExactInputParams memory params = data.params;

        BalanceDelta delta = manager.swap(
            params.key,
            IPoolManager.SwapParams({
                zeroForOne: params.zeroForOne,
                amountSpecified: -int256(uint256(params.grossAmountIn)),
                sqrtPriceLimitX96: params.sqrtPriceLimitX96
            }),
            abi.encode(MODE_EXECUTE, params.feeBps, data.expectedPoolAmount)
        );
        int256 rawDelta = BalanceDelta.unwrap(delta);
        if (rawDelta != data.expectedDelta) {
            revert PreviewMismatch(data.expectedDelta, rawDelta);
        }

        int128 amount0 = delta.amount0();
        int128 amount1 = delta.amount1();
        if (amount0 < 0) _settle(params.key.currency0, data.payer, uint128(-amount0));
        if (amount1 < 0) _settle(params.key.currency1, data.payer, uint128(-amount1));
        if (amount0 > 0) _take(params.key.currency0, params.recipient, uint128(amount0));
        if (amount1 > 0) _take(params.key.currency1, params.recipient, uint128(amount1));

        uint256 output = uint256(uint128(params.zeroForOne ? amount1 : amount0));
        if (output < params.minAmountOut) {
            revert InsufficientOutput(params.minAmountOut, output);
        }
        return abi.encode(delta);
    }

    function _expectedDelta(
        ExactInputParams calldata params,
        BalanceDelta preview,
        bool buy,
        uint128 expectedPoolAmount
    ) private pure returns (int256) {
        int128 amount0 = preview.amount0();
        int128 amount1 = preview.amount1();
        if (buy) {
            FeeMath.BuyResult memory result =
                FeeMath.settleBuy(params.grossAmountIn, expectedPoolAmount, params.feeBps);
            if (params.zeroForOne) amount0 = -int128(uint128(result.spent));
            else amount1 = -int128(uint128(result.spent));
        } else {
            (, uint256 netOutput) = FeeMath.settleSell(expectedPoolAmount, params.feeBps);
            if (params.zeroForOne) amount1 = int128(uint128(netOutput));
            else amount0 = int128(uint128(netOutput));
        }
        return BalanceDelta.unwrap(BalanceDelta.wrap(_pack(amount0, amount1)));
    }

    function _pairedAsset(PoolKey calldata key) private view returns (Currency pairedAsset) {
        pairedAsset = P0HookConfigReader(address(key.hooks)).pairedAssetFor(key.toId());
    }

    function _settle(Currency currency, address payer, uint256 amount) private {
        manager.sync(currency);
        // Both public entry points set payer to their own msg.sender before the manager callback.
        IERC20Minimal token = IERC20Minimal(Currency.unwrap(currency));
        // forge-lint: disable-next-line(arbitrary-send-erc20)
        bool success = token.transferFrom(payer, address(manager), amount);
        if (!success) revert TransferFromFailed();
        manager.settle();
    }

    function _take(Currency currency, address recipient, uint256 amount) private {
        manager.take(currency, recipient, amount);
    }

    function _pack(int128 amount0, int128 amount1) private pure returns (int256 packed) {
        assembly ("memory-safe") {
            packed := or(shl(128, amount0), and(amount1, 0xffffffffffffffffffffffffffffffff))
        }
    }
}

interface P0HookConfigReader {
    function pairedAssetFor(PoolId id) external view returns (Currency);
}
