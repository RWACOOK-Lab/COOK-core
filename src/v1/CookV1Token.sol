// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Twab } from "./Twab.sol";

contract CookV1Token is ERC20 {
    using Twab for Twab.Checkpoint[];
    enum BurnSource {
        Holder,
        IssuanceDust,
        Revenue,
        Buyback
    }

    address public immutable factory;
    address public immutable vault;
    address public immutable poolManager;
    uint256 public immutable initialSupply;
    uint256 public eligibleSupply;
    mapping(address => bool) public dividendEligible;
    mapping(address => Twab.Checkpoint[]) private accountHistory;
    Twab.Checkpoint[] private supplyHistory;

    event MemeBurned(
        address indexed meme,
        BurnSource indexed source,
        PoolId indexed poolId,
        address holder,
        uint256 amount,
        uint256 newTotalSupply
    );

    error Unauthorized();
    error DividendAccountExcluded(address account);
    error InvalidInitialSupply();

    event DividendEligibilityChanged(
        address indexed meme, address indexed account, bool enabled, uint256 timestamp
    );

    constructor(
        string memory name_,
        string memory symbol_,
        address vault_,
        address poolManager_,
        uint256 supply
    ) ERC20(name_, symbol_) {
        if (supply == 0 || supply > 10_000_000_000 ether) {
            revert InvalidInitialSupply();
        }
        factory = msg.sender;
        vault = vault_;
        poolManager = poolManager_;
        initialSupply = supply;
        _mint(vault_, supply);
    }

    function isDividendExcluded(address account) public view returns (bool) {
        return account == address(0) || account == address(0xdEaD) || account == factory
            || account == vault || account == poolManager;
    }

    function setDividendEligibility(bool enabled) external {
        if (isDividendExcluded(msg.sender)) revert DividendAccountExcluded(msg.sender);
        if (dividendEligible[msg.sender] == enabled) return;
        dividendEligible[msg.sender] = enabled;
        uint256 balance = balanceOf(msg.sender);
        accountHistory[msg.sender].record(enabled ? balance : 0);
        if (balance != 0) {
            _recordSupply(enabled ? eligibleSupply + balance : eligibleSupply - balance);
        }
        emit DividendEligibilityChanged(address(this), msg.sender, enabled, block.timestamp);
    }

    function dividendWeights(address account, uint256 epoch)
        external
        view
        returns (uint256 weight, uint256 totalWeight)
    {
        if (epoch > block.timestamp / 1 days) return (0, 0);
        uint256 start = epoch * 1 days;
        uint256 end = start + 1 days;
        if (end > block.timestamp) end = block.timestamp;
        weight = accountHistory[account].weight(start, end);
        totalWeight = supplyHistory.weight(start, end);
    }

    function burn(uint256 amount) external {
        _burnAndLog(PoolId.wrap(bytes32(0)), BurnSource.Holder, msg.sender, amount);
    }

    function burnFromVault(PoolId poolId, BurnSource source, uint256 amount) external {
        if (msg.sender != vault || source == BurnSource.Holder) revert Unauthorized();
        _burnAndLog(poolId, source, address(0), amount);
    }

    function _burnAndLog(PoolId poolId, BurnSource source, address holder, uint256 amount) private {
        if (amount == 0) return;
        _burn(msg.sender, amount);
        emit MemeBurned(address(this), source, poolId, holder, amount, totalSupply());
    }

    function _update(address from, address to, uint256 amount) internal override {
        super._update(from, to, amount);
        if (from == to || amount == 0) return;
        bool fromEligible = dividendEligible[from];
        bool toEligible = dividendEligible[to];
        if (fromEligible) accountHistory[from].record(balanceOf(from));
        if (toEligible) accountHistory[to].record(balanceOf(to));
        if (fromEligible != toEligible) {
            _recordSupply(fromEligible ? eligibleSupply - amount : eligibleSupply + amount);
        }
    }

    function _recordSupply(uint256 supply) private {
        eligibleSupply = supply;
        supplyHistory.record(supply);
    }
}
