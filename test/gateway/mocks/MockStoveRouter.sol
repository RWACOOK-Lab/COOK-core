// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ECDSA } from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IStoveRouter } from "../../../src/interfaces/IStoveRouter.sol";
import { MockERC20 } from "./MockERC20.sol";

/// @dev Models documented EIP-712 verification and replay protection. Settlement knobs intentionally
/// do not claim to reproduce Stove production fee/mint internals; real integration remains a release gate.
contract MockStoveRouter is IStoveRouter {
    using SafeERC20 for IERC20;

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 quoteId,string ticker,uint16 exchange,bool isBuy,uint256 chainId,string amountType,uint256 amountIn,uint256 amountInUsed,uint256 amountOut,uint256 feeAmount,address stockToken,address assetToken,uint256 price,uint256 expiresAt)"
    );
    address public immutable signer;
    mapping(bytes32 => bool) public override isQuoteUsed;
    bool public failExecute;
    bool public overrideSpend;
    bool public overrideOutput;
    uint256 public spend;
    uint256 public output;
    uint256 public extraGatewayBurn;
    uint256 public userOutputBurn;
    uint256 public gatewayOutputBurn;
    uint256 public giftInput;
    bool public deliverToGateway;
    bool public fakeReturn;
    address public lastCaller;
    address public lastRecipient;
    address public callbackTarget;
    bytes public callbackData;
    bool public propagateCallbackFailure;
    bool public callbackAttempted;
    bool public callbackSucceeded;
    bytes public callbackResult;
    bool public requireWhitelistedCaller;
    mapping(address => bool) public callers;

    error InvalidSignature();
    error QuoteExpired();
    error QuoteAlreadyUsed();
    error ChainIdMismatch();
    error UnauthorizedCaller();
    error RouterFailure();

    constructor(address signer_) {
        signer = signer_;
    }

    function DOMAIN_SEPARATOR() external view override returns (bytes32) {
        return _domainSeparator();
    }

    function getQuoteDigest(Quote calldata q) public view override returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                _domainSeparator(),
                keccak256(
                    abi.encode(
                        QUOTE_TYPEHASH,
                        q.quoteId,
                        keccak256(bytes(q.ticker)),
                        q.exchange,
                        q.isBuy,
                        q.chainId,
                        keccak256(bytes(q.amountType)),
                        q.amountIn,
                        q.amountInUsed,
                        q.amountOut,
                        q.feeAmount,
                        q.stockToken,
                        q.assetToken,
                        q.price,
                        q.expiresAt
                    )
                )
            )
        );
    }

    function _domainSeparator() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("StoveRouter"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    function configureSettlement(
        bool spendOverride,
        uint256 spend_,
        bool outputOverride,
        uint256 output_
    ) external {
        overrideSpend = spendOverride;
        spend = spend_;
        overrideOutput = outputOverride;
        output = output_;
    }

    function configureAttacks(
        uint256 gatewayBurn,
        uint256 outputBurn,
        uint256 gift,
        bool wrongRecipient,
        bool bogusReturn
    ) external {
        extraGatewayBurn = gatewayBurn;
        userOutputBurn = outputBurn;
        giftInput = gift;
        deliverToGateway = wrongRecipient;
        fakeReturn = bogusReturn;
    }

    function setGatewayOutputBurn(uint256 amount) external {
        gatewayOutputBurn = amount;
    }

    function setExecuteFailure(bool failure) external {
        failExecute = failure;
    }

    function setWhitelist(address caller, bool allowed, bool enforce) external {
        callers[caller] = allowed;
        requireWhitelistedCaller = enforce;
    }

    function setCallback(address target, bytes memory data, bool propagate) external {
        callbackTarget = target;
        callbackData = data;
        propagateCallbackFailure = propagate;
    }

    function execute(Quote calldata q, bytes calldata signature, address recipient)
        external
        override
        returns (uint256 amountOut)
    {
        if (requireWhitelistedCaller && !callers[msg.sender]) revert UnauthorizedCaller();
        if (q.chainId != block.chainid) revert ChainIdMismatch();
        if (block.timestamp >= q.expiresAt) revert QuoteExpired();
        if (isQuoteUsed[q.quoteId]) revert QuoteAlreadyUsed();
        (address recovered, ECDSA.RecoverError error,) =
            ECDSA.tryRecover(getQuoteDigest(q), signature);
        if (error != ECDSA.RecoverError.NoError || recovered != signer) revert InvalidSignature();
        isQuoteUsed[q.quoteId] = true;
        lastCaller = msg.sender;
        lastRecipient = recipient;
        address input = q.isBuy ? q.assetToken : q.stockToken;
        address out = q.isBuy ? q.stockToken : q.assetToken;
        // Test-specific fee rule: buy fee is extra input; redemption's amountOut is net output.
        uint256 spent = overrideSpend ? spend : q.amountInUsed + (q.isBuy ? q.feeAmount : 0);
        amountOut = overrideOutput ? output : q.amountOut;
        IERC20(input).safeTransferFrom(msg.sender, address(this), spent);
        MockERC20(out).mint(deliverToGateway ? msg.sender : recipient, amountOut);
        if (extraGatewayBurn != 0) MockERC20(input).burn(msg.sender, extraGatewayBurn);
        if (userOutputBurn != 0) MockERC20(out).burn(recipient, userOutputBurn);
        if (gatewayOutputBurn != 0) MockERC20(out).burn(msg.sender, gatewayOutputBurn);
        if (giftInput != 0) MockERC20(input).mint(msg.sender, giftInput);
        if (callbackTarget != address(0)) {
            callbackAttempted = true;
            (callbackSucceeded, callbackResult) = callbackTarget.call(callbackData);
            if (!callbackSucceeded && propagateCallbackFailure) revert RouterFailure();
        }
        if (failExecute) revert RouterFailure();
        if (fakeReturn) return type(uint256).max;
    }
}
