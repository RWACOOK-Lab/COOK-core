// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FullMath } from "v4-core/src/libraries/FullMath.sol";

/// @notice P0 fee arithmetic experiment. This is not a production router.
library FeeMath {
    uint256 internal constant BPS = 10_000;

    error InvalidFee();
    error InvalidFill();
    error ZeroNetOutput();

    struct BuyResult {
        uint256 poolInput;
        uint256 fee;
        uint256 spent;
        uint256 unused;
    }

    function requestFee(uint256 grossRequested, uint16 feeBps) internal pure returns (uint256) {
        _checkFee(feeBps);
        return _mulDivUp(grossRequested, feeBps, BPS);
    }

    function maxPoolInput(uint256 grossRequested, uint16 feeBps) internal pure returns (uint256) {
        return grossRequested - requestFee(grossRequested, feeBps);
    }

    /// @dev The full-fill branch intentionally preserves the original gross request.
    /// Re-solving the fee at an integer stair can otherwise undercharge and leak input.
    function settleBuy(uint256 grossRequested, uint256 actualPoolInput, uint16 feeBps)
        internal
        pure
        returns (BuyResult memory result)
    {
        uint256 maximum = maxPoolInput(grossRequested, feeBps);
        if (actualPoolInput == 0 || actualPoolInput > maximum) revert InvalidFill();

        result.poolInput = actualPoolInput;
        if (actualPoolInput == maximum) {
            result.fee = grossRequested - maximum;
            result.spent = grossRequested;
        } else {
            result.spent = _mulDivUp(actualPoolInput, BPS, BPS - feeBps);
            result.fee = result.spent - actualPoolInput;
        }
        result.unused = grossRequested - result.spent;
    }

    function settleSell(uint256 poolOutput, uint16 feeBps)
        internal
        pure
        returns (uint256 fee, uint256 netOutput)
    {
        _checkFee(feeBps);
        fee = _mulDivUp(poolOutput, feeBps, BPS);
        if (fee >= poolOutput) revert ZeroNetOutput();
        netOutput = poolOutput - fee;
    }

    function _checkFee(uint16 feeBps) private pure {
        if (feeBps != 100 && feeBps != 200 && feeBps != 300) revert InvalidFee();
    }

    function _mulDivUp(uint256 a, uint256 b, uint256 denominator)
        private
        pure
        returns (uint256 result)
    {
        result = FullMath.mulDiv(a, b, denominator);
        if (mulmod(a, b, denominator) != 0) result++;
    }
}

