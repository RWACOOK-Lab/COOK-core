// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Deliberately adversarial token, used only to test accounting and ERC-20 compatibility.
contract MockERC20 is ERC20 {
    uint8 private immutable _decimals;
    bool public noReturn;
    bool public requireZeroApproval;
    bool public silentApproval;
    bool public skipAllowanceConsumption;
    bool public returnFalseTransferFrom;
    address public failingTransferFromSender;
    bool public revertingSenderFailure;
    bool public returnFalseTransfer;
    bool public revertTransferFrom;
    bool public revertTransfer;
    bool public failBalanceRead;
    uint256 public approveCalls;
    uint256 public failApprovalAt;
    address public gateway;
    uint256 public pullTax;
    uint256 public refundTax;
    uint256 public extraSenderDebit;
    address public callbackTarget;
    bytes public callbackData;
    uint8 public callbackStages; // 1 = transferFrom, 2 = approve, 4 = transfer
    bool public propagateCallbackFailure;
    bool public callbackAttempted;
    bool public callbackSucceeded;
    bytes public callbackResult;

    error MockFailure();

    constructor(string memory symbol_, uint8 decimals_) ERC20(symbol_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function setCompatibility(bool noReturn_, bool requireZero_, bool skipConsumption_) external {
        noReturn = noReturn_;
        requireZeroApproval = requireZero_;
        skipAllowanceConsumption = skipConsumption_;
    }

    function setApprovalFailure(uint256 callNumber, bool silent) external {
        failApprovalAt = callNumber;
        silentApproval = silent;
    }

    function setTransferFailures(bool pullFalse, bool pushFalse, bool pullRevert, bool pushRevert)
        external
    {
        returnFalseTransferFrom = pullFalse;
        returnFalseTransfer = pushFalse;
        revertTransferFrom = pullRevert;
        revertTransfer = pushRevert;
    }

    function setSenderTransferFailure(address sender, bool revertInsteadOfFalse) external {
        failingTransferFromSender = sender;
        revertingSenderFailure = revertInsteadOfFalse;
    }

    function setBalanceReadFailure(bool failure) external {
        failBalanceRead = failure;
    }

    function setTaxes(address gateway_, uint256 pullTax_, uint256 refundTax_, uint256 extraDebit_)
        external
    {
        gateway = gateway_;
        pullTax = pullTax_;
        refundTax = refundTax_;
        extraSenderDebit = extraDebit_;
    }

    function setCallback(address target, bytes memory data, uint8 stages, bool propagate) external {
        callbackTarget = target;
        callbackData = data;
        callbackStages = stages;
        propagateCallbackFailure = propagate;
    }

    function forceAllowance(address owner_, address spender, uint256 amount) external {
        _approve(owner_, spender, amount);
    }

    function balanceOf(address account) public view override returns (uint256) {
        if (failBalanceRead) revert MockFailure();
        return super.balanceOf(account);
    }

    function approve(address spender, uint256 value) public override returns (bool) {
        ++approveCalls;
        if (failApprovalAt != 0 && approveCalls >= failApprovalAt) return false;
        if (requireZeroApproval && allowance(msg.sender, spender) != 0 && value != 0) {
            revert MockFailure();
        }
        if (!silentApproval) _approve(msg.sender, spender, value);
        _callback(2);
        if (noReturn) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        if (from == failingTransferFromSender) {
            if (revertingSenderFailure) revert MockFailure();
            return false;
        }
        if (revertTransferFrom) revert MockFailure();
        if (returnFalseTransferFrom) return false;
        if (!skipAllowanceConsumption) _spendAllowance(from, msg.sender, value);
        uint256 tax = to == gateway ? pullTax : 0;
        _transfer(from, to, value - tax);
        if (tax != 0) _burn(from, tax);
        if (extraSenderDebit != 0 && to == gateway) _burn(from, extraSenderDebit);
        _callback(1);
        if (noReturn) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (revertTransfer) revert MockFailure();
        if (returnFalseTransfer) return false;
        uint256 tax = msg.sender == gateway ? refundTax : 0;
        _transfer(msg.sender, to, value - tax);
        if (tax != 0) _burn(msg.sender, tax);
        _callback(4);
        if (noReturn) {
            assembly ("memory-safe") { return(0, 0) }
        }
        return true;
    }

    function _callback(uint8 stage) private {
        if (callbackTarget == address(0) || (callbackStages & stage) == 0) return;
        callbackAttempted = true;
        (callbackSucceeded, callbackResult) = callbackTarget.call(callbackData);
        if (!callbackSucceeded && propagateCallbackFailure) revert MockFailure();
    }
}
