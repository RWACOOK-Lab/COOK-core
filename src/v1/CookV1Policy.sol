// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ECDSA } from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { SqrtPriceMath } from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { FixedPoint128 } from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Pool } from "@uniswap/v4-core/src/libraries/Pool.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { CookV1Token } from "./CookV1Token.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ICookV1RewardState {
    function totalLiability(address asset) external view returns (uint256);
    function rewardEpochs(address meme, address asset, uint256 epoch)
        external
        view
        returns (uint256 budget, uint256 paid, bool rolled);
    function dividendClaimed(address meme, address asset, uint256 epoch, address holder)
        external
        view
        returns (bool);
}

contract CookV1Policy {
    using StateLibrary for IPoolManager;

    struct BuybackPermit {
        PoolId poolId;
        address meme;
        address stock;
        uint128 amountIn;
        uint128 minMemeOut;
        uint128 minExecutionAmount;
        uint64 validAfter;
        uint64 deadline;
        uint256 nonce;
        uint256 policyVersion;
    }

    struct CompoundPermit {
        PoolId poolId;
        uint256 tokenId;
        uint128 amount0Max;
        uint128 amount1Max;
        uint128 minLiquidity;
        uint160 minSqrtPriceX96;
        uint160 maxSqrtPriceX96;
        uint64 deadline;
        uint256 nonce;
        uint256 policyVersion;
    }

    bytes32 private constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant BUYBACK_TYPEHASH = keccak256(
        "BuybackPermit(bytes32 poolId,address meme,address stock,uint128 amountIn,uint128 minMemeOut,uint128 minExecutionAmount,uint64 validAfter,uint64 deadline,uint256 nonce,uint256 policyVersion)"
    );
    bytes32 private constant COMPOUND_TYPEHASH = keccak256(
        "CompoundPermit(bytes32 poolId,uint256 tokenId,uint128 amount0Max,uint128 amount1Max,uint128 minLiquidity,uint160 minSqrtPriceX96,uint160 maxSqrtPriceX96,uint64 deadline,uint256 nonce,uint256 policyVersion)"
    );

    address public immutable quoteManager;
    address public quoteSigner;
    uint256 public policyVersion = 1;

    event QuotePolicyChanged(address indexed signer, uint256 indexed policyVersion, bool rotated);

    error InvalidQuoteConfiguration();
    error UnauthorizedQuoteManager();
    error InvalidPermit();

    constructor(address manager_, address signer_) {
        if (manager_ == address(0) || signer_ == address(0)) revert InvalidQuoteConfiguration();
        quoteManager = manager_;
        quoteSigner = signer_;
        emit QuotePolicyChanged(signer_, 1, true);
    }

    function setQuoteSigner(address signer) external {
        if (msg.sender != quoteManager) revert UnauthorizedQuoteManager();
        if (signer == address(0) || signer == quoteSigner) revert InvalidQuoteConfiguration();
        quoteSigner = signer;
        emit QuotePolicyChanged(signer, ++policyVersion, true);
    }

    function revokeQuotePermits() external {
        if (msg.sender != quoteManager) revert UnauthorizedQuoteManager();
        emit QuotePolicyChanged(quoteSigner, ++policyVersion, false);
    }

    function domainSeparator(address verifyingContract) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256("Cook.fun V1"),
                keccak256("1"),
                block.chainid,
                verifyingContract
            )
        );
    }

    function getBuybackDigest(address verifyingContract, BuybackPermit calldata permit)
        public
        view
        returns (bytes32)
    {
        return _typedDataHash(verifyingContract, keccak256(abi.encode(BUYBACK_TYPEHASH, permit)));
    }

    function getCompoundDigest(address verifyingContract, CompoundPermit calldata permit)
        public
        view
        returns (bytes32)
    {
        return _typedDataHash(verifyingContract, keccak256(abi.encode(COMPOUND_TYPEHASH, permit)));
    }

    function verifyBuyback(BuybackPermit calldata p, bytes calldata signature) external view {
        _checkSignature(getBuybackDigest(msg.sender, p), p.policyVersion, signature);
    }

    function verifyCompound(CompoundPermit calldata p, bytes calldata signature) external view {
        _checkSignature(getCompoundDigest(msg.sender, p), p.policyVersion, signature);
    }

    function _checkSignature(bytes32 digest, uint256 version, bytes calldata signature)
        private
        view
    {
        if (version != policyVersion || ECDSA.recover(digest, signature) != quoteSigner) {
            revert InvalidPermit();
        }
    }

    function _typedDataHash(address verifyingContract, bytes32 structHash)
        private
        view
        returns (bytes32)
    {
        return
            keccak256(abi.encodePacked(hex"1901", domainSeparator(verifyingContract), structHash));
    }

    function liquidityForCompound(
        uint160 lower,
        uint160 price,
        uint160 upper,
        uint256 max0,
        uint256 max1,
        uint128 capacity,
        uint128 minimum
    ) external pure returns (uint256 added, uint256 amount0, uint256 amount1) {
        // If one reserve can fund more than the tick capacity, its exact larger limit
        // is immaterial. Avoid overflows when the price is one unit from a boundary.
        uint128 above = capacity + 1;
        uint256 q96 = 1 << 96;
        uint256 liquidity0 = max0 >= SqrtPriceMath.getAmount0Delta(price, upper, above, true)
            ? above
            : FullMath.mulDiv(max0, FullMath.mulDiv(price, upper, q96), upper - price);
        uint256 liquidity1 = max1 >= SqrtPriceMath.getAmount1Delta(lower, price, above, true)
            ? above
            : FullMath.mulDiv(max1, q96, price - lower);
        added = Math.min(liquidity0, liquidity1);
        if (added < minimum && minimum <= capacity) {
            // The token0 inverse uses a rounded intermediate. Test the exact
            // forward amounts at the signed minimum before deciding to skip.
            uint256 exact0 = SqrtPriceMath.getAmount0Delta(price, upper, minimum, true);
            uint256 exact1 = SqrtPriceMath.getAmount1Delta(lower, price, minimum, true);
            if (exact0 <= max0 && exact1 <= max1) return (minimum, exact0, exact1);
        }
        if (added == 0 || added > capacity) return (added, 0, 0);
        // safecast: added <= capacity.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint128 liquidity = uint128(added);
        amount0 = SqrtPriceMath.getAmount0Delta(price, upper, liquidity, true);
        amount1 = SqrtPriceMath.getAmount1Delta(lower, price, liquidity, true);
    }

    function feesOwed(
        IPoolManager manager,
        PoolId poolId,
        address owner,
        int24 tickLower,
        int24 tickUpper,
        uint256 tokenId,
        uint128 liquidity
    ) external view returns (uint256 amount0, uint256 amount1) {
        (, uint256 previous0, uint256 previous1) =
            manager.getPositionInfo(poolId, owner, tickLower, tickUpper, bytes32(tokenId));
        (uint256 current0, uint256 current1) =
            manager.getFeeGrowthInside(poolId, tickLower, tickUpper);
        unchecked {
            // Uniswap fee growth is accumulated modulo 2^256.
            amount0 = FullMath.mulDiv(current0 - previous0, liquidity, FixedPoint128.Q128);
            amount1 = FullMath.mulDiv(current1 - previous1, liquidity, FixedPoint128.Q128);
        }
    }

    function remainingCapacity(
        IPoolManager manager,
        PoolId poolId,
        int24 tickLower,
        int24 tickUpper,
        int24 spacing
    ) external view returns (uint128) {
        uint128 max = Pool.tickSpacingToMaxLiquidityPerTick(spacing);
        (uint128 lowerGross,) = manager.getTickLiquidity(poolId, tickLower);
        (uint128 upperGross,) = manager.getTickLiquidity(poolId, tickUpper);
        return max - (lowerGross > upperGross ? lowerGross : upperGross);
    }

    function sqrtBounds(int24 tickLower, int24 tickUpper)
        external
        pure
        returns (uint160 lower, uint160 upper)
    {
        return (TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper));
    }

    function dividendClaimable(
        ICookV1RewardState vault,
        address meme,
        address asset,
        uint256 epoch,
        address holder
    ) external view returns (uint256 amount, bool matured) {
        matured = epoch < block.timestamp / 1 days;
        (uint256 budget,,) = vault.rewardEpochs(meme, asset, epoch);
        if (budget == 0 || vault.dividendClaimed(meme, asset, epoch, holder)) return (0, matured);
        (uint256 weight, uint256 totalWeight) = CookV1Token(meme).dividendWeights(holder, epoch);
        if (weight != 0) amount = FullMath.mulDiv(budget, weight, totalWeight);
    }

    function assetBacking(ICookV1RewardState vault, address asset)
        external
        view
        returns (uint256 balance, uint256 liability, uint256 unassigned)
    {
        balance = IERC20(asset).balanceOf(address(vault));
        liability = vault.totalLiability(asset);
        if (balance > liability) unassigned = balance - liability;
    }
}
