// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CookToken } from "./CookToken.sol";
import { IAssetRegistry } from "./interfaces/IAssetRegistry.sol";
import { ICookCore } from "./interfaces/ICookCore.sol";
import { ICookCoreIssuance } from "./interfaces/ICookCoreIssuance.sol";
import { ICookFactory } from "./interfaces/ICookFactory.sol";
import { ICookSwapExecutor } from "./interfaces/ICookSwapExecutor.sol";
import { CookFeeMath } from "./libraries/CookFeeMath.sol";
import { CookIssuanceMath } from "./libraries/CookIssuanceMath.sol";
import { CookRewardMath } from "./libraries/CookRewardMath.sol";
import { CookTypes } from "./types/CookTypes.sol";

interface IERC20Metadata {
    function decimals() external view returns (uint8);
}

/// @notice Atomic market creation module for allowlisted paired assets.
contract CookFactory is ICookFactory {
    address public immutable override core;
    address public immutable override assetRegistry;
    uint256 public immutable override nativeIssuanceFee;
    address public override issuanceFeeRecipient;
    address public override tradeFeeRecipient;

    uint256 public override nativeIssuanceFeesAccrued;
    mapping(address creator => uint256 nonce) public override creatorNonce;
    mapping(address token => bool) public override isCookToken;
    mapping(address token => bytes32 poolId) public override poolIdOf;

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
        address core_,
        address assetRegistry_,
        uint256 nativeIssuanceFee_,
        address issuanceFeeRecipient_,
        address tradeFeeRecipient_
    ) {
        if (core_ == address(0) || assetRegistry_ == address(0)) {
            revert Unauthorized();
        }
        if (issuanceFeeRecipient_ == address(0) || tradeFeeRecipient_ == address(0)) {
            revert InvalidFeeRecipient();
        }
        if (ICookCore(core_).factory() != address(this)) revert Unauthorized();
        address executor = ICookCore(core_).swapExecutor();
        if (
            executor == address(0) || ICookSwapExecutor(executor).core() != core_
                || address(ICookSwapExecutor(executor).poolManager())
                    != ICookCore(core_).poolManager()
        ) revert Unauthorized();
        core = core_;
        assetRegistry = assetRegistry_;
        nativeIssuanceFee = nativeIssuanceFee_;
        issuanceFeeRecipient = issuanceFeeRecipient_;
        tradeFeeRecipient = tradeFeeRecipient_;
        emit IssuanceFeeRecipientChanged(address(0), issuanceFeeRecipient_);
        emit TradeFeeRecipientChanged(address(0), tradeFeeRecipient_);
    }

    function createMarket(CreateMarketParams calldata params)
        external
        payable
        override
        nonReentrant
        returns (address token, bytes32 poolId)
    {
        if (msg.value != nativeIssuanceFee) {
            revert IncorrectNativeFee(nativeIssuanceFee, msg.value);
        }
        (CreationPreview memory preview, address predictedToken) = _preview(params, msg.sender);

        uint256 nonce = creatorNonce[msg.sender];
        bytes32 deploymentSalt = _deploymentSalt(msg.sender, nonce);
        creatorNonce[msg.sender] = nonce + 1;
        token = address(
            new CookToken{ salt: deploymentSalt }(
                params.name,
                params.symbol,
                params.initialSupply,
                core,
                ICookCore(core).poolManager()
            )
        );
        if (token != predictedToken) revert TokenDeploymentMismatch();

        poolId = ICookCore(core).computePoolId(token, params.pairedAsset);
        bytes32 launchSalt = keccak256(abi.encodePacked("COOK_LAUNCH_POSITION", token));
        CookTypes.LaunchParameters memory launchParams =
            _launchParameters(params, token, _pairedDecimals(params.pairedAsset));
        CookTypes.LaunchQuote memory quote = CookIssuanceMath.preview(launchParams);

        ICookCore(core)
            .registerMarket(
                ICookCore.RegisterMarketParams({
                    token: token,
                    pairedAsset: params.pairedAsset,
                    creator: msg.sender,
                    devRecipient: params.devRecipient,
                    poolId: poolId,
                    tradeFeeBps: params.tradeFeeBps,
                    holderWeight: params.holderWeight,
                    buybackWeight: params.buybackWeight,
                    devWeight: params.devWeight,
                    launchTickLower: quote.tickLower,
                    launchTickUpper: quote.tickUpper,
                    launchPositionSalt: launchSalt
                })
            );

        if (!CookToken(token).transfer(core, quote.pooledMeme)) {
            revert TokenDeploymentMismatch();
        }
        ICookCoreIssuance(core)
            .seedLaunchPosition(token, quote.initialSqrtPriceX96, quote.liquidity, quote.pooledMeme);
        if (quote.burnedTail != 0) CookToken(token).burn(quote.burnedTail);

        isCookToken[token] = true;
        poolIdOf[token] = poolId;
        nativeIssuanceFeesAccrued += msg.value;

        emit MarketCreated(
            token,
            params.pairedAsset,
            poolId,
            msg.sender,
            params.devRecipient,
            params.initialSupply,
            quote.initialSqrtPriceX96,
            quote.initialTick,
            quote.liquidity,
            quote.burnedTail
        );

        if (
            preview.initialSqrtPriceX96 != quote.initialSqrtPriceX96
                || preview.initialTick != quote.initialTick || preview.liquidity != quote.liquidity
                || preview.pooledMeme != quote.pooledMeme || preview.burnedTail != quote.burnedTail
                || preview.actualInitialFdv != quote.actualInitialFdv
        ) revert TokenDeploymentMismatch();
    }

    function previewCreation(CreateMarketParams calldata params)
        external
        view
        override
        returns (CreationPreview memory preview)
    {
        (preview,) = _preview(params, msg.sender);
    }

    function predictTokenAddress(address creator, CreateMarketParams calldata params)
        external
        view
        override
        returns (address token)
    {
        token = _predictToken(creator, creatorNonce[creator], params);
    }

    function setIssuanceFeeRecipient(address newRecipient) external override {
        address previousRecipient = issuanceFeeRecipient;
        if (msg.sender != previousRecipient) revert Unauthorized();
        if (newRecipient == address(0)) revert InvalidFeeRecipient();
        issuanceFeeRecipient = newRecipient;
        emit IssuanceFeeRecipientChanged(previousRecipient, newRecipient);
    }

    function setTradeFeeRecipient(address newRecipient) external override {
        address previousRecipient = tradeFeeRecipient;
        if (msg.sender != previousRecipient) revert Unauthorized();
        if (newRecipient == address(0)) revert InvalidFeeRecipient();
        tradeFeeRecipient = newRecipient;
        emit TradeFeeRecipientChanged(previousRecipient, newRecipient);
    }

    function claimIssuanceFees() external override nonReentrant returns (uint256 amount) {
        address recipient = issuanceFeeRecipient;
        if (msg.sender != recipient) revert Unauthorized();
        amount = nativeIssuanceFeesAccrued;
        if (amount == 0) revert NothingToClaim();
        nativeIssuanceFeesAccrued = 0;
        // State is cleared before the call, and nonReentrant remains active until this returns.
        // forge-lint: disable-next-line(reentrancy-eth)
        (bool success,) = payable(recipient).call{ value: amount }(bytes(""));
        if (!success) revert NativeTransferFailed();
        emit IssuanceFeesClaimed(recipient, amount);
    }

    function _preview(CreateMarketParams calldata params, address creator)
        private
        view
        returns (CreationPreview memory preview, address predictedToken)
    {
        if (params.devRecipient == address(0)) revert InvalidDevRecipient();
        if (params.pairedAsset == address(0)) revert InvalidPairedAsset();
        if (!IAssetRegistry(assetRegistry).isRegistered(params.pairedAsset)) {
            revert InvalidPairedAsset();
        }
        CookFeeMath.validateFee(params.tradeFeeBps);
        CookRewardMath.validateWeights(params.holderWeight, params.buybackWeight, params.devWeight);

        uint8 pairedDecimals = _pairedDecimals(params.pairedAsset);
        predictedToken = _predictToken(creator, creatorNonce[creator], params);
        CookTypes.LaunchQuote memory quote =
            CookIssuanceMath.preview(_launchParameters(params, predictedToken, pairedDecimals));
        preview = CreationPreview({
            initialSqrtPriceX96: quote.initialSqrtPriceX96,
            initialTick: quote.initialTick,
            liquidity: quote.liquidity,
            pooledMeme: quote.pooledMeme,
            burnedTail: quote.burnedTail,
            actualInitialFdv: quote.actualInitialFdv
        });
    }

    function _launchParameters(
        CreateMarketParams calldata params,
        address predictedToken,
        uint8 pairedDecimals
    ) private pure returns (CookTypes.LaunchParameters memory launchParams) {
        launchParams = CookTypes.LaunchParameters({
            initialSupply: params.initialSupply,
            initialFdv: params.initialFdv,
            pairedDecimals: pairedDecimals,
            memeIsToken0: predictedToken < params.pairedAsset,
            minimumInitialSqrtPriceX96: params.minimumInitialSqrtPriceX96,
            maximumInitialSqrtPriceX96: params.maximumInitialSqrtPriceX96,
            maximumTail: params.maximumTail
        });
    }

    function _pairedDecimals(address pairedAsset) private view returns (uint8 decimals_) {
        try IERC20Metadata(pairedAsset).decimals() returns (uint8 value) {
            decimals_ = value;
        } catch {
            revert InvalidPairedDecimals();
        }
        CookIssuanceMath.validatePairedDecimals(decimals_);
    }

    function _predictToken(address creator, uint256 nonce, CreateMarketParams calldata params)
        private
        view
        returns (address token)
    {
        bytes32 bytecodeHash = keccak256(
            bytes.concat(
                type(CookToken).creationCode,
                abi.encode(
                    params.name,
                    params.symbol,
                    params.initialSupply,
                    core,
                    ICookCore(core).poolManager()
                )
            )
        );
        bytes32 hash = keccak256(
            abi.encodePacked(
                bytes1(0xff), address(this), _deploymentSalt(creator, nonce), bytecodeHash
            )
        );
        token = address(uint160(uint256(hash)));
    }

    function _deploymentSalt(address creator, uint256 nonce) private pure returns (bytes32) {
        return keccak256(abi.encode(creator, nonce));
    }
}
