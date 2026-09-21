// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CookConstants } from "./CookConstants.sol";
import { CookMath } from "./CookMath.sol";

/// @notice Exact-input COOK fee arithmetic. Inputs and outputs are paired-asset raw units.
library CookFeeMath {
    struct BuyResult {
        uint256 poolInput;
        uint256 fee;
        uint256 spent;
        uint256 unused;
    }

    error InvalidTradeFee();
    error InvalidFill();
    error ZeroNetOutput();

    function validateFee(uint16 feeBps) internal pure {
        if (
            feeBps != CookConstants.FEE_ONE_PERCENT && feeBps != CookConstants.FEE_TWO_PERCENT
                && feeBps != CookConstants.FEE_THREE_PERCENT
        ) revert InvalidTradeFee();
    }

    function requestFee(uint256 grossRequested, uint16 feeBps) internal pure returns (uint256) {
        validateFee(feeBps);
        return CookMath.mulDivUp(grossRequested, feeBps, CookConstants.BPS);
    }

    function maximumPoolInput(uint256 grossRequested, uint16 feeBps)
        internal
        pure
        returns (uint256)
    {
        return grossRequested - requestFee(grossRequested, feeBps);
    }

    function settleBuy(uint256 grossRequested, uint256 actualPoolInput, uint16 feeBps)
        internal
        pure
        returns (BuyResult memory result)
    {
        uint256 maximum = maximumPoolInput(grossRequested, feeBps);
        if (actualPoolInput == 0 || actualPoolInput > maximum) revert InvalidFill();
        result.poolInput = actualPoolInput;
        if (actualPoolInput == maximum) {
            result.fee = grossRequested - maximum;
            result.spent = grossRequested;
        } else {
            result.spent =
                CookMath.mulDivUp(actualPoolInput, CookConstants.BPS, CookConstants.BPS - feeBps);
            result.fee = result.spent - actualPoolInput;
        }
        result.unused = grossRequested - result.spent;
    }

    function settleSell(uint256 poolOutput, uint16 feeBps)
        internal
        pure
        returns (uint256 fee, uint256 netOutput)
    {
        validateFee(feeBps);
        fee = CookMath.mulDivUp(poolOutput, feeBps, CookConstants.BPS);
        if (fee >= poolOutput) revert ZeroNetOutput();
        netOutput = poolOutput - fee;
    }
}
