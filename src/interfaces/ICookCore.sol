// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface ICookCore {
    /// @dev Registration is Factory-only. Weights are integer percentage points;
    /// holder + buyback + dev must equal 60, and buyback must be at least 20.
    struct RegisterMarketParams {
        address token;
        address pairedAsset;
        address creator;
        address devRecipient;
        bytes32 poolId;
        uint16 tradeFeeBps;
        uint8 holderWeight;
        uint8 buybackWeight;
        uint8 devWeight;
        int24 launchTickLower;
        int24 launchTickUpper;
        bytes32 launchPositionSalt;
    }

    /// @dev Amounts are raw units. Input is paired asset for buys and MEME for sells;
    /// output is the opposite asset. The caller never supplies a PoolKey or fee and
    /// approves `swapExecutor()` (not Core) to spend the ERC-20 input.
    struct ExactInputParams {
        address token;
        uint128 grossAmountIn;
        uint128 minimumAmountOut;
        uint160 sqrtPriceLimitX96;
        uint40 deadline;
        address recipient;
        bool buyMeme;
    }

    /// @dev All amounts are the corresponding ERC-20 raw units.
    struct SwapPreview {
        uint128 actualAmountIn;
        uint128 amountOut;
        uint128 cookFee;
        uint128 unusedAmountIn;
        uint160 sqrtPriceAfterX96;
    }

    struct MarketView {
        address pairedAsset;
        address creator;
        address devRecipient;
        bytes32 poolId;
        uint16 tradeFeeBps;
        uint8 holderWeight;
        uint8 buybackWeight;
        uint8 devWeight;
        uint40 lastSuccessfulBuyback;
        uint128 buybackIncomeCheckpoint;
        uint128 buybackIncomeRefreshMinimum;
        uint8 consecutiveBuybacks;
        bool memeIsToken0;
    }

    /// @dev Per-market paired-asset balances. Cumulative fields never include
    /// native issuance fees and never double-count launch-position revenue.
    struct AccountingView {
        uint128 holderCollecting;
        uint128 holderReleasing;
        uint128 holderRescheduleReserve;
        uint128 buybackBudget;
        uint128 devClaimable;
        uint128 platformClaimable;
        uint128 tradeSplitReserve;
        uint256 cumulativeTradeFees;
        uint256 cumulativeLaunchRevenue;
    }

    /// @dev Raw V4 pool orientation: `tickAfter` and TWAP values describe token1/token0.
    struct ObservationView {
        uint16 count;
        uint16 index;
        uint40 validSince;
        uint40 latestTimestamp;
        int64 tickCumulative;
        int24 tickAfter;
        bool activeAfter;
    }

    event MarketRegistered(
        address indexed token, address indexed pairedAsset, bytes32 indexed poolId
    );
    event SwapExecuted(
        address indexed token,
        address indexed payer,
        address indexed recipient,
        bool buyMeme,
        uint256 actualAmountIn,
        uint256 amountOut,
        uint256 cookFee,
        uint256 unusedAmountIn
    );
    event TradeFeeAllocated(address indexed token, uint256 fee, uint256 cumulativeTradeFees);
    event HolderBudgetRedirected(address indexed token, uint256 amount);
    event HolderDividendsClaimed(address indexed token, address indexed holder, uint256 amount);
    event LpRewardsDonated(address indexed token, uint256 amount);
    event CreatorRewardsAccrued(address indexed token, uint256 pairedAmount, uint256 memeAmount);
    event CreatorIncomeClaimed(
        address indexed token, address indexed creator, uint256 pairedAmount, uint256 memeAmount
    );
    event BuybackExecuted(
        address indexed token,
        address indexed caller,
        uint256 spent,
        uint256 burned,
        uint256 remainingBudget
    );
    event PairedIncomeClaimed(
        address indexed token, address indexed beneficiary, uint8 purpose, uint256 amount
    );

    error UnknownMarket();
    error UnauthorizedFactory();
    error UnauthorizedCallback();
    error InvalidMarketConfiguration();
    error InvalidHookAddress();
    error MarketAlreadyRegistered();
    error PoolAlreadyRegistered();
    error LaunchAlreadyInitialized();
    error LaunchPositionMismatch();
    error InsufficientPurposeBalance();
    error InsufficientAssetBacking();
    error AssetTransferFailed();
    error ExactOutputUnsupported();
    error NativeCurrencyUnsupported();
    error DeadlineExpired();
    error InvalidRecipient();
    error ZeroExecution();
    error InvalidFill();
    error ZeroNetOutput();
    error PreviewMismatch();
    error InsufficientOutput(uint256 minimum, uint256 actual);
    error InsufficientBuybackHistory();
    error BuybackCooldownActive();
    error BuybackIncomeRefreshRequired(uint256 required, uint256 actual);
    error BuybackMinimumSpendNotMet(uint256 minimum, uint256 actual);
    error PriceLimitExceeded();
    error RewardRangeExceeded();
    error NothingToClaim();
    error ReentrantCall();

    function registerMarket(RegisterMarketParams calldata params) external;
    function previewExactInput(ExactInputParams calldata params)
        external
        returns (SwapPreview memory preview);
    function exactInput(ExactInputParams calldata params)
        external
        returns (SwapPreview memory result);
    function batchExactInput(ExactInputParams[] calldata params)
        external
        returns (SwapPreview[] memory results);
    function executeBuyback(address token) external returns (uint256 spent, uint256 burned);
    function settleLaunchPosition(address token)
        external
        returns (uint256 pairedRevenue, uint256 memeRevenue);
    function claimDevIncome(address token) external returns (uint256 amount);
    function claimPlatformIncome(address token) external returns (uint256 amount);
    function claimCreatorIncome(address token)
        external
        returns (uint256 pairedAmount, uint256 memeAmount);
    function creatorClaimable(address token)
        external
        view
        returns (uint256 pairedAmount, uint256 memeAmount);

    function market(address token) external view returns (MarketView memory);
    function accounting(address token) external view returns (AccountingView memory);
    function pendingHolderDividends(address token, address holder) external view returns (uint256);
    function buybackBounds(address token) external view returns (uint256 minimum, uint256 target);
    function observation(address token) external view returns (ObservationView memory);
    function consultTwap(address token)
        external
        view
        returns (int24 arithmeticMeanTick, uint160 sqrtPriceX96);
    function computePoolId(address token, address pairedAsset) external view returns (bytes32);
    function launchPosition(address token)
        external
        view
        returns (
            int24 tickLower,
            int24 tickUpper,
            bytes32 salt,
            uint128 liquidity,
            bool initialized
        );
    function factory() external view returns (address);
    function poolManager() external view returns (address);
    function swapExecutor() external view returns (address);
    function platformBeneficiary() external view returns (address);
    function pairedAssetLiability(address pairedAsset) external view returns (uint256);
}
