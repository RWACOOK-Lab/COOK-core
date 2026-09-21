// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ICookCoreTokenCallbacks } from "./interfaces/ICookCoreTokenCallbacks.sol";
import { ICookToken } from "./interfaces/ICookToken.sol";
import { ICookTokenAccounting } from "./interfaces/ICookTokenAccounting.sol";
import { CookConstants } from "./libraries/CookConstants.sol";
import { CookIssuanceMath } from "./libraries/CookIssuanceMath.sol";
import { CookMath } from "./libraries/CookMath.sol";
import { CookRewardMath } from "./libraries/CookRewardMath.sol";
import { CookTypes } from "./types/CookTypes.sol";

/// @notice Fixed-supply market token with holder-dividend accounting.
contract CookToken is ICookToken, ICookTokenAccounting {
    address public constant override DEAD = 0x000000000000000000000000000000000000dEaD;

    string public override name;
    string public override symbol;
    uint256 public override totalSupply;
    uint256 public immutable override initialSupply;
    address public immutable override core;
    address public immutable override factory;
    address public immutable override poolManager;

    uint96 private _eligibleSupply;
    uint256 public override dividendIndex;
    uint96 public override holderNumeratorRemainder;
    uint120 public override holderScaledReserve;

    mapping(address account => uint256) public override balanceOf;
    mapping(address owner => mapping(address spender => uint256)) public override allowance;
    mapping(address holder => CookTypes.HolderState) private _holderState;

    modifier onlyCore() {
        if (msg.sender != core) revert UnauthorizedCore();
        _;
    }

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 initialSupply_,
        address core_,
        address poolManager_
    ) {
        if (core_ == address(0) || poolManager_ == address(0)) {
            revert InvalidAddress();
        }
        CookIssuanceMath.validateSupply(initialSupply_);

        name = name_;
        symbol = symbol_;
        initialSupply = initialSupply_;
        core = core_;
        poolManager = poolManager_;
        factory = msg.sender;

        totalSupply = initialSupply_;
        balanceOf[msg.sender] = initialSupply_;
        emit Transfer(address(0), msg.sender, initialSupply_);
    }

    function decimals() external pure override returns (uint8) {
        return 18;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address recipient, uint256 amount) external override returns (bool) {
        if (recipient == address(0)) revert InvalidReceiver();
        _update(msg.sender, recipient, amount);
        return true;
    }

    function transferFrom(address sender, address recipient, uint256 amount)
        external
        override
        returns (bool)
    {
        if (recipient == address(0)) revert InvalidReceiver();
        uint256 currentAllowance = allowance[sender][msg.sender];
        if (currentAllowance != type(uint256).max) {
            if (currentAllowance < amount) revert InsufficientAllowance();
            unchecked {
                allowance[sender][msg.sender] = currentAllowance - amount;
            }
            emit Approval(sender, msg.sender, currentAllowance - amount);
        }
        _update(sender, recipient, amount);
        return true;
    }

    function burn(uint256 amount) external override {
        _update(msg.sender, address(0), amount);
    }

    function burnFromCore(uint256 amount) external override onlyCore {
        _update(core, address(0), amount);
    }

    function claimDividends() external override returns (uint256 amount) {
        amount = ICookCoreTokenCallbacks(core).claimHolderDividends(address(this), msg.sender);
        if (amount == 0) revert NothingToClaim();
        emit DividendsClaimed(msg.sender, amount);
    }

    function pendingDividends(address holder) public view override returns (uint256 amount) {
        CookTypes.HolderState storage account = _holderState[holder];
        amount = account.claimable;
        if (isHolderExcluded(holder)) return amount;

        uint256 delta = dividendIndex - account.indexCheckpoint;
        if (delta != 0 || account.scaledRemainder != 0) {
            (uint256 newlyClaimable,) =
                CookRewardMath.accrue(balanceOf[holder], delta, account.scaledRemainder);
            amount += newlyClaimable;
        }
    }

    function holderState(address holder)
        external
        view
        override
        returns (uint256 checkpoint, uint128 claimable, uint120 scaledRemainder)
    {
        CookTypes.HolderState storage account = _holderState[holder];
        return (account.indexCheckpoint, account.claimable, account.scaledRemainder);
    }

    function isHolderExcluded(address account) public view override returns (bool) {
        return account == address(0) || account == DEAD || account == address(this)
            || account == core || account == factory || account == poolManager;
    }

    function eligibleSupply() public view override returns (uint256) {
        return _eligibleSupply;
    }

    function distributeDividends(uint128 amount) external override onlyCore {
        if (amount == 0) return;
        (uint256 indexDelta, uint256 remainder) =
            CookRewardMath.distribute(amount, _eligibleSupply, holderNumeratorRemainder);
        dividendIndex += indexDelta;
        holderNumeratorRemainder = CookMath.toUint96(remainder);
    }

    function consumeDividends(address holder) external override onlyCore returns (uint128 amount) {
        _settle(holder);
        CookTypes.HolderState storage account = _holderState[holder];
        amount = account.claimable;
        account.claimable = 0;
    }

    function previewDividends(address holder, uint128 additionalDistribution)
        external
        view
        override
        onlyCore
        returns (uint256 amount)
    {
        CookTypes.HolderState storage account = _holderState[holder];
        amount = account.claimable;
        if (isHolderExcluded(holder)) return amount;

        uint256 projectedIndex = dividendIndex;
        if (additionalDistribution != 0) {
            (uint256 indexDelta,) = CookRewardMath.distribute(
                additionalDistribution, _eligibleSupply, holderNumeratorRemainder
            );
            projectedIndex += indexDelta;
        }
        (uint256 newlyClaimable,) = CookRewardMath.accrue(
            balanceOf[holder], projectedIndex - account.indexCheckpoint, account.scaledRemainder
        );
        amount += newlyClaimable;
    }

    function _update(address from, address to, uint256 amount) private {
        if (from == address(0)) revert InvalidSender();
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < amount) revert InsufficientBalance();

        bool fromEligible = !isHolderExcluded(from);
        bool toEligible = to != address(0) && !isHolderExcluded(to);
        bool compositionChanges = amount != 0 && from != to && (fromEligible || toEligible);
        uint256 previousEligibleSupply = _eligibleSupply;
        uint256 nextEligibleSupply = previousEligibleSupply;
        if (compositionChanges && fromEligible != toEligible) {
            nextEligibleSupply =
                fromEligible ? previousEligibleSupply - amount : previousEligibleSupply + amount;
        }
        ICookCoreTokenCallbacks(core)
            .onTokenBalanceChange(previousEligibleSupply, nextEligibleSupply);

        if (compositionChanges) {
            _settle(from);
            if (to != address(0)) _settle(to);
        }

        uint128 recycled;
        if (compositionChanges && holderNumeratorRemainder != 0) {
            recycled = _isolateGlobalRemainder();
        }

        unchecked {
            balanceOf[from] = fromBalance - amount;
        }
        if (to == address(0)) {
            totalSupply -= amount;
        } else {
            balanceOf[to] += amount;
        }

        if (nextEligibleSupply != previousEligibleSupply) {
            _eligibleSupply = CookMath.toUint96(nextEligibleSupply);
        }

        emit Transfer(from, to, amount);
        if (recycled != 0) {
            ICookCoreTokenCallbacks(core).onHolderRemainderRecycled(recycled);
        }
    }

    function _settle(address holder) private {
        CookTypes.HolderState storage account = _holderState[holder];
        uint256 currentIndex = dividendIndex;
        uint256 delta = currentIndex - account.indexCheckpoint;
        account.indexCheckpoint = currentIndex;
        if (isHolderExcluded(holder)) return;
        if (delta == 0 && account.scaledRemainder == 0) return;

        (uint256 newlyClaimable, uint256 nextRemainder) =
            CookRewardMath.accrue(balanceOf[holder], delta, account.scaledRemainder);
        uint256 nextClaimable = uint256(account.claimable) + newlyClaimable;
        account.claimable = CookMath.toUint128(nextClaimable);
        account.scaledRemainder = CookMath.toUint120(nextRemainder);
    }

    function _isolateGlobalRemainder() private returns (uint128 recycled) {
        uint256 isolated = uint256(holderScaledReserve) + holderNumeratorRemainder;
        holderNumeratorRemainder = 0;
        recycled = CookMath.toUint128(isolated / CookConstants.HOLDER_INDEX_SCALE);
        holderScaledReserve = CookMath.toUint120(isolated % CookConstants.HOLDER_INDEX_SCALE);
    }
}
