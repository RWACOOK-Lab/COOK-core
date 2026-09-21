// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FullMath } from "v4-core/src/libraries/FullMath.sol";

/// @notice Independent P0 model for a bucket collected during one hour and
/// released linearly during the following hour.
library HourlyReleaseMath {
    uint256 internal constant HOUR = 3600;

    function bucketStart(uint256 timestamp) internal pure returns (uint256) {
        return timestamp - (timestamp % HOUR);
    }

    function vested(uint256 amount, uint256 collectedBucketStart, uint256 timestamp)
        internal
        pure
        returns (uint256)
    {
        uint256 releaseStart = collectedBucketStart + HOUR;
        if (timestamp <= releaseStart) return 0;
        uint256 elapsed = timestamp - releaseStart;
        if (elapsed >= HOUR) return amount;
        return FullMath.mulDiv(amount, elapsed, HOUR);
    }
}

