// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import {
    BalanceDelta,
    BalanceDeltaLibrary,
    toBalanceDelta
} from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { ICookCore } from "./interfaces/ICookCore.sol";
import { ICookCoreSwapCallbacks } from "./interfaces/ICookCoreSwapCallbacks.sol";
import { ICookSwapExecutor } from "./interfaces/ICookSwapExecutor.sol";
import { CookFeeMath } from "./libraries/CookFeeMath.sol";
import { CookConstants } from "./libraries/CookConstants.sol";
import { CookMath } from "./libraries/CookMath.sol";
import { CookSafeTransfer } from "./libraries/CookSafeTransfer.sol";
import { CookSegmentMath } from "./libraries/CookSegmentMath.sol";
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
        CookTypes.SwapSegment[] route;
        uint128 lpAllocation;
    }

    struct SegmentTotals {
        uint256 inputRemaining;
        uint256 output;
        uint256 pairedCovered;
        uint256 donated;
    }

    address public immutable override core;
    IPoolManager public immutable override poolManager;

    error UnauthorizedCore();
    error UnauthorizedCallback();
    error SwapQuote(int256 delta, uint160 sqrtPriceAfterX96, CookTypes.SwapSegment[] route);

    uint256 internal constant MAX_SWAP_SEGMENTS = 16;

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
    )
        external
        override
        returns (ICookCore.SwapPreview memory result, CookTypes.SwapSegment[] memory route)
    {
        if (msg.sender != core) {
            revert UnauthorizedCore();
        }
        CallbackData memory callback;
        callback.mode = CookTypes.SwapMode.Preview;
        callback.key = key;
        callback.tradeFeeBps = tradeFeeBps;
        callback.memeIsToken0 = memeIsToken0;
        callback.params = params;
        try poolManager.unlock(abi.encode(callback)) returns (bytes memory) {
            revert ICookCore.PreviewMismatch();
        } catch (bytes memory reason) {
            BalanceDelta delta;
            uint160 sqrtPriceAfterX96;
            (delta, sqrtPriceAfterX96, route) = _decodeQuote(reason);
            result = _buildPreview(params, tradeFeeBps, memeIsToken0, delta, sqrtPriceAfterX96);
        }
    }

    function execute(
        PoolKey calldata key,
        address payer,
        bool memeIsToken0,
        uint16 tradeFeeBps,
        ICookCore.ExactInputParams calldata params,
        ICookCore.SwapPreview calldata expected,
        CookTypes.SwapSegment[] calldata route,
        uint256 cumulativeTradeFees
    ) external override returns (ICookCore.SwapPreview memory result) {
        if (msg.sender != core) revert UnauthorizedCore();
        uint256 nextCumulative = cumulativeTradeFees + expected.cookFee;
        if (nextCumulative > type(uint128).max) revert ICookCore.RewardRangeExceeded();
        uint128 lpAllocation = uint128(
            nextCumulative * CookConstants.LP_WEIGHT / CookConstants.PERCENT_DENOMINATOR
                - cumulativeTradeFees * CookConstants.LP_WEIGHT / CookConstants.PERCENT_DENOMINATOR
        );
        CallbackData memory callback = CallbackData({
            mode: CookTypes.SwapMode.Execute,
            key: key,
            tradeFeeBps: tradeFeeBps,
            memeIsToken0: memeIsToken0,
            payer: payer,
            params: params,
            expected: expected,
            route: route,
            lpAllocation: lpAllocation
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
        bool zeroForOne = _zeroForOne(callback.memeIsToken0, params.buyMeme);
        CookTypes.SwapSegment[] memory route = new CookTypes.SwapSegment[](MAX_SWAP_SEGMENTS);
        uint256 remaining = poolInput;
        int256 totalInput;
        int256 totalOutput;
        uint256 count;
        while (remaining != 0 && count < MAX_SWAP_SEGMENTS) {
            (uint160 beforePrice,,,) = poolManager.getSlot0(callback.key.toId());
            if (beforePrice == params.sqrtPriceLimitX96) break;
            (uint160 limit, bool donateAfter) = CookSegmentMath.stepLimit(
                poolManager, callback.key, zeroForOne, params.sqrtPriceLimitX96
            );
            BalanceDelta step = poolManager.swap(
                callback.key,
                IPoolManager.SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -int256(remaining),
                    sqrtPriceLimitX96: limit
                }),
                _hookData(params.token, CookTypes.SwapMode.Preview, 0)
            );
            int256 input = zeroForOne ? -int256(step.amount0()) : -int256(step.amount1());
            int256 output = zeroForOne ? int256(step.amount1()) : int256(step.amount0());
            if (input < 0 || output < 0 || uint256(input) > remaining) {
                revert ICookCore.PreviewMismatch();
            }
            route[count] = CookTypes.SwapSegment({
                priceLimitX96: limit,
                poolInput: CookMath.toUint128(uint256(input)),
                poolOutput: CookMath.toUint128(uint256(output)),
                donateAfter: donateAfter
            });
            remaining -= uint256(input);
            totalInput += input;
            totalOutput += output;
            ++count;
            (uint160 afterPrice,,,) = poolManager.getSlot0(callback.key.toId());
            if (afterPrice == beforePrice) revert ICookCore.PreviewMismatch();
            if (afterPrice == params.sqrtPriceLimitX96) break;
        }
        assembly ("memory-safe") {
            mstore(route, count)
        }
        if (totalInput > type(int128).max || totalOutput > type(int128).max) {
            revert ICookCore.PreviewMismatch();
        }
        BalanceDelta delta = zeroForOne
            ? toBalanceDelta(-int128(totalInput), int128(totalOutput))
            : toBalanceDelta(int128(totalOutput), -int128(totalInput));
        (uint160 sqrtPriceAfterX96,,,) = poolManager.getSlot0(callback.key.toId());
        revert SwapQuote(BalanceDelta.unwrap(delta), sqrtPriceAfterX96, route);
    }

    function _executeCallback(CallbackData memory callback) private returns (bytes memory result) {
        ICookCore.ExactInputParams memory params = callback.params;
        bool zeroForOne = _zeroForOne(callback.memeIsToken0, params.buyMeme);
        uint128 totalPoolPaired = _expectedPoolAmount(callback.expected, params.buyMeme);
        uint256 requestedPoolInput = params.buyMeme
            ? CookFeeMath.maximumPoolInput(params.grossAmountIn, callback.tradeFeeBps)
            : params.grossAmountIn;
        SegmentTotals memory totals =
            _runSegments(callback, zeroForOne, totalPoolPaired, requestedPoolInput);
        if (
            totals.pairedCovered != totalPoolPaired || totals.donated != callback.lpAllocation
                || requestedPoolInput - totals.inputRemaining
                    != (params.buyMeme ? totalPoolPaired : callback.expected.actualAmountIn)
                || totals.output
                    != (params.buyMeme
                            ? callback.expected.amountOut
                            : uint256(callback.expected.amountOut) + callback.expected.cookFee)
        ) revert ICookCore.PreviewMismatch();
        Currency input = zeroForOne ? callback.key.currency0 : callback.key.currency1;
        Currency output = zeroForOne ? callback.key.currency1 : callback.key.currency0;
        uint256 nonLpFee = uint256(callback.expected.cookFee) - callback.lpAllocation;
        if (params.buyMeme) {
            _settleFrom(input, callback.payer, totalPoolPaired + callback.lpAllocation);
            poolManager.take(output, params.recipient, callback.expected.amountOut);
            if (nonLpFee != 0) {
                if (!CookSafeTransfer.transferFrom(
                        Currency.unwrap(input), callback.payer, core, nonLpFee
                    )) revert ICookCore.AssetTransferFailed();
            }
            ICookCoreSwapCallbacks(core)
                .materializeTradeFee(params.token, callback.expected.cookFee, callback.lpAllocation);
        } else {
            _settleFrom(input, callback.payer, callback.expected.actualAmountIn);
            if (nonLpFee != 0) poolManager.take(output, core, nonLpFee);
            ICookCoreSwapCallbacks(core)
                .materializeTradeFee(params.token, callback.expected.cookFee, callback.lpAllocation);
            poolManager.take(output, params.recipient, callback.expected.amountOut);
        }

        (uint160 sqrtPriceAfterX96,,,) = poolManager.getSlot0(callback.key.toId());
        if (sqrtPriceAfterX96 != callback.expected.sqrtPriceAfterX96) {
            revert ICookCore.PreviewMismatch();
        }
        result = abi.encode(callback.expected);
    }

    function _runSegments(
        CallbackData memory callback,
        bool zeroForOne,
        uint128 totalPoolPaired,
        uint256 totalPoolInput
    ) private returns (SegmentTotals memory totals) {
        uint256 length = callback.route.length;
        if (
            length == 0 || length > MAX_SWAP_SEGMENTS
                || callback.lpAllocation > callback.expected.cookFee
        ) {
            revert ICookCore.PreviewMismatch();
        }
        totals.inputRemaining = totalPoolInput;
        for (uint256 index; index < length; ++index) {
            CookTypes.SwapSegment memory segment = callback.route[index];
            uint256 pairedStep = callback.params.buyMeme ? segment.poolInput : segment.poolOutput;
            totals.pairedCovered += pairedStep;
            if (totals.pairedCovered > totalPoolPaired) revert ICookCore.PreviewMismatch();
            uint256 targetDonation =
                FullMath.mulDiv(callback.lpAllocation, totals.pairedCovered, totalPoolPaired);
            uint256 stepDonation = targetDonation - totals.donated;
            totals.donated = targetDonation;
            if (stepDonation != 0 && !segment.donateAfter) {
                _donatePaired(callback.key, callback.memeIsToken0, stepDonation);
            }
            BalanceDelta step = poolManager.swap(
                callback.key,
                IPoolManager.SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -int256(totals.inputRemaining),
                    sqrtPriceLimitX96: segment.priceLimitX96
                }),
                _hookData(
                    callback.params.token,
                    CookTypes.SwapMode.Execute,
                    CookMath.toUint128(pairedStep)
                )
            );
            int256 stepInput = zeroForOne ? -int256(step.amount0()) : -int256(step.amount1());
            int256 stepOutput = zeroForOne ? int256(step.amount1()) : int256(step.amount0());
            if (
                stepInput != int256(uint256(segment.poolInput))
                    || stepOutput != int256(uint256(segment.poolOutput))
                    || uint256(stepInput) > totals.inputRemaining
            ) revert ICookCore.PreviewMismatch();
            totals.inputRemaining -= uint256(stepInput);
            totals.output += uint256(stepOutput);
            if (stepDonation != 0 && segment.donateAfter) {
                _donatePaired(callback.key, callback.memeIsToken0, stepDonation);
            }
        }
    }

    function _donatePaired(PoolKey memory key, bool memeIsToken0, uint256 amount) private {
        poolManager.donate(key, memeIsToken0 ? 0 : amount, memeIsToken0 ? amount : 0, bytes(""));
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
        returns (
            BalanceDelta delta,
            uint160 sqrtPriceAfterX96,
            CookTypes.SwapSegment[] memory route
        )
    {
        bytes4 selector;
        if (reason.length >= 4) {
            assembly ("memory-safe") {
                selector := mload(add(reason, 0x20))
            }
        }
        if (selector != SwapQuote.selector) {
            assembly ("memory-safe") {
                revert(add(reason, 0x20), mload(reason))
            }
        }
        bytes memory payload = new bytes(reason.length - 4);
        assembly ("memory-safe") {
            mcopy(add(payload, 0x20), add(reason, 0x24), sub(mload(reason), 4))
        }
        int256 rawDelta;
        (rawDelta, sqrtPriceAfterX96, route) =
            abi.decode(payload, (int256, uint160, CookTypes.SwapSegment[]));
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
