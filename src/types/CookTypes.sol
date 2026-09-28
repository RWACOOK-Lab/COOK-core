// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Shared production types for the Factory/Core/Token seam.
/// Units are always raw token units unless a field explicitly says otherwise.
library CookTypes {
    enum Purpose {
        Lp,
        Platform,
        Holder,
        Buyback,
        Dev
    }

    enum ExecutionState {
        Idle,
        LaunchInitialization,
        SwapPreview,
        UserSwap,
        Buyback,
        LaunchSettlement
    }

    enum SwapMode {
        Preview,
        Execute,
        Buyback
    }

    struct SwapHookData {
        address token;
        SwapMode mode;
        uint128 expectedPoolAmount;
    }

    /// @notice One bounded V4 price step in a COOK user swap.
    /// @dev Donation is made while this step's LP cohort is active. A boundary
    /// crossing with zero starting liquidity must donate after the step.
    struct SwapSegment {
        uint160 priceLimitX96;
        uint128 poolInput;
        uint128 poolOutput;
        bool donateAfter;
    }

    struct ExecutionContext {
        ExecutionState state;
        address activeToken;
    }

    struct PoolIdentity {
        address token;
        address pairedAsset;
        bytes32 poolId;
        bool memeIsToken0;
    }

    struct MarketState {
        address pairedAsset;
        address creator;
        address devRecipient;
        bytes32 poolId;
        bytes32 launchPositionSalt;
        uint16 tradeFeeBps;
        uint8 holderWeight;
        uint8 buybackWeight;
        uint8 devWeight;
        int24 launchTickLower;
        int24 launchTickUpper;
        uint40 lastSuccessfulBuyback;
        uint128 buybackIncomeCheckpoint;
        uint128 buybackIncomeRefreshMinimum;
        uint128 launchLiquidity;
        uint8 consecutiveBuybacks;
        bool memeIsToken0;
        bool registered;
        bool launchInitialized;
    }

    struct PurposeAmounts {
        uint256 lp;
        uint256 platform;
        uint256 holder;
        uint256 buyback;
        uint256 dev;
        uint256 reserve;
    }

    struct PurposeLedger {
        uint128 platform;
        uint128 holder;
        uint128 buyback;
        uint128 dev;
        uint128 reserve;
    }

    struct AssetLiability {
        uint256 value;
    }

    struct CreatorRewards {
        uint128 paired;
        uint128 meme;
    }

    struct HourlyStream {
        uint40 currentStart;
        uint40 lastUpdate;
        uint40 releasingStart;
        uint96 supplyBaseline;
        uint128 currentCollected;
        uint128 releasingAmount;
        uint128 released;
        uint128 rescheduleReserve;
    }

    struct AccountingState {
        PurposeLedger ledger;
        HourlyStream holderStream;
        uint40 holderCollapseTimestamp;
        uint256 cumulativeTradeFees;
        uint256 cumulativeLaunchRevenue;
    }

    struct HolderState {
        uint128 claimable;
        uint120 scaledRemainder;
        uint256 indexCheckpoint;
    }

    /// @dev One packed oracle checkpoint. `tickCumulative` accounts for time up to
    /// `timestamp`; `tickAfter` and `activeAfter` describe the following interval.
    struct Observation {
        uint40 timestamp;
        int64 tickCumulative;
        int24 tickAfter;
        bool activeAfter;
    }

    /// @dev Per-market 2,048-slot ring buffer. At most one slot is consumed per
    /// timestamp because same-timestamp writes overwrite the current checkpoint.
    /// Two logical observations are bit-packed per physical storage slot.
    struct ObservationState {
        uint128[2048] packedObservations;
        uint16 count;
        uint16 index;
        uint40 validSince;
    }

    struct LaunchParameters {
        uint256 initialSupply;
        uint256 initialFdv;
        uint8 pairedDecimals;
        bool memeIsToken0;
        uint160 minimumInitialSqrtPriceX96;
        uint160 maximumInitialSqrtPriceX96;
        uint256 maximumTail;
    }

    struct LaunchQuote {
        uint160 initialSqrtPriceX96;
        int24 initialTick;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 pooledMeme;
        uint256 burnedTail;
        uint256 actualInitialFdv;
    }
}
