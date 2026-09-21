// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice ERC-20 calls that accept no return data or a canonical true value and reject EOAs.
library CookSafeTransfer {
    function transfer(address asset, address recipient, uint256 amount)
        internal
        returns (bool success)
    {
        assembly ("memory-safe") {
            let pointer := mload(0x40)
            mstore(pointer, 0xa9059cbb00000000000000000000000000000000000000000000000000000000)
            mstore(add(pointer, 4), and(recipient, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(pointer, 36), amount)
            success := call(gas(), asset, 0, pointer, 68, 0, 32)
            if and(iszero(and(eq(mload(0), 1), gt(returndatasize(), 31))), success) {
                success := and(iszero(returndatasize()), gt(extcodesize(asset), 0))
            }
        }
    }

    function transferFrom(address asset, address sender, address recipient, uint256 amount)
        internal
        returns (bool success)
    {
        assembly ("memory-safe") {
            let pointer := mload(0x40)
            mstore(pointer, 0x23b872dd00000000000000000000000000000000000000000000000000000000)
            mstore(add(pointer, 4), and(sender, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(pointer, 36), and(recipient, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(pointer, 68), amount)
            success := call(gas(), asset, 0, pointer, 100, 0, 32)
            if and(iszero(and(eq(mload(0), 1), gt(returndatasize(), 31))), success) {
                success := and(iszero(returndatasize()), gt(extcodesize(asset), 0))
            }
        }
    }
}
