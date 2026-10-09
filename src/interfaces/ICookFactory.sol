// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface ICookFactory {
    /// @dev `initialSupply` is 18-decimal MEME raw units. `initialFdv` and
    /// `maximumTail` are paired-asset and MEME raw units respectively. Gameplay weights are
    /// integer percentage points; holder + buyback + dev must equal 60 and buyback is at least 20.
    struct CreateMarketParams {
        address pairedAsset;
        string name;
        string symbol;
        uint256 initialSupply;
        uint256 initialFdv;
        uint16 tradeFeeBps;
        uint8 holderWeight;
        uint8 buybackWeight;
        uint8 devWeight;
        address devRecipient;
        uint160 minimumInitialSqrtPriceX96;
        uint160 maximumInitialSqrtPriceX96;
        uint256 maximumTail;
    }

    struct CreationPreview {
        uint160 initialSqrtPriceX96;
        int24 initialTick;
        uint128 liquidity;
        uint256 pooledMeme;
        uint256 burnedTail;
        uint256 actualInitialFdv;
    }

    event MarketCreated(
        address indexed token,
        address indexed pairedAsset,
        bytes32 indexed poolId,
        address creator,
        address devRecipient,
        uint256 initialSupply,
        uint160 initialSqrtPriceX96,
        int24 initialTick,
        uint128 liquidity,
        uint256 burnedTail
    );
    event IssuanceFeesClaimed(address indexed beneficiary, uint256 amount);
    event IssuanceFeeRecipientChanged(
        address indexed previousRecipient, address indexed newRecipient
    );
    event TradeFeeRecipientChanged(address indexed previousRecipient, address indexed newRecipient);

    error IncorrectNativeFee(uint256 expected, uint256 actual);
    error InvalidPairedAsset();
    error InvalidPairedDecimals();
    error InvalidSupplyTier();
    error InvalidInitialFdv();
    error InvalidTradeFee();
    error InvalidWeights();
    error InvalidDevRecipient();
    error InvalidPriceBounds();
    error InitialPriceOutsideUserBounds();
    error InitialPriceDeviationTooHigh();
    error InitializationTailTooLarge();
    error TokenDeploymentMismatch();
    error NativeTransferFailed();
    error NothingToClaim();
    error ReentrantCall();
    error Unauthorized();
    error InvalidFeeRecipient();

    function createMarket(CreateMarketParams calldata params)
        external
        payable
        returns (address token, bytes32 poolId);

    function previewCreation(CreateMarketParams calldata params)
        external
        view
        returns (CreationPreview memory preview);

    function claimIssuanceFees() external returns (uint256 amount);
    /// @notice Immediately hands over all unclaimed issuance fees and future change authority.
    function setIssuanceFeeRecipient(address newRecipient) external;
    /// @notice Immediately hands over all markets' unclaimed platform trade fees and change authority.
    function setTradeFeeRecipient(address newRecipient) external;
    function core() external view returns (address);
    function assetRegistry() external view returns (address);
    function nativeIssuanceFee() external view returns (uint256);
    function issuanceFeeRecipient() external view returns (address);
    function tradeFeeRecipient() external view returns (address);
    function nativeIssuanceFeesAccrued() external view returns (uint256);
    function creatorNonce(address creator) external view returns (uint256);
    function predictTokenAddress(address creator, CreateMarketParams calldata params)
        external
        view
        returns (address token);
    function isCookToken(address token) external view returns (bool);
    function poolIdOf(address token) external view returns (bytes32);
}
