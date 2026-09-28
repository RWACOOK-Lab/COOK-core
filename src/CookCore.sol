// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ICookCore } from "./interfaces/ICookCore.sol";
import { ICookCoreIssuance } from "./interfaces/ICookCoreIssuance.sol";
import { ICookCoreSwapCallbacks } from "./interfaces/ICookCoreSwapCallbacks.sol";
import { ICookCoreTokenCallbacks } from "./interfaces/ICookCoreTokenCallbacks.sol";
import { ICookSwapExecutor } from "./interfaces/ICookSwapExecutor.sol";
import { ICookToken } from "./interfaces/ICookToken.sol";
import { Hooks } from "v4-core/src/libraries/Hooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import { BeforeSwapDelta } from "v4-core/src/types/BeforeSwapDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolId, PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { CookBuybackMath } from "./libraries/CookBuybackMath.sol";
import { CookBuyback } from "./libraries/CookBuyback.sol";
import { CookConstants } from "./libraries/CookConstants.sol";
import { CookHooks } from "./libraries/CookHooks.sol";
import { CookMarketValidation } from "./libraries/CookMarketValidation.sol";
import { CookLaunchSettlement } from "./libraries/CookLaunchSettlement.sol";
import { CookObservation } from "./libraries/CookObservation.sol";
import { CookPayouts } from "./libraries/CookPayouts.sol";
import { CookRewardMath } from "./libraries/CookRewardMath.sol";
import { CookTypes } from "./types/CookTypes.sol";

/// @notice Shared custody, market identity, exact-input trading and authorization for COOK markets.
contract CookCore is ICookCore, ICookCoreIssuance, ICookCoreSwapCallbacks, ICookCoreTokenCallbacks {
    using BalanceDeltaLibrary for BalanceDelta;
    using PoolIdLibrary for PoolKey;

    uint160 internal constant EXPECTED_HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG
        | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.AFTER_ADD_LIQUIDITY_FLAG
        | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
        | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
        | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    address public immutable override factory;
    address public immutable override poolManager;
    address public immutable override swapExecutor;
    address public immutable override platformBeneficiary;

    mapping(address token => CookTypes.MarketState) internal _markets;
    mapping(address token => CookTypes.AccountingState) internal _accounting;
    mapping(address token => CookTypes.ObservationState) internal _observations;
    mapping(address token => CookTypes.CreatorRewards) internal _creatorRewards;
    mapping(bytes32 poolId => address token) internal tokenForPool;
    mapping(address pairedAsset => CookTypes.AssetLiability liability)
        public
        override pairedAssetLiability;

    CookTypes.ExecutionContext internal _execution;
    bool private _entered;

    modifier nonReentrant() {
        _nonReentrantBefore();
        _;
        _nonReentrantAfter();
    }

    function _nonReentrantBefore() private {
        if (_entered) revert ReentrantCall();
        _entered = true;
    }

    function _nonReentrantAfter() private {
        _entered = false;
    }

    constructor(
        address factory_,
        address poolManager_,
        address swapExecutor_,
        address platformBeneficiary_
    ) {
        if (
            factory_ == address(0) || poolManager_ == address(0) || swapExecutor_ == address(0)
                || platformBeneficiary_ == address(0)
        ) revert InvalidMarketConfiguration();
        factory = factory_;
        poolManager = poolManager_;
        swapExecutor = swapExecutor_;
        platformBeneficiary = platformBeneficiary_;
    }

    function registerMarket(RegisterMarketParams calldata params) external override {
        if (msg.sender != factory) revert UnauthorizedFactory();
        if (_markets[params.token].registered) revert MarketAlreadyRegistered();
        bytes32 expectedPoolId = computePoolId(params.token, params.pairedAsset);
        CookMarketValidation.validateRegistration(
            params, address(this), factory, poolManager, expectedPoolId
        );
        if (tokenForPool[expectedPoolId] != address(0)) revert PoolAlreadyRegistered();

        _markets[params.token] = CookTypes.MarketState({
            pairedAsset: params.pairedAsset,
            creator: params.creator,
            devRecipient: params.devRecipient,
            poolId: params.poolId,
            launchPositionSalt: params.launchPositionSalt,
            tradeFeeBps: params.tradeFeeBps,
            holderWeight: params.holderWeight,
            buybackWeight: params.buybackWeight,
            devWeight: params.devWeight,
            launchTickLower: params.launchTickLower,
            launchTickUpper: params.launchTickUpper,
            lastSuccessfulBuyback: 0,
            buybackIncomeCheckpoint: 0,
            buybackIncomeRefreshMinimum: 0,
            launchLiquidity: 0,
            consecutiveBuybacks: 0,
            memeIsToken0: params.token < params.pairedAsset,
            registered: true,
            launchInitialized: false
        });
        tokenForPool[expectedPoolId] = params.token;
        uint40 timestamp = uint40(block.timestamp);
        CookTypes.AccountingState storage accounting_ = _accounting[params.token];
        accounting_.holderStream.currentStart = uint40(CookRewardMath.bucketStart(timestamp));
        accounting_.holderStream.lastUpdate = timestamp;
        accounting_.holderCollapseTimestamp = type(uint40).max;
        emit MarketRegistered(params.token, params.pairedAsset, expectedPoolId);
    }

    function seedLaunchPosition(
        address token,
        uint160 initialSqrtPriceX96,
        uint128 liquidity,
        uint256 pooledMeme
    ) external override nonReentrant {
        if (msg.sender != factory) revert UnauthorizedFactory();
        CookTypes.MarketState storage state = _requireMarket(token);
        if (state.launchInitialized) revert LaunchAlreadyInitialized();
        if ((uint160(address(this)) & Hooks.ALL_HOOK_MASK) != EXPECTED_HOOK_FLAGS) {
            revert InvalidHookAddress();
        }
        int24 expectedTick = state.memeIsToken0 ? state.launchTickLower : state.launchTickUpper;
        if (
            liquidity == 0 || pooledMeme == 0 || pooledMeme > uint256(uint128(type(int128).max))
                || initialSqrtPriceX96 != TickMath.getSqrtPriceAtTick(expectedTick)
                || ICookToken(token).balanceOf(address(this)) != pooledMeme
        ) revert LaunchPositionMismatch();

        PoolKey memory key = _poolKey(token, state.pairedAsset);
        int24 initializedTick = IPoolManager(poolManager).initialize(key, initialSqrtPriceX96);
        if (initializedTick != expectedTick) revert LaunchPositionMismatch();

        _enterExecution(token, CookTypes.ExecutionState.LaunchInitialization);
        IPoolManager(poolManager).unlock(abi.encode(token, liquidity, pooledMeme));
        _exitExecution();

        state.launchLiquidity = liquidity;
        state.launchInitialized = true;
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory result) {
        if (msg.sender != poolManager) revert UnauthorizedCallback();
        if (_execution.state == CookTypes.ExecutionState.LaunchInitialization) {
            return _unlockLaunchPosition(data);
        }
        if (_execution.state == CookTypes.ExecutionState.LaunchSettlement) {
            return _unlockLaunchSettlement(data);
        }
        revert UnauthorizedCallback();
    }

    /// @dev `PoolManager` skips hook callbacks when the hook itself initializes a pool. Every
    /// actual `beforeInitialize` callback is therefore an external attempt and must fail. Handling
    /// it in the fallback avoids carrying the unused six-word callback decoder in Core's bytecode.
    fallback() external {
        assembly ("memory-safe") {
            // UnauthorizedCallback(); the exact wrapped revert is pinned by an integration test.
            mstore(0, 0xf5c6c81a)
            revert(28, 4)
        }
    }

    function _unlockLaunchPosition(bytes calldata data) private returns (bytes memory result) {
        address activeToken =
            _requirePoolManagerCallback(CookTypes.ExecutionState.LaunchInitialization);
        CookTypes.MarketState storage state = _requireMarket(activeToken);
        result = CookLaunchSettlement.initialize(
            state,
            _observations[activeToken],
            poolManager,
            _poolKey(activeToken, state.pairedAsset),
            activeToken,
            data
        );
    }

    function _unlockLaunchSettlement(bytes calldata data) private returns (bytes memory result) {
        address activeToken = _requirePoolManagerCallback(CookTypes.ExecutionState.LaunchSettlement);
        address token = abi.decode(data, (address));
        if (token != activeToken) revert UnauthorizedCallback();
        CookTypes.MarketState storage state = _requireMarket(token);
        (uint256 pairedRevenue, uint256 memeRevenue) = CookLaunchSettlement.settle(
            _accounting[token],
            _creatorRewards[token],
            pairedAssetLiability[state.pairedAsset],
            state,
            _observations[token],
            poolManager,
            token,
            _poolKey(token, state.pairedAsset),
            uint40(block.timestamp)
        );
        result = abi.encode(pairedRevenue, memeRevenue);
    }

    function beforeSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) external view returns (bytes4, BeforeSwapDelta, uint24) {
        (BeforeSwapDelta delta, uint24 hookFee) = CookHooks.beforeSwap(
            tokenForPool,
            _markets,
            _execution,
            poolManager,
            swapExecutor,
            sender,
            key,
            params,
            hookData
        );
        return (this.beforeSwap.selector, delta, hookFee);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external returns (bytes4, int128 hookDelta) {
        hookDelta = CookHooks.afterSwap(
            tokenForPool,
            _markets,
            _observations,
            _execution,
            poolManager,
            swapExecutor,
            sender,
            key,
            params,
            delta,
            hookData,
            uint40(block.timestamp)
        );
        return (this.afterSwap.selector, hookDelta);
    }

    function materializeTradeFee(address token, uint128 fee, uint128 lpPaid) external override {
        CookHooks.materializeTradeFee(
            _markets,
            _accounting,
            pairedAssetLiability,
            _execution,
            swapExecutor,
            token,
            fee,
            lpPaid,
            uint40(block.timestamp)
        );
    }

    function beforeAddLiquidity(
        address,
        PoolKey calldata key,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external view returns (bytes4) {
        CookHooks.beforeLiquidity(tokenForPool, poolManager, key);
        return this.beforeAddLiquidity.selector;
    }

    function beforeRemoveLiquidity(
        address,
        PoolKey calldata key,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external view returns (bytes4) {
        CookHooks.beforeLiquidity(tokenForPool, poolManager, key);
        return this.beforeRemoveLiquidity.selector;
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata key,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external returns (bytes4, BalanceDelta) {
        CookHooks.afterLiquidity(
            tokenForPool, _observations, poolManager, key, uint40(block.timestamp)
        );
        return (this.afterAddLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata key,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external returns (bytes4, BalanceDelta) {
        CookHooks.afterLiquidity(
            tokenForPool, _observations, poolManager, key, uint40(block.timestamp)
        );
        return (this.afterRemoveLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function claimHolderDividends(address token, address holder)
        external
        override
        nonReentrant
        returns (uint256 amount)
    {
        CookTypes.MarketState storage market_ = _requireMarket(token);
        if (msg.sender != token) revert UnauthorizedCallback();
        amount = CookPayouts.claimHolder(
            _accounting[token],
            pairedAssetLiability[market_.pairedAsset],
            token,
            market_.pairedAsset,
            holder,
            uint40(block.timestamp)
        );
    }

    function claimDevIncome(address token) external override nonReentrant returns (uint256 amount) {
        CookTypes.MarketState storage market_ = _requireMarket(token);
        amount = CookPayouts.claimFixedIncome(
            _accounting[token],
            pairedAssetLiability[market_.pairedAsset],
            token,
            market_.pairedAsset,
            market_.devRecipient,
            CookTypes.Purpose.Dev,
            uint40(block.timestamp)
        );
    }

    function claimPlatformIncome(address token)
        external
        override
        nonReentrant
        returns (uint256 amount)
    {
        CookTypes.MarketState storage market_ = _requireMarket(token);
        amount = CookPayouts.claimFixedIncome(
            _accounting[token],
            pairedAssetLiability[market_.pairedAsset],
            token,
            market_.pairedAsset,
            platformBeneficiary,
            CookTypes.Purpose.Platform,
            uint40(block.timestamp)
        );
    }

    function creatorClaimable(address token)
        external
        view
        override
        returns (uint256 pairedAmount, uint256 memeAmount)
    {
        _requireMarket(token);
        CookTypes.CreatorRewards storage rewards = _creatorRewards[token];
        return (rewards.paired, rewards.meme);
    }

    function claimCreatorIncome(address token)
        external
        override
        nonReentrant
        returns (uint256 pairedAmount, uint256 memeAmount)
    {
        CookTypes.MarketState storage state = _requireMarket(token);
        if (msg.sender != state.creator) revert UnauthorizedCallback();
        return CookPayouts.claimCreator(
            _creatorRewards[token],
            pairedAssetLiability[state.pairedAsset],
            token,
            state.pairedAsset,
            state.creator
        );
    }

    function onTokenBalanceChange(uint256 eligibleSupplyBefore, uint256 eligibleSupplyAfter)
        external
        override
    {
        if (!_markets[msg.sender].registered) revert UnauthorizedCallback();
        // A zero-supply stream cannot retain holder budget under the current
        // accounting rules. Its first eligible inflow therefore has no old
        // entitlement to advance; the following fee allocation starts the stream.
        if (eligibleSupplyBefore == 0 && eligibleSupplyAfter != 0) return;
        CookRewardMath.onHolderBalanceChange(
            _accounting[msg.sender],
            msg.sender,
            eligibleSupplyBefore,
            eligibleSupplyAfter,
            uint40(block.timestamp)
        );
    }

    function onHolderRemainderRecycled(uint128 amount) external override {
        if (!_markets[msg.sender].registered) revert UnauthorizedCallback();
        CookRewardMath.recycleHolderRemainder(
            _accounting[msg.sender], msg.sender, amount, uint40(block.timestamp)
        );
    }

    function market(address token) external view override returns (MarketView memory result) {
        CookTypes.MarketState storage state = _requireMarket(token);
        result = MarketView({
            pairedAsset: state.pairedAsset,
            creator: state.creator,
            devRecipient: state.devRecipient,
            poolId: state.poolId,
            tradeFeeBps: state.tradeFeeBps,
            holderWeight: state.holderWeight,
            buybackWeight: state.buybackWeight,
            devWeight: state.devWeight,
            lastSuccessfulBuyback: state.lastSuccessfulBuyback,
            buybackIncomeCheckpoint: state.buybackIncomeCheckpoint,
            buybackIncomeRefreshMinimum: state.buybackIncomeRefreshMinimum,
            consecutiveBuybacks: state.consecutiveBuybacks,
            memeIsToken0: state.memeIsToken0
        });
    }

    function accounting(address token)
        external
        view
        override
        returns (AccountingView memory result)
    {
        _requireMarket(token);
        result = CookRewardMath.accountingView(_accounting[token]);
    }

    function pendingHolderDividends(address token, address holder)
        external
        view
        override
        returns (uint256)
    {
        _requireMarket(token);
        return CookRewardMath.pendingHolderDividends(
            _accounting[token], token, holder, uint40(block.timestamp)
        );
    }

    function buybackBounds(address token)
        external
        view
        override
        returns (uint256 minimum, uint256 target)
    {
        _requireMarket(token);
        return CookBuybackMath.spendBounds(_accounting[token].ledger.buyback);
    }

    function observation(address token) external view override returns (ObservationView memory) {
        _requireMarket(token);
        return CookObservation.snapshot(_observations[token]);
    }

    function consultTwap(address token)
        external
        view
        override
        returns (int24 arithmeticMeanTick, uint160 sqrtPriceX96)
    {
        _requireMarket(token);
        return CookObservation.consult(_observations[token], uint40(block.timestamp));
    }

    function computePoolId(address token, address pairedAsset)
        public
        view
        override
        returns (bytes32)
    {
        if (token == address(0) || pairedAsset == address(0) || token == pairedAsset) {
            revert InvalidMarketConfiguration();
        }
        return PoolId.unwrap(_poolKey(token, pairedAsset).toId());
    }

    function launchPosition(address token)
        external
        view
        override
        returns (
            int24 tickLower,
            int24 tickUpper,
            bytes32 salt,
            uint128 liquidity,
            bool initialized
        )
    {
        CookTypes.MarketState storage state = _requireMarket(token);
        return (
            state.launchTickLower,
            state.launchTickUpper,
            state.launchPositionSalt,
            state.launchLiquidity,
            state.launchInitialized
        );
    }

    function previewExactInput(ExactInputParams calldata params)
        external
        override
        nonReentrant
        returns (SwapPreview memory preview)
    {
        (preview,) = _previewSwap(params);
    }

    function exactInput(ExactInputParams calldata params)
        external
        override
        nonReentrant
        returns (SwapPreview memory result)
    {
        result = _exactInput(params, msg.sender);
    }

    function batchExactInput(ExactInputParams[] calldata params)
        external
        override
        nonReentrant
        returns (SwapPreview[] memory results)
    {
        uint256 length = params.length;
        results = new SwapPreview[](length);
        for (uint256 index; index < length; ++index) {
            results[index] = _exactInput(params[index], msg.sender);
        }
    }

    function _exactInput(ExactInputParams calldata params, address payer)
        private
        returns (SwapPreview memory result)
    {
        (SwapPreview memory expected, CookTypes.SwapSegment[] memory route) = _previewSwap(params);
        if (expected.amountOut < params.minimumAmountOut) {
            revert InsufficientOutput(params.minimumAmountOut, expected.amountOut);
        }

        _enterExecution(params.token, CookTypes.ExecutionState.UserSwap);
        CookTypes.MarketState storage market_ = _markets[params.token];
        result = ICookSwapExecutor(swapExecutor)
            .execute(
                _poolKey(params.token, market_.pairedAsset),
                payer,
                market_.memeIsToken0,
                market_.tradeFeeBps,
                params,
                expected,
                route,
                _accounting[params.token].cumulativeTradeFees
            );
        _exitExecution();

        emit SwapExecuted(
            params.token,
            payer,
            params.recipient,
            params.buyMeme,
            result.actualAmountIn,
            result.amountOut,
            result.cookFee,
            result.unusedAmountIn
        );
    }

    function _previewSwap(ExactInputParams calldata params)
        private
        returns (SwapPreview memory preview, CookTypes.SwapSegment[] memory route)
    {
        CookTypes.MarketState storage market_ = _validateSwapInput(params);
        _enterExecution(params.token, CookTypes.ExecutionState.SwapPreview);
        (preview, route) = ICookSwapExecutor(swapExecutor)
            .preview(
                _poolKey(params.token, market_.pairedAsset),
                market_.tradeFeeBps,
                market_.memeIsToken0,
                params
            );
        _exitExecution();
    }

    function _validateSwapInput(ExactInputParams calldata params)
        private
        view
        returns (CookTypes.MarketState storage market_)
    {
        market_ = _requireMarket(params.token);
        if (!market_.launchInitialized) revert LaunchPositionMismatch();
        if (block.timestamp > params.deadline) revert DeadlineExpired();
        if (params.recipient == address(0)) revert InvalidRecipient();
        if (params.grossAmountIn == 0) revert ZeroExecution();
        if (params.grossAmountIn > uint128(type(int128).max)) revert ZeroExecution();
    }

    function executeBuyback(address token)
        external
        override
        nonReentrant
        returns (uint256 spent, uint256 burned)
    {
        CookTypes.MarketState storage state = _requireMarket(token);
        return CookBuyback.execute(
            _accounting[token],
            pairedAssetLiability[state.pairedAsset],
            state,
            _observations[token],
            _execution,
            poolManager,
            swapExecutor,
            token,
            _poolKey(token, state.pairedAsset),
            uint40(block.timestamp)
        );
    }

    function settleLaunchPosition(address token)
        external
        override
        nonReentrant
        returns (uint256 pairedRevenue, uint256 memeRevenue)
    {
        CookTypes.MarketState storage state = _requireMarket(token);
        if (!state.launchInitialized) revert LaunchPositionMismatch();
        _enterExecution(token, CookTypes.ExecutionState.LaunchSettlement);
        (pairedRevenue, memeRevenue) =
            abi.decode(IPoolManager(poolManager).unlock(abi.encode(token)), (uint256, uint256));
        _exitExecution();
    }

    function _enterExecution(address token, CookTypes.ExecutionState state) internal {
        _requireMarket(token);
        if (
            state == CookTypes.ExecutionState.Idle
                || _execution.state != CookTypes.ExecutionState.Idle
        ) {
            revert ReentrantCall();
        }
        _execution.state = state;
        _execution.activeToken = token;
    }

    function _requirePoolManagerCallback(CookTypes.ExecutionState expected)
        internal
        view
        returns (address token)
    {
        if (msg.sender != poolManager || _execution.state != expected) {
            revert UnauthorizedCallback();
        }
        token = _execution.activeToken;
        if (token == address(0)) revert UnauthorizedCallback();
    }

    function _exitExecution() internal {
        if (_execution.state == CookTypes.ExecutionState.Idle) revert UnauthorizedCallback();
        _execution.state = CookTypes.ExecutionState.Idle;
        _execution.activeToken = address(0);
    }

    function _advanceHolder(address token, uint256 eligibleSupply) private {
        CookTypes.AccountingState storage state = _accounting[token];
        CookRewardMath.advanceHolder(
            state.holderStream, state.ledger, token, eligibleSupply, uint40(block.timestamp)
        );
    }

    function _requireMarket(address token)
        internal
        view
        returns (CookTypes.MarketState storage state)
    {
        state = _markets[token];
        if (!state.registered) revert UnknownMarket();
    }

    function _poolKey(address token, address pairedAsset)
        private
        view
        returns (PoolKey memory key)
    {
        (address currency0, address currency1) = token < pairedAsset
            ? (token, pairedAsset)
            : (pairedAsset, token);
        key = PoolKey({
            currency0: Currency.wrap(currency0),
            currency1: Currency.wrap(currency1),
            fee: 0,
            tickSpacing: CookConstants.TICK_SPACING,
            hooks: IHooks(address(this))
        });
    }
}
