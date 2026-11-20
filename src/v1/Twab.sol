// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { SafeCast } from "@openzeppelin/contracts/utils/math/SafeCast.sol";

library Twab {
    struct Checkpoint {
        uint64 time;
        uint192 cumulative;
        uint128 balance;
    }

    function record(Checkpoint[] storage history, uint256 balance) internal {
        uint256 length = history.length;
        uint64 nowTime = SafeCast.toUint64(block.timestamp);
        // Initial supply is at most 10^28 base units.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint128 effective = uint128(balance);
        if (length == 0) {
            if (effective != 0) history.push(Checkpoint(nowTime, 0, effective));
            return;
        }
        Checkpoint storage previous = history[length - 1];
        if (previous.balance == effective) return;
        if (previous.time == nowTime) {
            previous.balance = effective;
        } else {
            // Integral is at most 10^28 * (2^64 - 1), which fits uint192.
            uint256 integral =
                previous.cumulative + uint256(previous.balance) * (nowTime - previous.time);
            // forge-lint: disable-next-line(unsafe-typecast)
            history.push(Checkpoint(nowTime, uint192(integral), effective));
        }
    }

    function cumulativeAt(Checkpoint[] storage history, uint256 time)
        internal
        view
        returns (uint256)
    {
        uint256 lo;
        uint256 hi = history.length;
        while (lo < hi) {
            uint256 middle = lo + (hi - lo) / 2;
            if (history[middle].time <= time) lo = middle + 1;
            else hi = middle;
        }
        if (lo == 0) return 0;
        Checkpoint storage last = history[lo - 1];
        return last.cumulative + uint256(last.balance) * (time - last.time);
    }

    function weight(Checkpoint[] storage history, uint256 start, uint256 end)
        internal
        view
        returns (uint256)
    {
        return cumulativeAt(history, end) - cumulativeAt(history, start);
    }
}
