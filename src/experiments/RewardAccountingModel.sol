// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { HolderIndexMath } from "./HolderIndexMath.sol";
import { HourlyReleaseMath } from "./HourlyReleaseMath.sol";

/// @notice Executable P0 accounting model for cumulative fee splitting,
/// next-hour release, empty-participant recovery, holder precision and V4 escrow.
/// It models amounts only and deliberately performs no token transfers.
contract RewardAccountingModel {
    uint256 internal constant INDEX_SCALE = 1e36;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant MIN_RETAINED_SUPPLY_BPS = 100;

    struct Stream {
        uint40 currentStart;
        uint40 lastUpdate;
        uint40 releasingStart;
        uint256 currentCollected;
        uint256 releasingAmount;
        uint256 released;
        uint256 rescheduleReserve;
    }

    struct Account {
        uint256 balance;
        uint256 indexCheckpoint;
        uint256 scaledRemainder;
        uint256 claimable;
    }

    uint8 public immutable holderWeight;
    uint8 public immutable buybackWeight;
    uint8 public immutable devWeight;

    Stream public holderStream;
    Stream public lpStream;

    uint128 public totalTradeFees;
    uint128 public totalLaunchRevenue;
    uint128 public totalAccountedIncome;
    uint256 public splitLp;
    uint256 public splitPlatform;
    uint256 public splitHolder;
    uint256 public splitBuyback;
    uint256 public splitDev;
    uint256 public splitReserve;
    uint256 public launchHolder;
    uint256 public launchBuyback;
    uint256 public launchDev;
    uint256 public launchReserve;

    uint256 public platformBalance;
    uint256 public buybackBalance;
    uint256 public devBalance;
    uint256 public lpReady;
    uint256 public v4Escrow;
    uint256 public coreAssets;

    uint256 public eligibleSupply;
    uint128 public activeLiquidity;
    uint256 public holderIndex;
    uint256 public holderNumeratorRemainder;
    uint256 public holderScaledReserve;
    uint256 public holderLiability;
    uint256 public holderSupplyBaseline;
    uint40 public holderCollapseTimestamp;

    mapping(address => bool) public excluded;
    mapping(address => Account) public accounts;

    error InvalidWeights();
    error TimestampRegression();
    error RewardRangeExceeded();
    error InsufficientBalance();

    constructor(
        uint8 holderWeight_,
        uint8 buybackWeight_,
        uint8 devWeight_,
        uint40 timestamp,
        address[] memory excludedAccounts
    ) {
        if (buybackWeight_ < 20 || uint256(holderWeight_) + buybackWeight_ + devWeight_ != 60) {
            revert InvalidWeights();
        }
        holderWeight = holderWeight_;
        buybackWeight = buybackWeight_;
        devWeight = devWeight_;
        uint40 start = uint40(HourlyReleaseMath.bucketStart(timestamp));
        holderStream.currentStart = start;
        holderStream.lastUpdate = timestamp;
        lpStream.currentStart = start;
        lpStream.lastUpdate = timestamp;
        holderCollapseTimestamp = type(uint40).max;
        for (uint256 i; i < excludedAccounts.length; ++i) {
            excluded[excludedAccounts[i]] = true;
        }
    }

    function recordTradeFee(uint128 amount, uint40 timestamp) external {
        _advanceAll(timestamp);
        if (amount == 0) return;
        _acceptIncome(amount);
        uint256 nextTotal = uint256(totalTradeFees) + amount;
        totalTradeFees = uint128(nextTotal);
        coreAssets += amount;

        uint256 entitlement = nextTotal * 30 / 100;
        uint256 delta = entitlement - splitLp;
        splitLp = entitlement;
        lpStream.currentCollected += delta;

        entitlement = nextTotal * 10 / 100;
        delta = entitlement - splitPlatform;
        splitPlatform = entitlement;
        platformBalance += delta;

        entitlement = nextTotal * holderWeight / 100;
        delta = entitlement - splitHolder;
        splitHolder = entitlement;
        if (eligibleSupply == 0 || holderCollapseTimestamp == timestamp) {
            buybackBalance += delta;
        } else {
            _collectHolder(delta);
        }

        entitlement = nextTotal * buybackWeight / 100;
        delta = entitlement - splitBuyback;
        splitBuyback = entitlement;
        buybackBalance += delta;

        entitlement = nextTotal * devWeight / 100;
        delta = entitlement - splitDev;
        splitDev = entitlement;
        devBalance += delta;

        splitReserve = nextTotal - (splitLp + splitPlatform + splitHolder + splitBuyback + splitDev);
    }

    function recordLaunchRevenue(uint128 amount, uint40 timestamp) external {
        _advanceAll(timestamp);
        if (amount == 0) return;
        _acceptIncome(amount);
        uint256 nextTotal = uint256(totalLaunchRevenue) + amount;
        totalLaunchRevenue = uint128(nextTotal);
        coreAssets += amount;

        uint256 entitlement = nextTotal * holderWeight / 60;
        uint256 delta = entitlement - launchHolder;
        launchHolder = entitlement;
        if (eligibleSupply == 0 || holderCollapseTimestamp == timestamp) {
            buybackBalance += delta;
        } else {
            _collectHolder(delta);
        }

        entitlement = nextTotal * buybackWeight / 60;
        delta = entitlement - launchBuyback;
        launchBuyback = entitlement;
        buybackBalance += delta;

        entitlement = nextTotal * devWeight / 60;
        delta = entitlement - launchDev;
        launchDev = entitlement;
        devBalance += delta;

        launchReserve = nextTotal - (launchHolder + launchBuyback + launchDev);
    }

    function setBalance(address account, uint256 newBalance, uint40 timestamp) external {
        _advanceHolder(timestamp);
        _settle(account);
        Account storage state = accounts[account];
        uint256 oldBalance = state.balance;
        if (oldBalance == newBalance) return;
        state.balance = newBalance;
        if (excluded[account]) return;

        uint256 supplyBefore = eligibleSupply;
        uint256 supplyAfter = supplyBefore - oldBalance + newBalance;
        bool hasUnvested = _holderOutstanding() != 0;
        bool collapsed = hasUnvested && supplyBefore != 0
            && (supplyAfter == 0
                || (holderSupplyBaseline != 0
                    && supplyAfter * BPS < holderSupplyBaseline * MIN_RETAINED_SUPPLY_BPS));
        if (collapsed) {
            _redirectUnvestedHolder();
            holderCollapseTimestamp = timestamp;
        }
        eligibleSupply = supplyAfter;
        _isolateGlobalRemainder(timestamp);
    }

    function setActiveLiquidity(uint128 newLiquidity, uint40 timestamp) external {
        _advanceLp(timestamp);
        uint128 previous = activeLiquidity;
        activeLiquidity = newLiquidity;
        if (previous == 0 && newLiquidity != 0) {
            lpStream.currentCollected += lpStream.rescheduleReserve;
            lpStream.rescheduleReserve = 0;
        }
    }

    function advance(uint40 timestamp) external {
        _advanceAll(timestamp);
    }

    function advanceViaSelf(uint40 timestamp) external {
        this.advance(timestamp);
    }

    function claimHolder(address account, uint40 timestamp) external returns (uint256 amount) {
        _advanceHolder(timestamp);
        _settle(account);
        Account storage state = accounts[account];
        amount = state.claimable;
        if (amount == 0) return 0;
        state.claimable = 0;
        holderLiability -= amount;
        coreAssets -= amount;
    }

    function flushLpToV4(uint256 amount, uint40 timestamp) external {
        _advanceLp(timestamp);
        if (amount > lpReady) revert InsufficientBalance();
        lpReady -= amount;
        coreAssets -= amount;
        v4Escrow += amount;
    }

    function settleV4Claim(uint256 amount) external {
        if (amount > v4Escrow) revert InsufficientBalance();
        v4Escrow -= amount;
    }

    function claimPlatform(uint256 amount) external {
        if (amount > platformBalance) revert InsufficientBalance();
        platformBalance -= amount;
        coreAssets -= amount;
    }

    function claimDev(uint256 amount) external {
        if (amount > devBalance) revert InsufficientBalance();
        devBalance -= amount;
        coreAssets -= amount;
    }

    function spendBuyback(uint256 amount) external {
        if (amount > buybackBalance) revert InsufficientBalance();
        buybackBalance -= amount;
        coreAssets -= amount;
    }

    function earned(address account)
        external
        view
        returns (uint256 claimable, uint256 scaledRemainder)
    {
        Account storage state = accounts[account];
        uint256 balance = excluded[account] ? 0 : state.balance;
        uint256 indexDelta = holderIndex - state.indexCheckpoint;
        uint256 scaled = balance * indexDelta + state.scaledRemainder;
        claimable = state.claimable + scaled / INDEX_SCALE;
        scaledRemainder = scaled % INDEX_SCALE;
    }

    function totalSystemAssets() external view returns (uint256) {
        return coreAssets + v4Escrow;
    }

    function totalObligations() external view returns (uint256) {
        return _outstanding(holderStream) + holderLiability + _outstanding(lpStream) + lpReady
            + v4Escrow + platformBalance + buybackBalance + devBalance + splitReserve
            + launchReserve;
    }

    function _advanceAll(uint40 timestamp) private {
        _advanceHolder(timestamp);
        _advanceLp(timestamp);
    }

    function _acceptIncome(uint128 amount) private {
        uint256 nextTotal = uint256(totalAccountedIncome) + amount;
        if (nextTotal > type(uint128).max) revert RewardRangeExceeded();
        totalAccountedIncome = uint128(nextTotal);
    }

    function _advanceHolder(uint40 timestamp) private {
        uint256 due = holderStream.rescheduleReserve + _advanceStream(holderStream, timestamp);
        holderStream.rescheduleReserve = 0;
        if (due != 0 && eligibleSupply == 0) {
            buybackBalance += due;
        } else if (due != 0) {
            (uint256 indexDelta, uint256 remainder) =
                HolderIndexMath.distribute(due, eligibleSupply, holderNumeratorRemainder);
            holderIndex += indexDelta;
            holderNumeratorRemainder = remainder;
            holderLiability += due;
        }
        if (_holderOutstanding() == 0) holderSupplyBaseline = 0;
    }

    function _redirectUnvestedHolder() private {
        uint256 redirected = holderStream.currentCollected
            + (holderStream.releasingAmount - holderStream.released)
            + holderStream.rescheduleReserve;
        holderStream.currentCollected = 0;
        holderStream.releasingAmount = 0;
        holderStream.released = 0;
        holderStream.rescheduleReserve = 0;
        holderSupplyBaseline = 0;
        buybackBalance += redirected;
    }

    function _advanceLp(uint40 timestamp) private {
        uint256 due = _advanceStream(lpStream, timestamp);
        if (due == 0) return;
        if (activeLiquidity == 0) lpStream.rescheduleReserve += due;
        else lpReady += due;
    }

    function _advanceStream(Stream storage stream, uint40 timestamp) private returns (uint256 due) {
        if (timestamp < stream.lastUpdate) revert TimestampRegression();
        if (stream.releasingAmount != 0) {
            uint256 vested =
                HourlyReleaseMath.vested(stream.releasingAmount, stream.releasingStart, timestamp);
            due = vested - stream.released;
            stream.released = vested;
        }

        uint40 targetStart = uint40(HourlyReleaseMath.bucketStart(timestamp));
        if (targetStart > stream.currentStart) {
            uint256 vestedCurrent =
                HourlyReleaseMath.vested(stream.currentCollected, stream.currentStart, timestamp);
            due += vestedCurrent;
            if (vestedCurrent < stream.currentCollected) {
                stream.releasingStart = stream.currentStart;
                stream.releasingAmount = stream.currentCollected;
                stream.released = vestedCurrent;
            } else {
                stream.releasingStart = 0;
                stream.releasingAmount = 0;
                stream.released = 0;
            }
            stream.currentStart = targetStart;
            stream.currentCollected = 0;
        }
        stream.lastUpdate = timestamp;
    }

    function _settle(address account) private {
        Account storage state = accounts[account];
        uint256 balance = excluded[account] ? 0 : state.balance;
        uint256 indexDelta = holderIndex - state.indexCheckpoint;
        if (indexDelta != 0 || state.scaledRemainder != 0) {
            (uint256 newlyClaimable, uint256 remainder) =
                HolderIndexMath.accrue(balance, indexDelta, state.scaledRemainder);
            state.claimable += newlyClaimable;
            state.scaledRemainder = remainder;
        }
        state.indexCheckpoint = holderIndex;
    }

    function _isolateGlobalRemainder(uint40 timestamp) private {
        holderScaledReserve += holderNumeratorRemainder;
        holderNumeratorRemainder = 0;
        uint256 whole = holderScaledReserve / INDEX_SCALE;
        if (whole == 0) return;
        holderScaledReserve %= INDEX_SCALE;
        holderLiability -= whole;
        if (eligibleSupply == 0 || holderCollapseTimestamp == timestamp) {
            buybackBalance += whole;
        } else {
            _collectHolder(whole);
        }
    }

    function _collectHolder(uint256 amount) private {
        if (amount == 0) return;
        bool startsStream = _holderOutstanding() == 0;
        holderStream.currentCollected += amount;
        if (startsStream) holderSupplyBaseline = eligibleSupply;
    }

    function _holderOutstanding() private view returns (uint256) {
        return holderStream.currentCollected
            + (holderStream.releasingAmount - holderStream.released)
            + holderStream.rescheduleReserve;
    }

    function _outstanding(Stream storage stream) private view returns (uint256) {
        return stream.currentCollected + (stream.releasingAmount - stream.released)
            + stream.rescheduleReserve;
    }
}
