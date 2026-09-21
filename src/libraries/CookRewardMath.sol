// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { CookConstants } from "./CookConstants.sol";
import { CookTypes } from "../types/CookTypes.sol";
import { ICookCore } from "../interfaces/ICookCore.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
import { ICookTokenAccounting } from "../interfaces/ICookTokenAccounting.sol";

/// @notice Cumulative allocation, hourly release and holder-index arithmetic.
library CookRewardMath {
    error InvalidWeights();
    error NoEligibleSupply();
    error RewardRangeExceeded();

    event HolderBudgetRedirected(address indexed token, uint256 amount);

    function validateWeights(uint8 holderWeight, uint8 buybackWeight, uint8 devWeight)
        internal
        pure
    {
        if (
            holderWeight > CookConstants.CONFIGURABLE_WEIGHT
                || buybackWeight > CookConstants.CONFIGURABLE_WEIGHT
                || devWeight > CookConstants.CONFIGURABLE_WEIGHT
                || buybackWeight < CookConstants.MIN_BUYBACK_WEIGHT
                || uint256(holderWeight) + buybackWeight + devWeight
                    != CookConstants.CONFIGURABLE_WEIGHT
        ) revert InvalidWeights();
    }

    function tradeEntitlements(
        uint256 cumulativeTradeFees,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight
    ) internal pure returns (CookTypes.PurposeAmounts memory amounts) {
        validateWeights(holderWeight, buybackWeight, devWeight);
        if (cumulativeTradeFees > type(uint128).max) revert RewardRangeExceeded();
        amounts.lp =
            cumulativeTradeFees * CookConstants.LP_WEIGHT / CookConstants.PERCENT_DENOMINATOR;
        amounts.platform =
            cumulativeTradeFees * CookConstants.PLATFORM_WEIGHT / CookConstants.PERCENT_DENOMINATOR;
        amounts.holder = cumulativeTradeFees * holderWeight / CookConstants.PERCENT_DENOMINATOR;
        amounts.buyback = cumulativeTradeFees * buybackWeight / CookConstants.PERCENT_DENOMINATOR;
        amounts.dev = cumulativeTradeFees * devWeight / CookConstants.PERCENT_DENOMINATOR;
        amounts.reserve = cumulativeTradeFees
            - (amounts.lp + amounts.platform + amounts.holder + amounts.buyback + amounts.dev);
    }

    function launchEntitlements(
        uint256 cumulativeLaunchRevenue,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight
    ) internal pure returns (CookTypes.PurposeAmounts memory amounts) {
        validateWeights(holderWeight, buybackWeight, devWeight);
        if (cumulativeLaunchRevenue > type(uint128).max) revert RewardRangeExceeded();
        amounts.holder = cumulativeLaunchRevenue * holderWeight / CookConstants.CONFIGURABLE_WEIGHT;
        amounts.buyback =
            cumulativeLaunchRevenue * buybackWeight / CookConstants.CONFIGURABLE_WEIGHT;
        amounts.dev = cumulativeLaunchRevenue * devWeight / CookConstants.CONFIGURABLE_WEIGHT;
        amounts.reserve = cumulativeLaunchRevenue - (amounts.holder + amounts.buyback + amounts.dev);
    }

    function addAccountedIncome(uint128 current, uint128 amount)
        internal
        pure
        returns (uint128 next)
    {
        unchecked {
            next = current + amount;
        }
        if (next < current) revert RewardRangeExceeded();
    }

    function allocateTradeFee(
        CookTypes.PurposeLedger storage ledger,
        CookTypes.HourlyStream storage holderStream,
        CookTypes.HourlyStream storage lpStream,
        uint256 cumulativeTradeFees,
        uint128 fee,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight,
        address token,
        uint256 eligibleSupply,
        bool holderAllocationAllowed
    ) public returns (uint256 nextTotal) {
        CookTypes.PurposeAmounts memory previous = tradeEntitlements(
            cumulativeTradeFees, holderWeight, buybackWeight, devWeight
        );
        nextTotal = cumulativeTradeFees + fee;
        CookTypes.PurposeAmounts memory next =
            tradeEntitlements(nextTotal, holderWeight, buybackWeight, devWeight);

        lpStream.currentCollected =
            addAccountedIncome(lpStream.currentCollected, _toUint128(next.lp - previous.lp));
        ledger.platform =
            addAccountedIncome(ledger.platform, _toUint128(next.platform - previous.platform));
        uint128 holderAllocation = _toUint128(next.holder - previous.holder);
        if (eligibleSupply != 0 && holderAllocationAllowed) {
            _collectHolderAllocation(holderStream, holderAllocation, eligibleSupply);
        } else if (holderAllocation != 0) {
            ledger.buyback = addAccountedIncome(ledger.buyback, holderAllocation);
            emit HolderBudgetRedirected(token, holderAllocation);
        }
        ledger.buyback =
            addAccountedIncome(ledger.buyback, _toUint128(next.buyback - previous.buyback));
        ledger.dev = addAccountedIncome(ledger.dev, _toUint128(next.dev - previous.dev));
        ledger.reserve = _toUint128(next.reserve);
    }

    function allocateLaunchRevenue(
        CookTypes.PurposeLedger storage ledger,
        CookTypes.HourlyStream storage holderStream,
        uint128 launchSplitReserve,
        uint256 cumulativeLaunchRevenue,
        uint128 revenue,
        uint8 holderWeight,
        uint8 buybackWeight,
        uint8 devWeight,
        address token,
        uint256 eligibleSupply,
        bool holderAllocationAllowed
    ) public returns (uint256 nextTotal, CookTypes.PurposeAmounts memory allocated) {
        CookTypes.PurposeAmounts memory previous =
            launchEntitlements(cumulativeLaunchRevenue, holderWeight, buybackWeight, devWeight);
        if (previous.reserve != launchSplitReserve) revert RewardRangeExceeded();
        nextTotal = cumulativeLaunchRevenue + revenue;
        CookTypes.PurposeAmounts memory next =
            launchEntitlements(nextTotal, holderWeight, buybackWeight, devWeight);

        allocated.holder = next.holder - previous.holder;
        allocated.buyback = next.buyback - previous.buyback;
        allocated.dev = next.dev - previous.dev;
        allocated.reserve = next.reserve;
        if ((eligibleSupply == 0 || !holderAllocationAllowed) && allocated.holder != 0) {
            emit HolderBudgetRedirected(token, allocated.holder);
            allocated.buyback += allocated.holder;
            allocated.holder = 0;
        }
        _collectHolderAllocation(holderStream, _toUint128(allocated.holder), eligibleSupply);
        ledger.buyback = addAccountedIncome(ledger.buyback, _toUint128(allocated.buyback));
        ledger.dev = addAccountedIncome(ledger.dev, _toUint128(allocated.dev));
    }

    function bucketStart(uint256 timestamp) internal pure returns (uint256) {
        return timestamp - (timestamp % CookConstants.HOUR);
    }

    function vested(uint256 amount, uint256 collectedBucketStart, uint256 timestamp)
        internal
        pure
        returns (uint256)
    {
        uint256 releaseStart = collectedBucketStart + CookConstants.HOUR;
        if (timestamp <= releaseStart) return 0;
        uint256 elapsed = timestamp - releaseStart;
        if (elapsed >= CookConstants.HOUR) return amount;
        return FullMath.mulDiv(amount, elapsed, CookConstants.HOUR);
    }

    function advanceHourlyStream(CookTypes.HourlyStream storage stream, uint40 timestamp)
        public
        returns (uint128 due)
    {
        if (timestamp < stream.lastUpdate) revert RewardRangeExceeded();
        if (
            stream.currentCollected == 0 && stream.releasingAmount == 0 && stream.released == 0
                && stream.rescheduleReserve == 0 && bucketStart(timestamp) == stream.currentStart
        ) {
            // No value can vest inside the same empty bucket. Avoid checkpoint-only
            // storage writes on the first trade while preserving the next real advance.
            return 0;
        }
        (CookTypes.HourlyStream memory next, uint256 amount) =
            _progressHourlyStream(stream, timestamp);
        stream.currentStart = next.currentStart;
        stream.lastUpdate = next.lastUpdate;
        stream.releasingStart = next.releasingStart;
        stream.currentCollected = next.currentCollected;
        stream.releasingAmount = next.releasingAmount;
        stream.released = next.released;
        stream.rescheduleReserve = next.rescheduleReserve;
        due = _toUint128(amount);
    }

    function previewHourlyDue(CookTypes.HourlyStream storage stream, uint40 timestamp)
        public
        pure
        returns (uint128 due)
    {
        (, uint256 amount) = _progressHourlyStream(stream, timestamp);
        due = _toUint128(amount);
    }

    function advanceLp(
        CookTypes.HourlyStream storage stream,
        CookTypes.PurposeLedger storage ledger,
        uint40 timestamp,
        uint128 activeLiquidity
    ) public returns (uint128 donateAmount) {
        uint128 due = advanceHourlyStream(stream, timestamp);
        if (due != 0) {
            if (activeLiquidity == 0) {
                stream.rescheduleReserve = addAccountedIncome(stream.rescheduleReserve, due);
            } else {
                ledger.lp = addAccountedIncome(ledger.lp, due);
            }
        }
        if (activeLiquidity == 0 || ledger.lp == 0) return 0;

        donateAmount = ledger.lp;
        if (donateAmount > uint128(type(int128).max)) {
            donateAmount = uint128(type(int128).max);
        }
        ledger.lp -= donateAmount;
    }

    function rescheduleLp(CookTypes.HourlyStream storage stream, uint128 activeLiquidity) public {
        uint128 reserve = stream.rescheduleReserve;
        if (activeLiquidity == 0 || reserve == 0) return;
        stream.rescheduleReserve = 0;
        stream.currentCollected = addAccountedIncome(stream.currentCollected, reserve);
    }

    function advanceHolder(
        CookTypes.HourlyStream storage stream,
        CookTypes.PurposeLedger storage ledger,
        address token,
        uint256 eligibleSupply,
        uint40 timestamp
    ) public {
        uint128 redirected = stream.rescheduleReserve;
        stream.rescheduleReserve = 0;
        uint128 due = advanceHourlyStream(stream, timestamp);
        if (eligibleSupply == 0) {
            redirected = addAccountedIncome(redirected, due);
        } else if (due != 0) {
            ledger.holder = addAccountedIncome(ledger.holder, due);
            ICookTokenAccounting(token).distributeDividends(due);
        }
        if (redirected != 0) {
            ledger.buyback = addAccountedIncome(ledger.buyback, redirected);
            emit HolderBudgetRedirected(token, redirected);
        }
        _resetHolderBaselineIfEmpty(stream);
    }

    /// @notice Advances rewards against the pre-change supply, then abandons
    /// unvested rewards if the remaining cohort falls below 1% of the supply
    /// baseline captured when the stream began. Later inflows cannot raise the
    /// threshold and force the original cohort's budget into buyback.
    function onHolderBalanceChange(
        CookTypes.AccountingState storage state,
        address token,
        uint256 eligibleSupplyBefore,
        uint256 eligibleSupplyAfter,
        uint40 timestamp
    ) public {
        advanceHolder(state.holderStream, state.ledger, token, eligibleSupplyBefore, timestamp);

        CookTypes.HourlyStream storage stream = state.holderStream;
        uint256 baseline = stream.supplyBaseline;
        bool hasUnvested = _hasUnvestedHolderBudget(stream);
        bool collapsed = hasUnvested && eligibleSupplyBefore != 0
            && (eligibleSupplyAfter == 0
                || (baseline != 0
                    && eligibleSupplyAfter * CookConstants.BPS
                        < baseline * CookConstants.HOLDER_MIN_RETAINED_SUPPLY_BPS));
        if (collapsed) {
            redirectUnvestedHolder(stream, state.ledger, token);
            state.holderCollapseTimestamp = timestamp;
            return;
        }
    }

    function redirectUnvestedHolder(
        CookTypes.HourlyStream storage stream,
        CookTypes.PurposeLedger storage ledger,
        address token
    ) public {
        uint128 redirected = stream.currentCollected;
        redirected = addAccountedIncome(redirected, stream.releasingAmount - stream.released);
        redirected = addAccountedIncome(redirected, stream.rescheduleReserve);
        stream.currentCollected = 0;
        stream.releasingAmount = 0;
        stream.released = 0;
        stream.rescheduleReserve = 0;
        stream.supplyBaseline = 0;
        if (redirected != 0) {
            ledger.buyback = addAccountedIncome(ledger.buyback, redirected);
            emit HolderBudgetRedirected(token, redirected);
        }
    }

    function recycleHolderRemainder(
        CookTypes.AccountingState storage state,
        address token,
        uint128 amount,
        uint40 timestamp
    ) public {
        if (state.ledger.holder < amount) {
            revert ICookCore.InsufficientPurposeBalance();
        }
        state.ledger.holder -= amount;
        uint256 eligibleSupply = ICookToken(token).eligibleSupply();
        if (eligibleSupply == 0 || state.holderCollapseTimestamp == timestamp) {
            state.ledger.buyback = addAccountedIncome(state.ledger.buyback, amount);
            emit HolderBudgetRedirected(token, amount);
        } else {
            _collectHolderAllocation(state.holderStream, amount, eligibleSupply);
        }
    }

    function accountingView(CookTypes.AccountingState storage state)
        public
        view
        returns (ICookCore.AccountingView memory result)
    {
        result.holderCollecting = state.holderStream.currentCollected;
        result.holderReleasing = state.holderStream.releasingAmount - state.holderStream.released;
        result.holderRescheduleReserve = state.holderStream.rescheduleReserve;
        result.lpCollecting = state.lpStream.currentCollected;
        result.lpReleasing =
            state.lpStream.releasingAmount - state.lpStream.released + state.ledger.lp;
        result.lpRescheduleReserve = state.lpStream.rescheduleReserve;
        result.buybackBudget = state.ledger.buyback;
        result.devClaimable = state.ledger.dev;
        result.platformClaimable = state.ledger.platform;
        result.tradeSplitReserve = state.ledger.reserve;
        result.launchSplitReserve = state.launchSplitReserve;
        result.cumulativeTradeFees = state.cumulativeTradeFees;
        result.cumulativeLaunchRevenue = state.cumulativeLaunchRevenue;
    }

    function pendingHolderDividends(
        CookTypes.AccountingState storage state,
        address token,
        address holder,
        uint40 timestamp
    ) public view returns (uint256) {
        uint256 eligibleSupply = ICookToken(token).eligibleSupply();
        uint128 due = previewHourlyDue(state.holderStream, timestamp);
        if (eligibleSupply == 0) due = 0;
        return ICookTokenAccounting(token).previewDividends(holder, due);
    }

    function distribute(uint256 reward, uint256 eligibleSupply, uint256 numeratorRemainder)
        internal
        pure
        returns (uint256 indexDelta, uint256 nextRemainder)
    {
        if (eligibleSupply == 0) revert NoEligibleSupply();
        if (
            reward > type(uint128).max || eligibleSupply > CookConstants.MAX_MEME_SUPPLY
                || numeratorRemainder >= eligibleSupply
        ) {
            revert RewardRangeExceeded();
        }
        uint256 scaled = reward * CookConstants.HOLDER_INDEX_SCALE + numeratorRemainder;
        indexDelta = scaled / eligibleSupply;
        nextRemainder = scaled % eligibleSupply;
    }

    function accrue(uint256 balance, uint256 indexDelta, uint256 personalScaledRemainder)
        internal
        pure
        returns (uint256 claimable, uint256 nextPersonalScaledRemainder)
    {
        if (
            balance > CookConstants.MAX_MEME_SUPPLY
                || personalScaledRemainder >= CookConstants.HOLDER_INDEX_SCALE
        ) revert RewardRangeExceeded();
        uint256 scaledEarned = FullMath.mulDiv(balance, indexDelta, 1) + personalScaledRemainder;
        claimable = scaledEarned / CookConstants.HOLDER_INDEX_SCALE;
        nextPersonalScaledRemainder = scaledEarned % CookConstants.HOLDER_INDEX_SCALE;
    }

    function _collectHolderAllocation(
        CookTypes.HourlyStream storage stream,
        uint128 amount,
        uint256 eligibleSupply
    ) private {
        if (amount == 0) return;
        if (eligibleSupply == 0) revert NoEligibleSupply();
        bool startsStream = !_hasUnvestedHolderBudget(stream);
        stream.currentCollected = addAccountedIncome(stream.currentCollected, amount);
        if (startsStream) {
            stream.supplyBaseline = _toUint96(eligibleSupply);
        }
    }

    function _hasUnvestedHolderBudget(CookTypes.HourlyStream storage stream)
        private
        view
        returns (bool)
    {
        return stream.currentCollected != 0 || stream.releasingAmount != stream.released
            || stream.rescheduleReserve != 0;
    }

    function _resetHolderBaselineIfEmpty(CookTypes.HourlyStream storage stream) private {
        if (!_hasUnvestedHolderBudget(stream)) stream.supplyBaseline = 0;
    }

    function _progressHourlyStream(CookTypes.HourlyStream memory stream, uint40 timestamp)
        private
        pure
        returns (CookTypes.HourlyStream memory next, uint256 due)
    {
        if (timestamp < stream.lastUpdate) revert RewardRangeExceeded();
        if (stream.releasingAmount != 0) {
            uint256 releasedNow = vested(stream.releasingAmount, stream.releasingStart, timestamp);
            due = releasedNow - stream.released;
            stream.released = _toUint128(releasedNow);
        }

        uint256 targetStart = bucketStart(timestamp);
        if (targetStart > stream.currentStart) {
            uint256 releasedCurrent =
                vested(stream.currentCollected, stream.currentStart, timestamp);
            due += releasedCurrent;
            if (releasedCurrent < stream.currentCollected) {
                stream.releasingStart = stream.currentStart;
                stream.releasingAmount = stream.currentCollected;
                stream.released = _toUint128(releasedCurrent);
            } else {
                stream.releasingStart = 0;
                stream.releasingAmount = 0;
                stream.released = 0;
            }
            stream.currentStart = uint40(targetStart);
            stream.currentCollected = 0;
        }
        stream.lastUpdate = timestamp;
        next = stream;
    }

    function _toUint128(uint256 value) private pure returns (uint128 result) {
        if (value > type(uint128).max) revert RewardRangeExceeded();
        result = uint128(value);
    }

    function _toUint96(uint256 value) private pure returns (uint96 result) {
        if (value > type(uint96).max) revert RewardRangeExceeded();
        result = uint96(value);
    }
}
