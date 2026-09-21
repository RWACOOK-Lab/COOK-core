// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Hooks } from "v4-core/src/libraries/Hooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { IERC20Minimal } from "v4-core/src/interfaces/external/IERC20Minimal.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/src/types/BalanceDelta.sol";
import {
    BeforeSwapDelta,
    BeforeSwapDeltaLibrary,
    toBeforeSwapDelta
} from "v4-core/src/types/BeforeSwapDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolId, PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { FeeMath } from "./FeeMath.sol";
import { ObservationModel } from "./ObservationModel.sol";

/// @notice A deliberately small P0 composition experiment. It proves that buy
/// input fees and sell output fees can share the V4 callback path with a
/// reverting preflight. It is excluded from production artifacts.
contract P0CompositeHook {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint8 internal constant MODE_PREFLIGHT = 0;
    uint8 internal constant MODE_EXECUTE = 1;

    IPoolManager public immutable manager;
    address public immutable quoter;
    address public immutable owner;
    address public router;

    struct Config {
        Currency pairedAsset;
        uint16 feeBps;
        bool configured;
        uint40 lastCheckpoint;
        uint128 activeLiquidity;
        uint256 activeSeconds;
        ObservationModel observation;
    }

    mapping(PoolId => Config) public configs;
    mapping(PoolId => IRewardAccountingModel) public accountingModels;
    mapping(PoolId => IP0BuybackExecutor) public buybackExecutors;
    mapping(PoolId => Currency) public memeAssets;

    bool private flowEntered;

    error OnlyPoolManager();
    error OnlyOwner();
    error InvalidExecutionCaller();
    error InvalidPreflightCaller();
    error InvalidExecutionData();
    error ExactOutputUnsupported();
    error PoolNotConfigured();
    error PreviewMismatch(uint256 expected, uint256 actual);
    error AlreadyActivated();
    error AlreadyConfigured();
    error RouterAlreadySet();
    error InvalidRouter();
    error AccountingAlreadyAttached();
    error BuybackAlreadyAttached();
    error InvalidFlowModule();
    error FlowNotConfigured();
    error ReentrantFlow();
    error TransferFailed();

    constructor(IPoolManager manager_, address quoter_) {
        manager = manager_;
        quoter = quoter_;
        owner = msg.sender;
    }

    function configure(PoolKey calldata key, Currency pairedAsset, uint16 feeBps) external {
        if (msg.sender != owner) revert OnlyOwner();
        FeeMath.requestFee(100, feeBps);
        require(
            Currency.unwrap(pairedAsset) == Currency.unwrap(key.currency0)
                || Currency.unwrap(pairedAsset) == Currency.unwrap(key.currency1),
            "INVALID_PAIRED_ASSET"
        );
        PoolId id = key.toId();
        if (configs[id].configured) revert AlreadyConfigured();
        configs[id] = Config({
            pairedAsset: pairedAsset,
            feeBps: feeBps,
            configured: true,
            lastCheckpoint: 0,
            activeLiquidity: 0,
            activeSeconds: 0,
            observation: ObservationModel(address(0))
        });
    }

    function setRouter(address router_) external {
        if (msg.sender != owner) revert OnlyOwner();
        if (router != address(0)) revert RouterAlreadySet();
        if (router_ == address(0)) revert InvalidRouter();
        router = router_;
    }

    function pairedAssetFor(PoolId id) external view returns (Currency) {
        Config storage config = configs[id];
        if (!config.configured) revert PoolNotConfigured();
        return config.pairedAsset;
    }

    function attachAccounting(
        PoolKey calldata key,
        IRewardAccountingModel accounting,
        Currency memeAsset
    ) external {
        if (msg.sender != owner) revert OnlyOwner();
        PoolId id = key.toId();
        Config storage config = configs[id];
        if (!config.configured || address(accounting) == address(0)) revert InvalidFlowModule();
        if (address(accountingModels[id]) != address(0)) revert AccountingAlreadyAttached();
        bool validMeme = memeAsset == key.currency0 || memeAsset == key.currency1;
        if (!validMeme || memeAsset == config.pairedAsset) revert InvalidFlowModule();
        accountingModels[id] = accounting;
        memeAssets[id] = memeAsset;
        accounting.setActiveLiquidity(config.activeLiquidity, uint40(block.timestamp));
    }

    function attachBuybackExecutor(PoolKey calldata key, IP0BuybackExecutor executor) external {
        if (msg.sender != owner) revert OnlyOwner();
        PoolId id = key.toId();
        if (address(accountingModels[id]) == address(0) || address(executor) == address(0)) {
            revert InvalidFlowModule();
        }
        if (address(buybackExecutors[id]) != address(0)) revert BuybackAlreadyAttached();
        buybackExecutors[id] = executor;
    }

    function activate(PoolKey calldata key) external {
        if (msg.sender != owner) revert OnlyOwner();
        Config storage config = configs[key.toId()];
        if (!config.configured) revert PoolNotConfigured();
        if (address(config.observation) != address(0)) revert AlreadyActivated();
        (, int24 tick,,) = manager.getSlot0(key.toId());
        uint128 liquidity = manager.getLiquidity(key.toId());
        ObservationModel observation = new ObservationModel();
        observation.initialize(uint40(block.timestamp), tick, liquidity);
        config.observation = observation;
        config.lastCheckpoint = uint40(block.timestamp);
        config.activeLiquidity = liquidity;
    }

    function beforeSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) external returns (bytes4, BeforeSwapDelta, uint24) {
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        (uint8 mode, uint16 suppliedFeeBps, uint128 expectedPoolAmount) =
            abi.decode(hookData, (uint8, uint16, uint128));
        if (mode == MODE_PREFLIGHT) {
            if (sender != quoter) revert InvalidPreflightCaller();
            return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }
        if (sender != router) revert InvalidExecutionCaller();
        if (mode != MODE_EXECUTE || params.amountSpecified >= 0) revert ExactOutputUnsupported();

        Config storage config = configs[key.toId()];
        if (!config.configured) revert PoolNotConfigured();
        if (suppliedFeeBps != config.feeBps || expectedPoolAmount == 0) {
            revert InvalidExecutionData();
        }
        _checkpoint(config);

        Currency input = params.zeroForOne ? key.currency0 : key.currency1;
        if (Currency.unwrap(input) != Currency.unwrap(config.pairedAsset)) {
            return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }

        uint256 gross = uint256(-params.amountSpecified);
        FeeMath.BuyResult memory result =
            FeeMath.settleBuy(gross, expectedPoolAmount, config.feeBps);
        manager.take(input, address(this), result.fee);
        _recordTradeFee(key.toId(), result.fee);
        return (this.beforeSwap.selector, toBeforeSwapDelta(int128(uint128(result.fee)), 0), 0);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external returns (bytes4, int128 hookDelta) {
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        (uint8 mode, uint16 suppliedFeeBps, uint128 expectedPoolAmount) =
            abi.decode(hookData, (uint8, uint16, uint128));
        if (mode == MODE_PREFLIGHT) {
            if (sender != quoter) revert InvalidPreflightCaller();
            return (this.afterSwap.selector, 0);
        }
        if (sender != router) revert InvalidExecutionCaller();
        if (mode != MODE_EXECUTE || params.amountSpecified >= 0) revert ExactOutputUnsupported();

        Config storage config = configs[key.toId()];
        if (!config.configured || suppliedFeeBps != config.feeBps) revert InvalidExecutionData();
        Currency input = params.zeroForOne ? key.currency0 : key.currency1;
        bool buy = Currency.unwrap(input) == Currency.unwrap(config.pairedAsset);
        uint256 actualPoolAmount;

        if (buy) {
            actualPoolAmount =
                uint256(uint128(-(params.zeroForOne ? delta.amount0() : delta.amount1())));
        } else {
            actualPoolAmount =
                uint256(uint128(params.zeroForOne ? delta.amount1() : delta.amount0()));
        }
        if (actualPoolAmount != expectedPoolAmount) {
            revert PreviewMismatch(expectedPoolAmount, actualPoolAmount);
        }

        if (!buy) {
            (uint256 fee,) = FeeMath.settleSell(actualPoolAmount, config.feeBps);
            manager.take(config.pairedAsset, address(this), fee);
            _recordTradeFee(key.toId(), fee);
            hookDelta = int128(uint128(fee));
        }
        _writeState(config, key);
        return (this.afterSwap.selector, hookDelta);
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata key,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external returns (bytes4, BalanceDelta) {
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        Config storage config = configs[key.toId()];
        if (!config.configured) revert PoolNotConfigured();
        _checkpoint(config);
        _writeState(config, key);
        _writeAccountingLiquidity(key.toId(), config.activeLiquidity);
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
        if (msg.sender != address(manager)) revert OnlyPoolManager();
        Config storage config = configs[key.toId()];
        if (!config.configured) revert PoolNotConfigured();
        _checkpoint(config);
        _writeState(config, key);
        _writeAccountingLiquidity(key.toId(), config.activeLiquidity);
        return (this.afterRemoveLiquidity.selector, BalanceDeltaLibrary.ZERO_DELTA);
    }

    function onTokenBalanceChange(
        PoolKey calldata key,
        address from,
        uint256 fromBalanceAfter,
        address to,
        uint256 toBalanceAfter
    ) external {
        PoolId id = key.toId();
        if (msg.sender != Currency.unwrap(memeAssets[id])) revert InvalidFlowModule();
        IRewardAccountingModel accounting = accountingModels[id];
        if (address(accounting) == address(0)) revert FlowNotConfigured();
        uint40 timestamp = uint40(block.timestamp);
        if (from != address(0)) accounting.setBalance(from, fromBalanceAfter, timestamp);
        if (to != address(0) && to != from) accounting.setBalance(to, toBalanceAfter, timestamp);
    }

    function recordLaunchRevenue(PoolKey calldata key, uint128 amount) external {
        if (msg.sender != owner) revert OnlyOwner();
        IRewardAccountingModel accounting = accountingModels[key.toId()];
        if (address(accounting) == address(0)) revert FlowNotConfigured();
        accounting.recordLaunchRevenue(amount, uint40(block.timestamp));
    }

    function claimHolder(PoolKey calldata key, address holder)
        external
        nonReentrantFlow
        returns (uint256 amount)
    {
        PoolId id = key.toId();
        IRewardAccountingModel accounting = accountingModels[id];
        if (address(accounting) == address(0)) revert FlowNotConfigured();
        amount = accounting.claimHolder(holder, uint40(block.timestamp));
        if (amount != 0) _transfer(configs[id].pairedAsset, holder, amount);
    }

    function executeBuyback(PoolKey calldata key)
        external
        nonReentrantFlow
        returns (uint256 spent, uint256 burned)
    {
        PoolId id = key.toId();
        IRewardAccountingModel accounting = accountingModels[id];
        IP0BuybackExecutor executor = buybackExecutors[id];
        if (address(accounting) == address(0) || address(executor) == address(0)) {
            revert FlowNotConfigured();
        }

        uint256 available = accounting.buybackBalance();
        if (available != 0) {
            if (available > type(uint128).max) revert InvalidFlowModule();
            accounting.spendBuyback(available);
            Currency paired = configs[id].pairedAsset;
            if (!IERC20Minimal(Currency.unwrap(paired)).approve(address(executor), 0)) {
                revert TransferFailed();
            }
            if (!IERC20Minimal(Currency.unwrap(paired)).approve(address(executor), available)) {
                revert TransferFailed();
            }
            executor.fund(uint128(available));
        }
        return executor.execute();
    }

    function _checkpoint(Config storage config) private {
        uint40 timestamp = uint40(block.timestamp);
        if (timestamp > config.lastCheckpoint && config.activeLiquidity != 0) {
            config.activeSeconds += timestamp - config.lastCheckpoint;
        }
        config.lastCheckpoint = timestamp;
    }

    function permissionMask() external pure returns (uint160) {
        return Hooks.AFTER_ADD_LIQUIDITY_FLAG | Hooks.AFTER_REMOVE_LIQUIDITY_FLAG
            | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
            | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;
    }

    modifier nonReentrantFlow() {
        if (flowEntered) revert ReentrantFlow();
        flowEntered = true;
        _;
        flowEntered = false;
    }

    function _recordTradeFee(PoolId id, uint256 fee) private {
        IRewardAccountingModel accounting = accountingModels[id];
        if (address(accounting) != address(0)) {
            accounting.recordTradeFee(uint128(fee), uint40(block.timestamp));
        }
    }

    function _writeAccountingLiquidity(PoolId id, uint128 activeLiquidity) private {
        IRewardAccountingModel accounting = accountingModels[id];
        if (address(accounting) != address(0)) {
            accounting.setActiveLiquidity(activeLiquidity, uint40(block.timestamp));
        }
    }

    function _transfer(Currency currency, address recipient, uint256 amount) private {
        if (!IERC20Minimal(Currency.unwrap(currency)).transfer(recipient, amount)) {
            revert TransferFailed();
        }
    }

    function _writeState(Config storage config, PoolKey calldata key) private {
        uint128 liquidity = manager.getLiquidity(key.toId());
        if (address(config.observation) != address(0)) {
            (, int24 tick,,) = manager.getSlot0(key.toId());
            config.observation.write(uint40(block.timestamp), tick, liquidity);
        }
        config.activeLiquidity = liquidity;
    }

    function resourceState(PoolKey calldata key)
        external
        view
        returns (
            address observation,
            uint40 lastCheckpoint,
            uint128 activeLiquidity,
            uint256 activeSeconds
        )
    {
        Config storage config = configs[key.toId()];
        return (
            address(config.observation),
            config.lastCheckpoint,
            config.activeLiquidity,
            config.activeSeconds
        );
    }
}

interface IRewardAccountingModel {
    function recordTradeFee(uint128 amount, uint40 timestamp) external;
    function recordLaunchRevenue(uint128 amount, uint40 timestamp) external;
    function setBalance(address account, uint256 newBalance, uint40 timestamp) external;
    function setActiveLiquidity(uint128 newLiquidity, uint40 timestamp) external;
    function claimHolder(address account, uint40 timestamp) external returns (uint256 amount);
    function spendBuyback(uint256 amount) external;
    function buybackBalance() external view returns (uint256);
}

interface IP0BuybackExecutor {
    function fund(uint128 amount) external;
    function execute() external returns (uint256 spent, uint256 burned);
}
