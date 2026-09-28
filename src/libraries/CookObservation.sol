// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { ICookCore } from "../interfaces/ICookCore.sol";
import { CookTypes } from "../types/CookTypes.sol";

/// @notice Fixed-window tick oracle with explicit invalidation while active liquidity is zero.
library CookObservation {
    using StateLibrary for IPoolManager;

    uint16 internal constant CAPACITY = 2048;
    uint40 internal constant WINDOW = 30 minutes;
    uint256 private constant CUMULATIVE_BITS = 61;
    uint256 private constant CUMULATIVE_MASK = (uint256(1) << CUMULATIVE_BITS) - 1;
    uint256 private constant CUMULATIVE_SIGN = uint256(1) << (CUMULATIVE_BITS - 1);
    uint256 private constant TICK_MASK = (uint256(1) << 24) - 1;

    error ObservationAlreadyInitialized();
    error ObservationNotInitialized();
    error ObservationTimeWentBackwards();
    error InsufficientBuybackHistory();

    function initializePool(
        CookTypes.ObservationState storage self,
        address poolManager,
        PoolId poolId,
        uint40 timestamp
    ) public {
        (, int24 tick,,) = IPoolManager(poolManager).getSlot0(poolId);
        initialize(self, timestamp, tick, IPoolManager(poolManager).getLiquidity(poolId));
    }

    function writePool(
        CookTypes.ObservationState storage self,
        address poolManager,
        PoolId poolId,
        uint40 timestamp
    ) public returns (uint128 activeLiquidity) {
        (, int24 tick,,) = IPoolManager(poolManager).getSlot0(poolId);
        activeLiquidity = IPoolManager(poolManager).getLiquidity(poolId);
        write(self, timestamp, tick, activeLiquidity);
    }

    function initialize(
        CookTypes.ObservationState storage self,
        uint40 timestamp,
        int24 tick,
        uint128 activeLiquidity
    ) public {
        if (self.count != 0) revert ObservationAlreadyInitialized();
        bool active = activeLiquidity != 0;
        _store(self, 0, CookTypes.Observation(timestamp, 0, tick, active), true);
        self.count = 1;
        self.validSince = active ? timestamp : 0;
    }

    function write(
        CookTypes.ObservationState storage self,
        uint40 timestamp,
        int24 newTick,
        uint128 activeLiquidity
    ) public {
        uint16 currentIndex = self.index;
        CookTypes.Observation memory last = _load(self, currentIndex);
        if (self.count == 0) revert ObservationNotInitialized();
        if (timestamp < last.timestamp) revert ObservationTimeWentBackwards();

        int64 cumulative = last.tickCumulative;
        if (timestamp > last.timestamp) {
            // int24 tick * the full uint40 timestamp domain is strictly inside int64.
            cumulative = int64(
                int256(cumulative) + int256(last.tickAfter)
                    * int256(uint256(timestamp - last.timestamp))
            );
            currentIndex = uint16((uint256(currentIndex) + 1) % CAPACITY);
            self.index = currentIndex;
            bool growing = self.count < CAPACITY;
            if (growing) ++self.count;
            _store(
                self,
                currentIndex,
                CookTypes.Observation(timestamp, cumulative, newTick, activeLiquidity != 0),
                growing && (currentIndex & 1) == 0
            );
        } else {
            _store(
                self,
                currentIndex,
                CookTypes.Observation(timestamp, cumulative, newTick, activeLiquidity != 0),
                false
            );
        }

        bool active = activeLiquidity != 0;
        if (!last.activeAfter && active) {
            // Preserve an already-valid window when liquidity crosses an empty
            // state and recovers at the same timestamp. An initially inactive
            // market has no earlier valid window to preserve.
            if (timestamp > last.timestamp || self.validSince == 0) {
                self.validSince = timestamp;
            }
        } else if (!active && timestamp > last.timestamp && !last.activeAfter) {
            self.validSince = 0;
        }
    }

    function consult(CookTypes.ObservationState storage self, uint40 timestamp)
        public
        view
        returns (int24 arithmeticMeanTick, uint160 sqrtPriceX96)
    {
        if (self.count == 0) revert InsufficientBuybackHistory();
        CookTypes.Observation memory latest = _load(self, self.index);
        if (timestamp < latest.timestamp) revert ObservationTimeWentBackwards();
        uint40 validSince = self.validSince;
        if (!latest.activeAfter || validSince == 0 || timestamp - validSince < WINDOW) {
            revert InsufficientBuybackHistory();
        }

        uint40 target = timestamp - WINDOW;
        (bool found, CookTypes.Observation memory beforeOrAt) = _atOrBefore(self, target);
        if (!found) revert InsufficientBuybackHistory();

        int256 nowCumulative = int256(latest.tickCumulative) + int256(latest.tickAfter)
            * int256(uint256(timestamp - latest.timestamp));
        int256 targetCumulative = int256(beforeOrAt.tickCumulative) + int256(beforeOrAt.tickAfter)
            * int256(uint256(target - beforeOrAt.timestamp));
        int256 delta = nowCumulative - targetCumulative;
        int256 mean = delta / int256(uint256(WINDOW));
        if (delta < 0 && delta % int256(uint256(WINDOW)) != 0) --mean;
        arithmeticMeanTick = int24(mean);
        sqrtPriceX96 = TickMath.getSqrtPriceAtTick(arithmeticMeanTick);
    }

    function snapshot(CookTypes.ObservationState storage self)
        public
        view
        returns (ICookCore.ObservationView memory result)
    {
        uint16 count = self.count;
        if (count == 0) return result;
        CookTypes.Observation memory latest = _load(self, self.index);
        result = ICookCore.ObservationView({
            count: count,
            index: self.index,
            validSince: self.validSince,
            latestTimestamp: latest.timestamp,
            tickCumulative: latest.tickCumulative,
            tickAfter: latest.tickAfter,
            activeAfter: latest.activeAfter
        });
    }

    function _atOrBefore(CookTypes.ObservationState storage self, uint40 target)
        private
        view
        returns (bool found, CookTypes.Observation memory result)
    {
        uint256 count = self.count;
        uint256 oldest = count == CAPACITY ? (uint256(self.index) + 1) % CAPACITY : 0;
        if (_load(self, uint16(oldest)).timestamp > target) return (false, result);

        uint256 low;
        uint256 high = count - 1;
        while (low < high) {
            uint256 middle = (low + high + 1) >> 1;
            CookTypes.Observation memory candidate =
                _load(self, uint16((oldest + middle) % CAPACITY));
            if (candidate.timestamp <= target) low = middle;
            else high = middle - 1;
        }
        result = _load(self, uint16((oldest + low) % CAPACITY));
        found = true;
    }

    function _store(
        CookTypes.ObservationState storage self,
        uint16 index,
        CookTypes.Observation memory observation,
        bool freshLowHalf
    ) private {
        uint128 packed = _pack(observation);
        if (freshLowHalf) {
            // During initial growth an even index is the first value in a fresh
            // physical slot, so no read-modify-write is needed. Wrapped writes
            // use Solidity's packed-array assignment to preserve the other half.
            uint256 slot;
            assembly ("memory-safe") {
                slot := self.slot
                sstore(add(slot, shr(1, index)), packed)
            }
        } else {
            self.packedObservations[index] = packed;
        }
    }

    function _load(CookTypes.ObservationState storage self, uint16 index)
        private
        view
        returns (CookTypes.Observation memory observation)
    {
        uint128 packed = self.packedObservations[index];
        uint256 rawCumulative = (uint256(packed) >> 40) & CUMULATIVE_MASK;
        int256 cumulative = rawCumulative & CUMULATIVE_SIGN == 0
            ? int256(rawCumulative)
            : int256(rawCumulative) - int256(uint256(1) << CUMULATIVE_BITS);
        observation = CookTypes.Observation({
            timestamp: uint40(packed),
            tickCumulative: int64(cumulative),
            tickAfter: int24(uint24((uint256(packed) >> 101) & TICK_MASK)),
            activeAfter: uint256(packed) & (uint256(1) << 125) != 0
        });
    }

    function _pack(CookTypes.Observation memory observation) private pure returns (uint128 packed) {
        uint256 value = uint256(observation.timestamp);
        value |= (uint256(int256(observation.tickCumulative)) & CUMULATIVE_MASK) << 40;
        value |= (uint256(int256(observation.tickAfter)) & TICK_MASK) << 101;
        if (observation.activeAfter) value |= uint256(1) << 125;
        packed = uint128(value);
    }
}
