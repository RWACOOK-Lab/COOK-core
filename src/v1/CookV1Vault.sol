// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IUnlockCallback } from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import { BalanceDelta } from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Actions } from "v4-periphery/src/libraries/Actions.sol";
import {
    PositionInfo,
    PositionInfoLibrary
} from "v4-periphery/src/libraries/PositionInfoLibrary.sol";
import { IPositionManager } from "v4-periphery/src/interfaces/IPositionManager.sol";
import { CookV1Token } from "./CookV1Token.sol";
import { LaunchMath } from "./LaunchMath.sol";
import { CookV1Policy } from "./CookV1Policy.sol";
import { ReentrancyLock } from "v4-periphery/src/base/ReentrancyLock.sol";

interface ICookPositionManager is IPositionManager {
    function ownerOf(uint256 tokenId) external view returns (address);
    function permit2() external view returns (IAllowanceTransfer);
}

interface ICookV1FactoryState {
    function tradeFeeRecipient() external view returns (address);
    function getLaunchPools(address meme) external view returns (PoolId[] memory);
    function launches(address meme)
        external
        view
        returns (
            address,
            address dev,
            uint128,
            uint24,
            uint16 dividendBps,
            uint16 buybackBps,
            uint16 devBps
        );
}

contract CookV1Vault is ReentrancyLock, IUnlockCallback {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using PositionInfoLibrary for PositionInfo;

    struct LaunchPool {
        PoolKey key;
        address meme;
        address stock;
        uint256 tokenId;
        int24 tickLower;
        int24 tickUpper;
        uint64 createdAt;
    }

    uint256 private constant PLATFORM = 0;
    uint256 private constant LP = 1;
    uint256 private constant DIVIDEND = 2;
    uint256 private constant BUYBACK = 3;
    uint256 private constant DEV = 4;
    uint256 private constant BURN = 5;
    uint256 public constant MAX_CLAIM_EPOCHS = 30;
    uint256 private constant BUYBACK_COOLDOWN = 6 hours;
    uint256 private constant MAX_CURRENCY_DELTA = uint256(uint128(type(int128).max));
    bytes32 private constant BUYBACK_DONE = keccak256("cook.fun.v1.buyback.done");

    struct FeeLedger {
        uint256 received;
        uint256[6] allocated;
        uint256 rounding;
        uint256 lpAvailable;
        uint256 buybackAvailable;
    }

    struct RewardEpoch {
        uint256 budget;
        uint256 paid;
        bool rolled;
    }

    struct PoolExecution {
        uint256 compoundNonce;
        uint256 buybackNonce;
        uint256 lastBuyback;
    }

    struct LiquidityInput {
        uint160 price;
        uint128 amount0;
        uint128 amount1;
        uint128 added;
    }

    enum SkipReason {
        None,
        AlreadyBoughtBack,
        Cooldown,
        BelowMinimum,
        InactiveRange,
        TickCapacity
    }

    address public immutable factory;
    IPoolManager public immutable poolManager;
    ICookPositionManager public immutable positionManager;
    IAllowanceTransfer public immutable permit2;
    uint16 public immutable maxHarvestBatch;
    CookV1Policy public immutable policy;

    mapping(PoolId => LaunchPool) internal pools;
    mapping(PoolId => mapping(address => FeeLedger)) internal ledgers;
    mapping(address => mapping(address => mapping(uint256 => RewardEpoch))) public rewardEpochs;
    mapping(address => uint256) public totalLiability;
    mapping(address => uint256) public platformClaimable;
    mapping(address => mapping(address => uint256)) public devClaimable;
    mapping(PoolId => PoolExecution) public poolExecution;
    mapping(address => mapping(address => mapping(uint256 => mapping(address => bool)))) public
        dividendClaimed;

    event FeesHarvested(PoolId indexed poolId, uint256 amount0, uint256 amount1);
    event RevenueAllocated(
        PoolId indexed poolId, address indexed asset, uint256[6] allocated, uint256 rounding
    );
    event RewardBudgetFunded(
        PoolId indexed poolId,
        address indexed meme,
        address indexed asset,
        uint256 epoch,
        uint256 amount
    );
    event RevenueClaimed(
        address indexed recipient, address indexed meme, address indexed asset, uint256 amount
    );
    event DividendClaimed(
        address indexed holder,
        address indexed meme,
        address indexed asset,
        uint256 epoch,
        uint256 amount
    );
    event EmptyEpochRolled(
        address indexed meme,
        address indexed asset,
        uint256 indexed fromEpoch,
        uint256 toEpoch,
        uint256 amount
    );

    error Unauthorized();
    error InvalidDependencies();
    error UnknownPool(PoolId poolId);
    error PoolAlreadyInitialized(PoolId poolId);
    error PositionMismatch(PoolId poolId);
    error SettlementMismatch(PoolId poolId);
    error InvalidBatch();
    error TransferMismatch(address asset);
    error InsufficientBacking(address asset, uint256 balance, uint256 liability);
    error InvalidRewardAsset(address meme, address asset);
    error EpochNotEnded(uint256 epoch);
    error EpochHasWeight(uint256 epoch);
    error PriceOutsidePermit(uint160 sqrtPriceX96);
    error BuybackCapExceeded(uint256 amountIn, uint256 cap);

    event CompoundExecuted(
        PoolId indexed poolId,
        uint256 indexed tokenId,
        uint128 amount0,
        uint128 amount1,
        uint128 addedLiquidity,
        uint128 liquidity,
        uint256 nonce
    );
    event CompoundSkipped(PoolId indexed poolId, SkipReason reason);
    event BuybackExecuted(
        PoolId indexed poolId, uint256 amountIn, uint256 burned, uint256 nonce, uint256 timestamp
    );
    event BuybackSkipped(PoolId indexed poolId, SkipReason reason);

    constructor(
        IPoolManager poolManager_,
        ICookPositionManager positionManager_,
        uint16 maxHarvestBatch_,
        CookV1Policy policy_
    ) {
        if (
            address(poolManager_).code.length == 0 || address(positionManager_).code.length == 0
                || positionManager_.poolManager() != poolManager_
                || address(positionManager_.permit2()).code.length == 0
                || address(policy_).code.length == 0
        ) revert InvalidDependencies();
        if (maxHarvestBatch_ == 0) revert InvalidBatch();
        factory = msg.sender;
        poolManager = poolManager_;
        positionManager = positionManager_;
        permit2 = positionManager_.permit2();
        maxHarvestBatch = maxHarvestBatch_;
        policy = policy_;
    }

    function getPool(PoolId poolId) external view returns (LaunchPool memory) {
        return _pool(poolId);
    }

    function openPool(address meme, address stock, LaunchMath.PoolPreview calldata p)
        external
        isNotLocked
        returns (uint256 tokenId)
    {
        if (msg.sender != factory) revert Unauthorized();
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(p.poolId);
        if (sqrtPriceX96 != 0) revert PoolAlreadyInitialized(p.poolId);
        poolManager.initialize(p.key, p.sqrtPriceX96);
        (sqrtPriceX96,,,) = poolManager.getSlot0(p.poolId);
        if (sqrtPriceX96 != p.sqrtPriceX96) revert PositionMismatch(p.poolId);

        tokenId = positionManager.nextTokenId();
        uint256 memeBefore = IERC20(meme).balanceOf(address(this));
        uint256 stockBefore = IERC20(stock).balanceOf(address(this));
        bool memeIs0 = Currency.unwrap(p.key.currency0) == meme;
        _authorize(meme, address(positionManager), p.expectedDeposited);
        _positionActions(
            uint8(Actions.MINT_POSITION),
            uint8(Actions.SETTLE_PAIR),
            abi.encode(
                p.key,
                p.tickLower,
                p.tickUpper,
                p.liquidity,
                memeIs0 ? p.expectedDeposited : uint128(0),
                memeIs0 ? uint128(0) : p.expectedDeposited,
                address(this),
                bytes("")
            ),
            abi.encode(p.key.currency0, p.key.currency1)
        );
        _authorize(meme, address(positionManager), 0);

        LaunchPool storage position = pools[p.poolId];
        position.key = p.key;
        position.meme = meme;
        position.stock = stock;
        position.tokenId = tokenId;
        position.tickLower = p.tickLower;
        position.tickUpper = p.tickUpper;
        // safecast: block timestamps are bounded to uint64.
        // forge-lint: disable-next-line(unsafe-typecast)
        position.createdAt = uint64(block.timestamp);
        if (_positionLiquidity(p.poolId, position) != p.liquidity) {
            revert PositionMismatch(p.poolId);
        }
        if (
            IERC20(meme).balanceOf(address(this)) != memeBefore - p.expectedDeposited
                || IERC20(stock).balanceOf(address(this)) != stockBefore
        ) revert SettlementMismatch(p.poolId);
        if (p.dust != 0) {
            CookV1Token(meme).burnFromVault(p.poolId, CookV1Token.BurnSource.IssuanceDust, p.dust);
        }
    }

    function feeLedger(PoolId poolId, address asset) external view returns (FeeLedger memory) {
        return ledgers[poolId][asset];
    }

    function harvest(PoolId[] calldata poolIds) external isNotLocked {
        if (poolIds.length == 0 || poolIds.length > maxHarvestBatch) revert InvalidBatch();
        for (uint256 i; i < poolIds.length; ++i) {
            _harvest(poolIds[i], _pool(poolIds[i]));
        }
    }

    function claimPlatform(address asset) external isNotLocked returns (uint256 amount) {
        if (msg.sender != ICookV1FactoryState(factory).tradeFeeRecipient()) revert Unauthorized();
        amount = platformClaimable[asset];
        if (amount == 0) return 0;
        platformClaimable[asset] = 0;
        _payRevenue(address(0), asset, amount);
    }

    function claimDev(address meme, address asset) external isNotLocked returns (uint256 amount) {
        (, address dev,,,,,) = ICookV1FactoryState(factory).launches(meme);
        if (msg.sender != dev) revert Unauthorized();
        amount = devClaimable[meme][asset];
        if (amount == 0) return 0;
        devClaimable[meme][asset] = 0;
        _payRevenue(meme, asset, amount);
    }

    function _payRevenue(address meme, address asset, uint256 amount) private {
        totalLiability[asset] -= amount;
        _pay(asset, msg.sender, amount);
        emit RevenueClaimed(msg.sender, meme, asset, amount);
    }

    function claimDividends(address meme, address[] calldata assets, uint256[] calldata epochs)
        external
        isNotLocked
        returns (uint256[] memory amounts)
    {
        _validateRewardBatch(meme, assets, epochs.length);
        amounts = new uint256[](assets.length);
        uint256 currentEpoch = block.timestamp / 1 days;
        for (uint256 i; i < epochs.length; ++i) {
            uint256 epoch = epochs[i];
            if (epoch >= currentEpoch) revert EpochNotEnded(epoch);
            (uint256 weight, uint256 totalWeight) =
                CookV1Token(meme).dividendWeights(msg.sender, epoch);
            if (weight == 0) continue;
            for (uint256 j; j < assets.length; ++j) {
                address asset = assets[j];
                RewardEpoch storage entry = rewardEpochs[meme][asset][epoch];
                if (entry.budget == 0 || dividendClaimed[meme][asset][epoch][msg.sender]) continue;
                uint256 amount = FullMath.mulDiv(entry.budget, weight, totalWeight);
                if (amount == 0) continue;
                dividendClaimed[meme][asset][epoch][msg.sender] = true;
                entry.paid += amount;
                amounts[j] += amount;
                emit DividendClaimed(msg.sender, meme, asset, epoch, amount);
            }
        }
        for (uint256 i; i < assets.length; ++i) {
            if (amounts[i] != 0) totalLiability[assets[i]] -= amounts[i];
        }
        for (uint256 i; i < assets.length; ++i) {
            if (amounts[i] != 0) _pay(assets[i], msg.sender, amounts[i]);
        }
    }

    function rollEmptyEpoch(address meme, address[] calldata assets, uint256[] calldata epochs)
        external
        isNotLocked
    {
        _validateRewardBatch(meme, assets, epochs.length);
        uint256 currentEpoch = block.timestamp / 1 days;
        uint256 target = currentEpoch + 1;
        for (uint256 i; i < epochs.length; ++i) {
            uint256 epoch = epochs[i];
            if (epoch >= currentEpoch) revert EpochNotEnded(epoch);
            (, uint256 totalWeight) = CookV1Token(meme).dividendWeights(address(0), epoch);
            if (totalWeight != 0) revert EpochHasWeight(epoch);
            for (uint256 j; j < assets.length; ++j) {
                address asset = assets[j];
                RewardEpoch storage entry = rewardEpochs[meme][asset][epoch];
                uint256 amount = entry.budget;
                if (amount == 0) continue;
                entry.budget = 0;
                entry.rolled = true;
                rewardEpochs[meme][asset][target].budget += amount;
                emit EmptyEpochRolled(meme, asset, epoch, target, amount);
            }
        }
    }

    function _validateRewardBatch(address meme, address[] calldata assets, uint256 count)
        private
        view
    {
        if (count == 0 || count > MAX_CLAIM_EPOCHS || assets.length == 0 || assets.length > 2) {
            revert InvalidBatch();
        }
        PoolId[] memory ids = ICookV1FactoryState(factory).getLaunchPools(meme);
        for (uint256 i; i < assets.length; ++i) {
            _validateRewardAsset(meme, assets[i], ids);
        }
    }

    function _validateRewardAsset(address meme, address asset, PoolId[] memory ids) private view {
        for (uint256 i; i < ids.length; ++i) {
            if (asset == pools[ids[i]].stock) return;
        }
        revert InvalidRewardAsset(meme, asset);
    }

    function executeBuyback(CookV1Policy.BuybackPermit calldata p, bytes calldata signature)
        external
        isNotLocked
        returns (SkipReason reason, uint256 burned)
    {
        LaunchPool storage position = _pool(p.poolId);
        PoolExecution storage state = poolExecution[p.poolId];
        if (
            p.meme != position.meme || p.stock != position.stock || p.nonce != state.buybackNonce
                || p.amountIn == 0 || p.amountIn > MAX_CURRENCY_DELTA || p.minMemeOut == 0
                || p.minExecutionAmount == 0 || block.timestamp < p.validAfter
                || block.timestamp > p.deadline
        ) revert CookV1Policy.InvalidPermit();
        policy.verifyBuyback(p, signature);
        uint256 transactionState;
        bytes32 marker = BUYBACK_DONE;
        assembly ("memory-safe") { transactionState := tload(marker) }
        if (transactionState != 0) return _skipBuyback(p.poolId, SkipReason.AlreadyBoughtBack);
        if (block.timestamp < _nextBuyback(position, state)) {
            return _skipBuyback(p.poolId, SkipReason.Cooldown);
        }

        FeeLedger storage ledger = ledgers[p.poolId][p.stock];
        uint256 cap = ledger.buybackAvailable / 10;
        if (cap < p.minExecutionAmount) return _skipBuyback(p.poolId, SkipReason.BelowMinimum);
        if (p.amountIn > cap) revert BuybackCapExceeded(p.amountIn, cap);
        if (p.amountIn < p.minExecutionAmount) {
            return _skipBuyback(p.poolId, SkipReason.BelowMinimum);
        }

        uint256 stockBefore = IERC20(p.stock).balanceOf(address(this));
        uint256 memeBefore = IERC20(p.meme).balanceOf(address(this));
        ledger.buybackAvailable -= p.amountIn;
        totalLiability[p.stock] -= p.amountIn;
        assembly ("memory-safe") { tstore(marker, 1) }
        burned = abi.decode(
            poolManager.unlock(abi.encode(p.poolId, p.amountIn, p.minMemeOut)), (uint256)
        );
        uint256 stockAfter = IERC20(p.stock).balanceOf(address(this));
        uint256 memeAfter = IERC20(p.meme).balanceOf(address(this));
        if (stockAfter + p.amountIn != stockBefore || memeAfter < memeBefore + burned) {
            revert SettlementMismatch(p.poolId);
        }
        CookV1Token(p.meme).burnFromVault(p.poolId, CookV1Token.BurnSource.Buyback, burned);
        _checkBacking(p.stock, stockAfter);
        _checkBacking(p.meme, memeAfter - burned);
        _requireCurrentPolicy(p.policyVersion);
        ++state.buybackNonce;
        state.lastBuyback = block.timestamp;
        // This marker covers sequential calls as well as direct calls. It clears at transaction end.
        assembly ("memory-safe") { tstore(marker, 2) }
        emit BuybackExecuted(p.poolId, p.amountIn, burned, p.nonce, block.timestamp);
        return (SkipReason.None, burned);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert Unauthorized();
        bytes32 marker = BUYBACK_DONE;
        uint256 active;
        assembly ("memory-safe") { active := tload(marker) }
        if (active != 1) revert Unauthorized();
        (PoolId poolId, uint128 amount, uint128 minOut) =
            abi.decode(data, (PoolId, uint128, uint128));
        LaunchPool storage position = pools[poolId];
        bool zeroForOne = Currency.unwrap(position.key.currency0) == position.stock;
        BalanceDelta delta = poolManager.swap(
            position.key,
            IPoolManager.SwapParams(
                zeroForOne,
                -int256(uint256(amount)),
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            ""
        );
        int128 spent = zeroForOne ? delta.amount0() : delta.amount1();
        int128 output = zeroForOne ? delta.amount1() : delta.amount0();
        if (int256(spent) != -int256(uint256(amount)) || int256(output) < int256(uint256(minOut))) {
            revert SettlementMismatch(poolId);
        }
        // safecast: output is checked against the positive minimum in the signed permit.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 received = uint128(output);
        poolManager.take(Currency.wrap(position.meme), address(this), received);
        poolManager.sync(Currency.wrap(position.stock));
        IERC20(position.stock).safeTransfer(address(poolManager), amount);
        if (poolManager.settle() != amount) revert SettlementMismatch(poolId);
        return abi.encode(received);
    }

    function compound(CookV1Policy.CompoundPermit calldata p, bytes calldata signature)
        external
        isNotLocked
        returns (SkipReason reason, uint128 addedLiquidity)
    {
        LaunchPool storage position = _pool(p.poolId);
        PoolExecution storage state = poolExecution[p.poolId];
        if (
            p.tokenId != position.tokenId || p.nonce != state.compoundNonce
                || block.timestamp > p.deadline || p.amount0Max == 0 || p.amount1Max == 0
                || p.minLiquidity == 0 || p.minSqrtPriceX96 == 0
                || p.maxSqrtPriceX96 < p.minSqrtPriceX96
        ) revert CookV1Policy.InvalidPermit();
        policy.verifyCompound(p, signature);
        (uint160 lower, uint160 upper) = policy.sqrtBounds(position.tickLower, position.tickUpper);
        (uint160 sqrtPrice, int24 tick) = _compoundPrice(p);
        if (!_inRange(position, sqrtPrice, tick, lower, upper)) {
            return _skipCompound(p.poolId, SkipReason.InactiveRange);
        }
        _harvest(p.poolId, position);
        _requireCurrentPolicy(p.policyVersion);
        (sqrtPrice, tick) = _compoundPrice(p);
        if (!_inRange(position, sqrtPrice, tick, lower, upper)) {
            revert SettlementMismatch(p.poolId);
        }

        LiquidityInput memory input;
        input.price = sqrtPrice;
        reason = _determineFunding(p, position, input, lower, upper);
        if (reason != SkipReason.None) return _skipCompound(p.poolId, reason);
        uint128 newLiquidity = _increase(p.poolId, position, input);
        _requireCurrentPolicy(p.policyVersion);
        ++state.compoundNonce;
        emit CompoundExecuted(
            p.poolId, p.tokenId, input.amount0, input.amount1, input.added, newLiquidity, p.nonce
        );
        return (SkipReason.None, input.added);
    }

    function _determineFunding(
        CookV1Policy.CompoundPermit calldata p,
        LaunchPool storage position,
        LiquidityInput memory input,
        uint160 lower,
        uint160 upper
    ) private view returns (SkipReason) {
        uint256 max0 = _liquidityBudget(
            p.poolId, Currency.unwrap(position.key.currency0), p.amount0Max
        );
        uint256 max1 =
            _liquidityBudget(p.poolId, Currency.unwrap(position.key.currency1), p.amount1Max);
        uint128 capacity = policy.remainingCapacity(
            poolManager, p.poolId, position.tickLower, position.tickUpper, position.key.tickSpacing
        );
        (uint256 added, uint256 amount0, uint256 amount1) = policy.liquidityForCompound(
            lower, input.price, upper, max0, max1, capacity, p.minLiquidity
        );
        if (added > capacity) return SkipReason.TickCapacity;
        if (added < p.minLiquidity) return SkipReason.BelowMinimum;
        // safecast: added <= capacity.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.added = uint128(added);
        if (amount0 == 0 || amount1 == 0 || amount0 > max0 || amount1 > max1) {
            revert SettlementMismatch(p.poolId);
        }
        // safecast: actual principal is bounded by the corresponding uint128 maximum.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.amount0 = uint128(amount0);
        // forge-lint: disable-next-line(unsafe-typecast)
        input.amount1 = uint128(amount1);
        return SkipReason.None;
    }

    function _liquidityBudget(PoolId id, address asset, uint128 maximum)
        private
        view
        returns (uint256)
    {
        return Math.min(Math.min(ledgers[id][asset].lpAvailable, maximum), MAX_CURRENCY_DELTA);
    }

    function _compoundPrice(CookV1Policy.CompoundPermit calldata p)
        private
        view
        returns (uint160 sqrtPrice, int24 tick)
    {
        (sqrtPrice, tick,,) = poolManager.getSlot0(p.poolId);
        if (sqrtPrice < p.minSqrtPriceX96 || sqrtPrice > p.maxSqrtPriceX96) {
            revert PriceOutsidePermit(sqrtPrice);
        }
    }

    function _inRange(
        LaunchPool storage position,
        uint160 sqrtPrice,
        int24 tick,
        uint160 lower,
        uint160 upper
    ) private view returns (bool) {
        return sqrtPrice > lower && sqrtPrice < upper && tick >= position.tickLower
            && tick < position.tickUpper;
    }

    function _increase(PoolId poolId, LaunchPool storage position, LiquidityInput memory input)
        private
        returns (uint128 newLiquidity)
    {
        address asset0 = Currency.unwrap(position.key.currency0);
        address asset1 = Currency.unwrap(position.key.currency1);
        uint256 before0 = _prepareLiquidityPayment(poolId, asset0, input.amount0);
        uint256 before1 = _prepareLiquidityPayment(poolId, asset1, input.amount1);
        (uint160 executionPrice,,,) = poolManager.getSlot0(poolId);
        if (executionPrice != input.price) revert SettlementMismatch(poolId);
        uint128 previousLiquidity = _positionLiquidity(poolId, position);
        _positionActions(
            uint8(Actions.INCREASE_LIQUIDITY),
            uint8(Actions.SETTLE_PAIR),
            abi.encode(position.tokenId, input.added, input.amount0, input.amount1, bytes("")),
            abi.encode(position.key.currency0, position.key.currency1)
        );
        _finishLiquidityPayment(poolId, asset0, input.amount0, before0);
        _finishLiquidityPayment(poolId, asset1, input.amount1, before1);
        newLiquidity = _positionLiquidity(poolId, position);
        (executionPrice,,,) = poolManager.getSlot0(poolId);
        if (newLiquidity != previousLiquidity + input.added || executionPrice != input.price) {
            revert SettlementMismatch(poolId);
        }
    }

    function _prepareLiquidityPayment(PoolId poolId, address asset, uint128 amount)
        private
        returns (uint256 balance)
    {
        balance = IERC20(asset).balanceOf(address(this));
        ledgers[poolId][asset].lpAvailable -= amount;
        totalLiability[asset] -= amount;
        _authorize(asset, address(positionManager), amount);
    }

    function _finishLiquidityPayment(
        PoolId poolId,
        address asset,
        uint128 amount,
        uint256 beforeBalance
    ) private {
        _authorize(asset, address(positionManager), 0);
        uint256 balance = IERC20(asset).balanceOf(address(this));
        if (balance + amount != beforeBalance) revert SettlementMismatch(poolId);
        _checkBacking(asset, balance);
    }

    function _nextBuyback(LaunchPool storage position, PoolExecution storage state)
        private
        view
        returns (uint256)
    {
        return (state.lastBuyback == 0 ? position.createdAt : state.lastBuyback) + BUYBACK_COOLDOWN;
    }

    function _requireCurrentPolicy(uint256 version) private view {
        if (version != policy.policyVersion()) revert CookV1Policy.InvalidPermit();
    }

    function _skipBuyback(PoolId poolId, SkipReason reason) private returns (SkipReason, uint256) {
        emit BuybackSkipped(poolId, reason);
        return (reason, 0);
    }

    function _skipCompound(PoolId poolId, SkipReason reason) private returns (SkipReason, uint128) {
        emit CompoundSkipped(poolId, reason);
        return (reason, 0);
    }

    function _harvest(PoolId poolId, LaunchPool storage position) internal {
        uint128 liquidity = _positionLiquidity(poolId, position);
        (uint256 amount0, uint256 amount1) = policy.feesOwed(
            poolManager,
            poolId,
            address(positionManager),
            position.tickLower,
            position.tickUpper,
            position.tokenId,
            liquidity
        );
        PoolKey storage key = position.key;
        address asset0 = Currency.unwrap(key.currency0);
        address asset1 = Currency.unwrap(key.currency1);
        uint256 before0 = IERC20(asset0).balanceOf(address(this));
        uint256 before1 = IERC20(asset1).balanceOf(address(this));

        _positionActions(
            uint8(Actions.INCREASE_LIQUIDITY),
            uint8(Actions.TAKE_PAIR),
            abi.encode(position.tokenId, uint256(0), uint128(0), uint128(0), bytes("")),
            abi.encode(key.currency0, key.currency1, address(this))
        );
        if (
            _positionLiquidity(poolId, position) != liquidity
                || IERC20(asset0).balanceOf(address(this)) != before0 + amount0
                || IERC20(asset1).balanceOf(address(this)) != before1 + amount1
        ) revert SettlementMismatch(poolId);
        emit FeesHarvested(poolId, amount0, amount1);
        (,,,, uint16 d, uint16 b, uint16 v) = ICookV1FactoryState(factory).launches(position.meme);
        bool memeIs0 = asset0 == position.meme;
        _allocate(
            poolId, position, false, memeIs0 ? amount1 : amount0, [uint16(1000), 2000, d, b, v, 0]
        );
        _allocate(
            poolId,
            position,
            true,
            memeIs0 ? amount0 : amount1,
            [uint16(1000), 2000, 0, 0, v, d + b]
        );
    }

    function _allocate(
        PoolId poolId,
        LaunchPool storage position,
        bool isMeme,
        uint256 received,
        uint16[6] memory bps
    ) private {
        if (received == 0) return;
        address asset = isMeme ? position.meme : position.stock;
        FeeLedger storage ledger = ledgers[poolId][asset];
        uint256 cumulative = ledger.received + received;
        ledger.received = cumulative;
        uint256[6] memory delta;
        uint256 rounding = ledger.rounding + received;
        for (uint256 i; i < bps.length; ++i) {
            if (bps[i] == 0) continue;
            uint256 entitlement = FullMath.mulDiv(cumulative, bps[i], LaunchMath.BPS);
            delta[i] = entitlement - ledger.allocated[i];
            ledger.allocated[i] = entitlement;
            rounding -= delta[i];
        }
        ledger.rounding = rounding;
        platformClaimable[asset] += delta[PLATFORM];
        ledger.lpAvailable += delta[LP];
        devClaimable[position.meme][asset] += delta[DEV];
        ledger.buybackAvailable += delta[BUYBACK];
        totalLiability[asset] = totalLiability[asset] + received - delta[BURN];
        emit RevenueAllocated(poolId, asset, delta, rounding);
        if (delta[DIVIDEND] != 0) {
            uint256 epoch = block.timestamp / 1 days + 1;
            rewardEpochs[position.meme][asset][epoch].budget += delta[DIVIDEND];
            emit RewardBudgetFunded(poolId, position.meme, asset, epoch, delta[DIVIDEND]);
        }
        if (delta[BURN] != 0) {
            CookV1Token(asset).burnFromVault(poolId, CookV1Token.BurnSource.Revenue, delta[BURN]);
        }
        _checkBacking(asset, IERC20(asset).balanceOf(address(this)));
    }

    function _pay(address asset, address recipient, uint256 amount) internal {
        IERC20 token = IERC20(asset);
        uint256 vaultBefore = token.balanceOf(address(this));
        uint256 recipientBefore = token.balanceOf(recipient);
        token.safeTransfer(recipient, amount);
        uint256 vaultAfter = token.balanceOf(address(this));
        if (
            vaultAfter + amount != vaultBefore
                || token.balanceOf(recipient) != recipientBefore + amount
        ) {
            revert TransferMismatch(asset);
        }
        _checkBacking(asset, vaultAfter);
    }

    function _checkBacking(address asset, uint256 balance) internal view {
        uint256 liability = totalLiability[asset];
        if (balance < liability) revert InsufficientBacking(asset, balance, liability);
    }

    function _pool(PoolId poolId) internal view returns (LaunchPool storage position) {
        position = pools[poolId];
        if (position.meme == address(0)) revert UnknownPool(poolId);
    }

    function _positionLiquidity(PoolId poolId, LaunchPool storage position)
        internal
        view
        returns (uint128)
    {
        (PoolKey memory key, PositionInfo info) =
            positionManager.getPoolAndPositionInfo(position.tokenId);
        if (
            positionManager.ownerOf(position.tokenId) != address(this)
                || PoolId.unwrap(key.toId()) != PoolId.unwrap(poolId)
                || info.tickLower() != position.tickLower || info.tickUpper() != position.tickUpper
        ) revert PositionMismatch(poolId);
        return positionManager.getPositionLiquidity(position.tokenId);
    }

    function _positionActions(uint8 first, uint8 second, bytes memory a, bytes memory b) private {
        bytes[] memory params = new bytes[](2);
        params[0] = a;
        params[1] = b;
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(first, second), params), block.timestamp
        );
    }

    function _authorize(address asset, address spender, uint128 amount) internal {
        IERC20(asset).forceApprove(address(permit2), amount);
        permit2.approve(asset, spender, amount, 0);
    }
}
