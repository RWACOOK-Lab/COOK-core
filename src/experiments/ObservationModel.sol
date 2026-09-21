// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice P0 observation experiment. One state transition per timestamp is
/// retained, and the ring is sized to cover 1,800 seconds at one write/second.
/// It is not the production Core storage layout.
contract ObservationModel {
    uint16 public constant CAPACITY = 2048;
    uint40 public constant WINDOW = 1800;

    struct Observation {
        uint40 timestamp;
        int64 tickCumulative;
        int24 tickAfter;
        bool activeAfter;
    }

    Observation[CAPACITY] internal observations;
    uint16 public count;
    uint16 public index;
    uint40 public validSince;

    error TimeWentBackwards();
    error InsufficientHistory();
    error InactiveWindow();

    function initialize(uint40 timestamp, int24 tick, uint128 activeLiquidity) external {
        require(count == 0, "ALREADY_INITIALIZED");
        bool active = activeLiquidity != 0;
        observations[0] = Observation(timestamp, 0, tick, active);
        count = 1;
        validSince = active ? timestamp : 0;
    }

    function write(uint40 timestamp, int24 newTick, uint128 newActiveLiquidity) external {
        Observation memory last = observations[index];
        if (timestamp < last.timestamp) revert TimeWentBackwards();

        bool newActive = newActiveLiquidity != 0;
        int64 cumulative = last.tickCumulative;
        if (timestamp > last.timestamp) {
            cumulative += int64(
                int256(last.tickAfter) * int256(uint256(timestamp - last.timestamp))
            );
            index = uint16((uint256(index) + 1) % CAPACITY);
            if (count < CAPACITY) count++;
        }

        if (!last.activeAfter && newActive) validSince = timestamp;
        else if (!newActive) validSince = 0;

        observations[index] = Observation(timestamp, cumulative, newTick, newActive);
    }

    function consult(uint40 timestamp) external view returns (int24 arithmeticMeanTick) {
        Observation memory latest = observations[index];
        if (timestamp < latest.timestamp) revert TimeWentBackwards();
        if (!latest.activeAfter || validSince == 0 || timestamp - validSince < WINDOW) {
            revert InactiveWindow();
        }

        uint40 target = timestamp - WINDOW;
        (bool found, Observation memory beforeTarget) = _atOrBefore(target);
        if (!found) revert InsufficientHistory();

        int64 nowCumulative = latest.tickCumulative
            + int64(int256(latest.tickAfter) * int256(uint256(timestamp - latest.timestamp)));
        int64 thenCumulative = beforeTarget.tickCumulative
            + int64(
                int256(beforeTarget.tickAfter) * int256(uint256(target - beforeTarget.timestamp))
            );
        int64 delta = nowCumulative - thenCumulative;
        int64 mean = delta / int64(uint64(WINDOW));
        if (delta < 0 && delta % int64(uint64(WINDOW)) != 0) mean--;
        arithmeticMeanTick = int24(mean);
    }

    function newest() external view returns (Observation memory) {
        return observations[index];
    }

    function _atOrBefore(uint40 target)
        private
        view
        returns (bool found, Observation memory selected)
    {
        uint256 length = count;
        uint256 oldest = length == CAPACITY ? (uint256(index) + 1) % CAPACITY : 0;
        if (observations[oldest].timestamp > target) return (false, selected);

        // Upper-bound search over the logical oldest -> newest ordering. The
        // physical array may wrap, but timestamps in this logical view remain
        // strictly increasing because same-timestamp writes overwrite in place.
        uint256 low;
        uint256 high = length;
        while (low < high) {
            uint256 middle = (low + high) >> 1;
            Observation memory candidate = observations[(oldest + middle) % CAPACITY];
            if (candidate.timestamp <= target) low = middle + 1;
            else high = middle;
        }
        selected = observations[(oldest + low - 1) % CAPACITY];
        return (true, selected);
    }
}
