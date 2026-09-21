// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookCore } from "./interfaces/ICookCore.sol";
import { ICookCoreSwapCallbacks } from "./interfaces/ICookCoreSwapCallbacks.sol";
import { ICookSwapExecutor } from "./interfaces/ICookSwapExecutor.sol";
import { CookFeeMath } from "./libraries/CookFeeMath.sol";
import { CookMath } from "./libraries/CookMath.sol";
import { CookSafeTransfer } from "./libraries/CookSafeTransfer.sol";
import { CookTypes } from "./types/CookTypes.sol";

/// @notice Stateless V4 locker used exclusively by its immutable CookCore.
contract CookSwapExecutor is ICookSwapExecutor {
    using BalanceDeltaLibrary for BalanceDelta;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    struct CallbackData {
        CookTypes.SwapMode mode;
        PoolKey key;
        uint16 tradeFeeBps;
        bool memeIsToken0;
        address payer;
        ICookCore.ExactInputParams params;
        ICookCore.SwapPreview expected;
    }

    address public immutable override core;
    IPoolManager public immutable override poolManager;

    error UnauthorizedCore();
    error UnauthorizedCallback();
    error SwapQuote(int256 delta, uint160 sqrtPriceAfterX96);

    constructor(address core_, IPoolManager poolManager_) {
        if (core_ == address(0) || address(poolManager_) == address(0)) revert UnauthorizedCore();
        core = core_;
        poolManager = poolManager_;
    }

    function preview(
        PoolKey calldata key,
        uint16 tradeFeeBps,
        bool memeIsToken0,
        ICookCore.ExactInputParams calldata params
    ) external override returns (ICookCore.SwapPreview memory result) {
        if (msg.sender != core) revert UnauthorizedCore();
        CallbackData memory callback;
        callback.mode = CookTypes.SwapMode.Preview;
        callback.key = key;
        callback.tradeFeeBps = tradeFeeBps;
        callback.memeIsToken0 = memeIsToken0;
        callback.params = params;
        try poolManager.unlock(abi.encode(callback)) returns (bytes memory) {
            revert ICookCore.PreviewMismatch();
        } catch (bytes memory reason) {
            (BalanceDelta delta, uint160 sqrtPriceAfterX96) = _decodeQuote(reason);
            result = _buildPreview(params, tradeFeeBps, memeIsToken0, delta, sqrtPriceAfterX96);
        }
    }

    function execute(
        PoolKey calldata key,
        address payer,
        bool memeIsToken0,
        ICookCore.ExactInputParams calldata params,
        ICookCore.SwapPreview calldata expected
    ) external override returns (ICookCore.SwapPreview memory result) {
        if (msg.sender != core) revert UnauthorizedCore();
        CallbackData memory callback = CallbackData({
            mode: CookTypes.SwapMode.Execute,
            key: key,
            tradeFeeBps: 0,
            memeIsToken0: memeIsToken0,
            payer: payer,
            params: params,
            expected: expected
        });
        result = abi.decode(poolManager.unlock(abi.encode(callback)), (ICookCore.SwapPreview));
    }

    function executeBuyback(
        PoolKey calldata key,
        address token,
        bool memeIsToken0,
        uint128 target,
        uint160 sqrtPriceLimitX96
    ) external override returns (uint128 spent, uint128 received) {
        if (msg.sender != core) revert UnauthorizedCore();
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: token,
            grossAmountIn: target,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: sqrtPriceLimitX96,
            deadline: 0,
            recipient: core,
            buyMeme: true
        });
        CallbackData memory callback;
        callback.mode = CookTypes.SwapMode.Buyback;
        callback.key = key;
        callback.memeIsToken0 = memeIsToken0;
        callback.params = params;
        (spent, received) = abi.decode(poolManager.unlock(abi.encode(callback)), (uint128, uint128));

        uint256 unused = uint256(target) - spent;
        if (unused != 0) {
            Currency paired = memeIsToken0 ? key.currency1 : key.currency0;
            _safeTransfer(Currency.unwrap(paired), core, unused);
        }
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory result) {
        if (msg.sender != address(poolManager)) revert UnauthorizedCallback();
        CallbackData memory callback = abi.decode(data, (CallbackData));
        if (callback.mode == CookTypes.SwapMode.Preview) return _previewCallback(callback);
        if (callback.mode == CookTypes.SwapMode.Execute) return _executeCallback(callback);
        if (callback.mode == CookTypes.SwapMode.Buyback) return _buybackCallback(callback);
        revert UnauthorizedCallback();
    }

    function _previewCallback(CallbackData memory callback) private returns (bytes memory) {
        ICookCore.ExactInputParams memory params = callback.params;
        uint256 poolInput = params.buyMeme
            ? CookFeeMath.maximumPoolInput(params.grossAmountIn, callback.tradeFeeBps)
            : params.grossAmountIn;
        if (poolInput == 0) revert ICookCore.ZeroExecution();
        BalanceDelta delta = poolManager.swap(
            callback.key,
            IPoolManager.SwapParams({
                zeroForOne: _zeroForOne(callback.memeIsToken0, params.buyMeme),
                amountSpecified: -int256(poolInput),
                sqrtPriceLimitX96: params.sqrtPriceLimitX96
            }),
            _hookData(params.token, CookTypes.SwapMode.Preview, 0)
        );
        (uint160 sqrtPriceAfterX96,,,) = poolManager.getSlot0(callback.key.toId());
        revert SwapQuote(BalanceDelta.unwrap(delta), sqrtPriceAfterX96);
    }

    function _executeCallback(CallbackData memory callback) private returns (bytes memory result) {
        ICookCore.ExactInputParams memory params = callback.params;
        uint128 expectedPoolAmount = _expectedPoolAmount(callback.expected, params.buyMeme);
        bool zeroForOne = _zeroForOne(callback.memeIsToken0, params.buyMeme);
        BalanceDelta delta = poolManager.swap(
            callback.key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(uint256(params.grossAmountIn)),
                sqrtPriceLimitX96: params.sqrtPriceLimitX96
            }),
            _hookData(params.token, CookTypes.SwapMode.Execute, expectedPoolAmount)
        );

        int128 inputDelta = zeroForOne ? delta.amount0() : delta.amount1();
        int128 outputDelta = zeroForOne ? delta.amount1() : delta.amount0();
        if (
            inputDelta != -int128(int256(uint256(callback.expected.actualAmountIn)))
                || outputDelta != int128(int256(uint256(callback.expected.amountOut)))
        ) revert ICookCore.PreviewMismatch();

        Currency input = zeroForOne ? callback.key.currency0 : callback.key.currency1;
        Currency output = zeroForOne ? callback.key.currency1 : callback.key.currency0;
        _settleFrom(input, callback.payer, callback.expected.actualAmountIn);
        if (params.buyMeme) {
            // Materialize after the trusted CookToken output updates eligible supply.
            // Sell input already updates supply during `_settleFrom`; its untrusted
            // paired-asset output remains after accounting to avoid reentrancy.
            poolManager.take(output, params.recipient, callback.expected.amountOut);
            ICookCoreSwapCallbacks(core)
                .materializeTradeFee(params.token, callback.expected.cookFee);
        } else {
            ICookCoreSwapCallbacks(core)
                .materializeTradeFee(params.token, callback.expected.cookFee);
            poolManager.take(output, params.recipient, callback.expected.amountOut);
        }

        (uint160 sqrtPriceAfterX96,,,) = poolManager.getSlot0(callback.key.toId());
        if (sqrtPriceAfterX96 != callback.expected.sqrtPriceAfterX96) {
            revert ICookCore.PreviewMismatch();
        }
        result = abi.encode(callback.expected);
    }

    function _buybackCallback(CallbackData memory callback) private returns (bytes memory result) {
        ICookCore.ExactInputParams memory params = callback.params;
        bool zeroForOne = _zeroForOne(callback.memeIsToken0, true);
        BalanceDelta delta = poolManager.swap(
            callback.key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(uint256(params.grossAmountIn)),
                sqrtPriceLimitX96: params.sqrtPriceLimitX96
            }),
            _hookData(params.token, CookTypes.SwapMode.Buyback, params.grossAmountIn)
        );

        int128 inputDelta = zeroForOne ? delta.amount0() : delta.amount1();
        int128 outputDelta = zeroForOne ? delta.amount1() : delta.amount0();
        if (inputDelta >= 0 || outputDelta <= 0) revert ICookCore.ZeroExecution();
        uint128 spent = CookMath.toUint128(uint256(-int256(inputDelta)));
        uint128 received = CookMath.toUint128(uint256(int256(outputDelta)));
        if (spent > params.grossAmountIn) revert ICookCore.PreviewMismatch();

        Currency input = zeroForOne ? callback.key.currency0 : callback.key.currency1;
        Currency output = zeroForOne ? callback.key.currency1 : callback.key.currency0;
        _settleOwned(input, spent);
        poolManager.take(output, core, received);
        result = abi.encode(spent, received);
    }

    function _buildPreview(
        ICookCore.ExactInputParams calldata params,
        uint16 tradeFeeBps,
        bool memeIsToken0,
        BalanceDelta delta,
        uint160 sqrtPriceAfterX96
    ) private pure returns (ICookCore.SwapPreview memory result) {
        bool zeroForOne = _zeroForOne(memeIsToken0, params.buyMeme);
        int128 signedInput = zeroForOne ? delta.amount0() : delta.amount1();
        int128 signedOutput = zeroForOne ? delta.amount1() : delta.amount0();
        if (signedInput >= 0 || signedOutput <= 0) revert ICookCore.ZeroExecution();

        uint256 poolInput = uint256(-int256(signedInput));
        uint256 poolOutput = uint256(int256(signedOutput));
        if (poolInput > params.grossAmountIn) revert ICookCore.PreviewMismatch();
        if (params.buyMeme) {
            CookFeeMath.BuyResult memory buy =
                CookFeeMath.settleBuy(params.grossAmountIn, poolInput, tradeFeeBps);
            result = ICookCore.SwapPreview({
                actualAmountIn: CookMath.toUint128(buy.spent),
                amountOut: CookMath.toUint128(poolOutput),
                cookFee: CookMath.toUint128(buy.fee),
                unusedAmountIn: CookMath.toUint128(buy.unused),
                sqrtPriceAfterX96: sqrtPriceAfterX96
            });
        } else {
            (uint256 fee, uint256 netOutput) = CookFeeMath.settleSell(poolOutput, tradeFeeBps);
            result = ICookCore.SwapPreview({
                actualAmountIn: CookMath.toUint128(poolInput),
                amountOut: CookMath.toUint128(netOutput),
                cookFee: CookMath.toUint128(fee),
                unusedAmountIn: CookMath.toUint128(params.grossAmountIn - poolInput),
                sqrtPriceAfterX96: sqrtPriceAfterX96
            });
        }
    }

    function _decodeQuote(bytes memory reason)
        private
        pure
        returns (BalanceDelta delta, uint160 sqrtPriceAfterX96)
    {
        bytes4 selector;
        int256 rawDelta;
        if (reason.length == 68) {
            assembly ("memory-safe") {
                selector := mload(add(reason, 0x20))
                rawDelta := mload(add(reason, 0x24))
                sqrtPriceAfterX96 := mload(add(reason, 0x44))
            }
        }
        if (selector != SwapQuote.selector) {
            assembly ("memory-safe") {
                revert(add(reason, 0x20), mload(reason))
            }
        }
        delta = BalanceDelta.wrap(rawDelta);
    }

    function _expectedPoolAmount(ICookCore.SwapPreview memory expected, bool buyMeme)
        private
        pure
        returns (uint128 amount)
    {
        uint256 value = buyMeme
            ? uint256(expected.actualAmountIn) - expected.cookFee
            : uint256(expected.amountOut) + expected.cookFee;
        amount = CookMath.toUint128(value);
        if (amount == 0) revert ICookCore.ZeroExecution();
    }

    function _zeroForOne(bool memeIsToken0, bool buyMeme) private pure returns (bool) {
        return buyMeme ? !memeIsToken0 : memeIsToken0;
    }

    function _hookData(address token, CookTypes.SwapMode mode, uint128 expectedPoolAmount)
        private
        pure
        returns (bytes memory)
    {
        return abi.encode(
            CookTypes.SwapHookData({
                token: token, mode: mode, expectedPoolAmount: expectedPoolAmount
            })
        );
    }

    function _settleFrom(Currency currency, address payer, uint256 amount) private {
        poolManager.sync(currency);
        address asset = Currency.unwrap(currency);
        if (!CookSafeTransfer.transferFrom(asset, payer, address(poolManager), amount)) {
            revert ICookCore.AssetTransferFailed();
        }
        if (poolManager.settle() != amount) revert ICookCore.AssetTransferFailed();
    }

    function _settleOwned(Currency currency, uint256 amount) private {
        poolManager.sync(currency);
        _safeTransfer(Currency.unwrap(currency), address(poolManager), amount);
        if (poolManager.settle() != amount) revert ICookCore.AssetTransferFailed();
    }

    function _safeTransfer(address asset, address recipient, uint256 amount) private {
        if (!CookSafeTransfer.transfer(asset, recipient, amount)) {
            revert ICookCore.AssetTransferFailed();
        }
    }
}
