// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FullMath } from "v4-core/src/libraries/FullMath.sol";

/// @notice Checked integer primitives used by the production math modules.
library CookMath {
    error Uint128Overflow();
    error Uint120Overflow();
    error Uint96Overflow();

    function mulDivUp(uint256 a, uint256 b, uint256 denominator)
        internal
        pure
        returns (uint256 result)
    {
        result = FullMath.mulDiv(a, b, denominator);
        if (mulmod(a, b, denominator) != 0) result++;
    }

    function ceilDiv(uint256 numerator, uint256 denominator) internal pure returns (uint256) {
        if (numerator == 0) return 0;
        return (numerator - 1) / denominator + 1;
    }

    function toUint128(uint256 value) internal pure returns (uint128 result) {
        result = uint128(value);
        if (result != value) revert Uint128Overflow();
    }

    function toUint96(uint256 value) internal pure returns (uint96 result) {
        result = uint96(value);
        if (result != value) revert Uint96Overflow();
    }

    function toUint120(uint256 value) internal pure returns (uint120 result) {
        result = uint120(value);
        if (result != value) revert Uint120Overflow();
    }

    /// @dev Floor square root with a bounded seven-step Newton refinement.
    function sqrt(uint256 value) internal pure returns (uint256 result) {
        if (value == 0) return 0;
        result = 1;
        uint256 shifted = value;
        if (shifted >= 1 << 128) {
            shifted >>= 128;
            result <<= 64;
        }
        if (shifted >= 1 << 64) {
            shifted >>= 64;
            result <<= 32;
        }
        if (shifted >= 1 << 32) {
            shifted >>= 32;
            result <<= 16;
        }
        if (shifted >= 1 << 16) {
            shifted >>= 16;
            result <<= 8;
        }
        if (shifted >= 1 << 8) {
            shifted >>= 8;
            result <<= 4;
        }
        if (shifted >= 1 << 4) {
            shifted >>= 4;
            result <<= 2;
        }
        if (shifted >= 1 << 2) result <<= 1;

        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        result = (result + value / result) >> 1;
        uint256 roundedDown = value / result;
        if (roundedDown < result) result = roundedDown;
    }
}
