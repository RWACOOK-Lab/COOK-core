// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookSafeTransfer } from "../../src/libraries/CookSafeTransfer.sol";

contract SafeTransferHarness {
    function transfer(address token) external returns (bool) {
        return CookSafeTransfer.transfer(token, address(0xBEEF), 1);
    }

    function transferFrom(address token) external returns (bool) {
        return CookSafeTransfer.transferFrom(token, address(0xCAFE), address(0xBEEF), 1);
    }
}

contract ConfigurableReturnToken {
    uint256 internal returnValue;
    uint256 internal returnSize;
    bool internal shouldRevert;

    function configure(uint256 value, uint256 size, bool revert_) external {
        returnValue = value;
        returnSize = size;
        shouldRevert = revert_;
    }

    fallback() external {
        if (shouldRevert) revert();
        assembly ("memory-safe") {
            mstore(0, sload(returnValue.slot))
            return(0, sload(returnSize.slot))
        }
    }
}

contract CookSafeTransferTest is Test {
    SafeTransferHarness internal harness;
    ConfigurableReturnToken internal token;

    function setUp() external {
        harness = new SafeTransferHarness();
        token = new ConfigurableReturnToken();
    }

    function test_acceptsNoReturnDataAndCanonicalTrue() external {
        token.configure(0, 0, false);
        assertTrue(harness.transfer(address(token)));
        assertTrue(harness.transferFrom(address(token)));

        token.configure(1, 32, false);
        assertTrue(harness.transfer(address(token)));
        assertTrue(harness.transferFrom(address(token)));
    }

    function test_rejectsEOARevertFalseAndMalformedReturnData() external {
        assertFalse(harness.transfer(address(0xBEEF)));
        assertFalse(harness.transferFrom(address(0xBEEF)));

        token.configure(0, 0, true);
        assertFalse(harness.transfer(address(token)));
        assertFalse(harness.transferFrom(address(token)));

        token.configure(0, 32, false);
        assertFalse(harness.transfer(address(token)));
        assertFalse(harness.transferFrom(address(token)));

        token.configure(1, 31, false);
        assertFalse(harness.transfer(address(token)));
        assertFalse(harness.transferFrom(address(token)));

        token.configure(2, 32, false);
        assertFalse(harness.transfer(address(token)));
        assertFalse(harness.transferFrom(address(token)));
    }
}
