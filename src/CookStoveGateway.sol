// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { IStoveRouter } from "./interfaces/IStoveRouter.sol";

/// @notice Atomic, non-custodial Stove mint/redeem gateway. Users approve this contract.
/// @dev The router verifies Stove signatures and quote replay protection. Its implementation
/// and token behavior are trusted dependencies that must be verified before production use.
/// No recovery function exists: directly transferred tokens or forced native currency are stuck.
contract CookStoveGateway is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Balances {
        uint256 gatewayInput;
        uint256 userInput;
        uint256 userOutput;
        uint256 gatewayOutput;
    }

    IStoveRouter public immutable stoveRouter;
    mapping(address assetToken => bool supported) private supportedAssets;

    error InvalidContract(address account);
    error InvalidQuote();
    error ChainIdMismatch();
    error QuoteExpired();
    error UnsupportedAsset();
    error InputOutputSame();
    error InvalidAmount();
    error InsufficientBalance(uint256 balance, uint256 required);
    error InputTransferMismatch();
    error AllowanceMismatch();
    error InputBalanceMismatch();
    error OutputBalanceMismatch();
    error InsufficientOutput(uint256 received, uint256 required);
    error RefundMismatch();
    error RenunciationDisabled();

    event AssetSupportUpdated(address indexed assetToken, bool supported);

    event TradeExecuted(
        bytes32 indexed quoteId,
        address indexed caller,
        address indexed stockToken,
        bool isBuy,
        address inputToken,
        address outputToken,
        uint256 amountInSpent,
        uint256 amountOutReceived,
        uint256 amountRefunded
    );

    constructor(address router_, address initialAssetToken_, address owner_) Ownable(owner_) {
        if (router_.code.length == 0) revert InvalidContract(router_);
        stoveRouter = IStoveRouter(router_);
        _setAssetSupported(initialAssetToken_, true);
    }

    function isSupportedAsset(address token) public view returns (bool) {
        return supportedAssets[token];
    }

    /// @notice Enable or disable settlement in an asset for both buys and sells.
    /// @dev Changes are allowed while paused, but not during a trade's external callbacks.
    function setAssetSupported(address assetToken, bool supported) external nonReentrant onlyOwner {
        _setAssetSupported(assetToken, supported);
    }

    function _setAssetSupported(address assetToken, bool supported) private {
        if (supported) {
            if (assetToken.code.length == 0) revert InvalidContract(assetToken);
            if (assetToken == address(stoveRouter)) revert UnsupportedAsset();
        }
        if (supportedAssets[assetToken] == supported) return;
        supportedAssets[assetToken] = supported;
        emit AssetSupportUpdated(assetToken, supported);
    }

    /// @notice Spend at most maxAmountIn and receive at least minAmountOut in this transaction.
    /// @dev The caller must hold and approve the entire budget; unused input is refunded.
    /// Input tokens must transfer exact amounts without fees or rebases. All failures revert
    /// the router execution as well, including quote consumption and intermediary allowances.
    function trade(
        IStoveRouter.Quote calldata quote,
        bytes calldata stoveSignature,
        uint256 maxAmountIn,
        uint256 minAmountOut
    )
        external
        nonReentrant
        whenNotPaused
        returns (uint256 amountInSpent, uint256 amountOutReceived)
    {
        _validate(quote, stoveSignature, maxAmountIn, minAmountOut);
        IERC20 input = IERC20(quote.isBuy ? quote.assetToken : quote.stockToken);
        IERC20 output = IERC20(quote.isBuy ? quote.stockToken : quote.assetToken);
        Balances memory beforeTrade = Balances({
            gatewayInput: input.balanceOf(address(this)),
            userInput: input.balanceOf(msg.sender),
            userOutput: output.balanceOf(msg.sender),
            gatewayOutput: output.balanceOf(address(this))
        });
        if (beforeTrade.userInput < maxAmountIn) {
            revert InsufficientBalance(beforeTrade.userInput, maxAmountIn);
        }

        input.safeTransferFrom(msg.sender, address(this), maxAmountIn);
        uint256 funded = input.balanceOf(address(this));
        // Exact transfers are required: taxes or rebases must revert, not change the user's budget.
        // forge-lint: disable-start(incorrect-strict-equality)
        if (
            funded < beforeTrade.gatewayInput || funded - beforeTrade.gatewayInput != maxAmountIn
                || input.balanceOf(msg.sender) != beforeTrade.userInput - maxAmountIn
        ) revert InputTransferMismatch();
        // forge-lint: disable-end(incorrect-strict-equality)

        input.forceApprove(address(stoveRouter), maxAmountIn);
        if (input.allowance(address(this), address(stoveRouter)) != maxAmountIn) {
            revert AllowanceMismatch();
        }
        // Measure actual user balances rather than trusting the router's reported output.
        // forge-lint: disable-next-line(unused-return)
        stoveRouter.execute(quote, stoveSignature, msg.sender);
        input.forceApprove(address(stoveRouter), 0);
        if (input.allowance(address(this), address(stoveRouter)) != 0) revert AllowanceMismatch();

        uint256 remaining = input.balanceOf(address(this));
        if (remaining < beforeTrade.gatewayInput) revert InputBalanceMismatch();
        uint256 refund = remaining - beforeTrade.gatewayInput;
        if (refund > maxAmountIn) revert InputBalanceMismatch();
        amountInSpent = maxAmountIn - refund;
        if (refund != 0) input.safeTransfer(msg.sender, refund);
        // Both exact balances are the refund invariant for the supported non-taxed input tokens.
        // forge-lint: disable-start(incorrect-strict-equality)
        if (
            input.balanceOf(address(this)) != beforeTrade.gatewayInput
                || input.balanceOf(msg.sender) != beforeTrade.userInput - amountInSpent
        ) revert RefundMismatch();
        // forge-lint: disable-end(incorrect-strict-equality)
        // A refund token hook must not restore an allowance after the earlier approval clear.
        if (input.allowance(address(this), address(stoveRouter)) != 0) revert AllowanceMismatch();

        uint256 received = output.balanceOf(msg.sender);
        if (
            received < beforeTrade.userOutput
                || output.balanceOf(address(this)) < beforeTrade.gatewayOutput
        ) revert OutputBalanceMismatch();
        amountOutReceived = received - beforeTrade.userOutput;
        if (amountOutReceived < minAmountOut) {
            revert InsufficientOutput(amountOutReceived, minAmountOut);
        }
        // The entire trade is nonReentrant; only finalized actual amounts are emitted.
        // forge-lint: disable-start(reentrancy-events)
        emit TradeExecuted(
            quote.quoteId,
            msg.sender,
            quote.stockToken,
            quote.isBuy,
            address(input),
            address(output),
            amountInSpent,
            amountOutReceived,
            refund
        );
        // forge-lint: disable-end(reentrancy-events)
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @dev Ownership transfer remains the standard, immediate Ownable transferOwnership.
    function renounceOwnership() public view override onlyOwner {
        revert RenunciationDisabled();
    }

    function _validate(
        IStoveRouter.Quote calldata quote,
        bytes calldata signature,
        uint256 maxAmountIn,
        uint256 minAmountOut
    ) private view {
        if (quote.chainId != block.chainid) revert ChainIdMismatch();
        // The signed expiry is a protocol deadline, not a source of randomness.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= quote.expiresAt) revert QuoteExpired();
        if (!isSupportedAsset(quote.assetToken)) revert UnsupportedAsset();
        if (isSupportedAsset(quote.stockToken)) revert InputOutputSame();
        if (quote.stockToken.code.length == 0) revert InvalidContract(quote.stockToken);
        if (
            quote.quoteId == bytes32(0) || bytes(quote.ticker).length == 0
                || bytes(quote.amountType).length == 0 || signature.length == 0
        ) revert InvalidQuote();
        if (
            maxAmountIn == 0 || minAmountOut == 0 || quote.amountIn == 0 || quote.amountInUsed == 0
                || quote.amountOut == 0 || quote.amountInUsed > maxAmountIn
        ) revert InvalidAmount();
    }
}
