// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Create2 } from "@openzeppelin/contracts/utils/Create2.sol";
import { Address } from "@openzeppelin/contracts/utils/Address.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { CookV1Token } from "./CookV1Token.sol";
import { CookV1Vault, ICookPositionManager } from "./CookV1Vault.sol";
import { LaunchMath } from "./LaunchMath.sol";
import { CookV1Policy } from "./CookV1Policy.sol";

contract CookV1Factory is ReentrancyGuard {
    using StateLibrary for IPoolManager;

    struct LaunchParams {
        string name;
        string symbol;
        uint64 wholeSupply;
        bytes32 salt;
        address dev;
        uint24 lpFee;
        uint16 dividendBps;
        uint16 buybackBps;
        uint16 devBps;
        LaunchMath.PoolInput[] pools;
    }

    struct Launch {
        address creator;
        address dev;
        uint128 initialSupply;
        uint24 lpFee;
        uint16 dividendBps;
        uint16 buybackBps;
        uint16 devBps;
    }

    uint256 public immutable nativeIssuanceFee;
    IPoolManager public immutable poolManager;
    CookV1Vault public immutable vault;
    LaunchMath.Template public template;

    address public issuanceFeeRecipient;
    address public tradeFeeRecipient;
    uint256 public nativeIssuanceFeesAccrued;
    mapping(address => Launch) public launches;
    mapping(address => PoolId[]) private launchPools;

    event LaunchCreated(
        address indexed meme,
        address indexed creator,
        address indexed dev,
        string name,
        string symbol,
        uint128 initialSupply,
        uint24 lpFee,
        uint16 dividendBps,
        uint16 buybackBps,
        uint16 devBps,
        bytes32 salt,
        address[] stocks
    );
    event PoolRegistered(
        PoolId indexed poolId,
        address indexed meme,
        address indexed stock,
        address currency0,
        address currency1,
        uint24 lpFee,
        int24 tickSpacing,
        int24 tickLower,
        int24 tickUpper,
        uint160 sqrtPriceX96,
        uint160 targetSqrtStockPerMemeX96,
        uint160 alignedSqrtStockPerMemeX96,
        uint128 inventory,
        uint128 deposited,
        uint128 liquidity,
        uint128 dust,
        uint16 weightBps,
        uint256 tokenId
    );
    event CreationFeePaid(
        address indexed meme, address indexed payer, address indexed recipient, uint256 amount
    );
    event IssuanceFeesClaimed(address indexed recipient, uint256 amount);
    event IssuanceFeeRecipientChanged(address indexed previous, address indexed recipient);
    event TradeFeeRecipientChanged(address indexed previous, address indexed recipient);
    event ExecutionPolicyConfigured(
        address indexed policy, address indexed signer, uint256 version
    );

    error InvalidRecipient();
    error InvalidMetadata();
    error InvalidSupply();
    error InvalidLpFee();
    error InvalidAllocation();
    error InvalidAssets();
    error InvalidStock(address stock);
    error InvalidWeights();
    error IncorrectIssuanceFee(uint256 expected, uint256 supplied);
    error TokenAlreadyDeployed(address token);
    error PoolAlreadyInitialized(PoolId poolId);
    error Unauthorized();

    constructor(
        IPoolManager poolManager_,
        ICookPositionManager positionManager_,
        LaunchMath.Template memory template_,
        uint256 issuanceFee_,
        address issuanceRecipient_,
        address tradeRecipient_,
        uint16 maxHarvestBatch_,
        CookV1Policy policy
    ) {
        if (issuanceRecipient_ == address(0) || tradeRecipient_ == address(0)) revert InvalidRecipient();
        LaunchMath.validate(template_);
        template = template_;
        poolManager = poolManager_;
        vault = new CookV1Vault(poolManager_, positionManager_, maxHarvestBatch_, policy);
        nativeIssuanceFee = issuanceFee_;
        issuanceFeeRecipient = issuanceRecipient_;
        tradeFeeRecipient = tradeRecipient_;
        emit IssuanceFeeRecipientChanged(address(0), issuanceRecipient_);
        emit TradeFeeRecipientChanged(address(0), tradeRecipient_);
        emit ExecutionPolicyConfigured(
            address(policy), policy.quoteSigner(), policy.policyVersion()
        );
    }

    function getLaunchPools(address meme) external view returns (PoolId[] memory) {
        return launchPools[meme];
    }

    function predictTokenAddress(address creator, LaunchParams calldata params)
        public
        view
        returns (address)
    {
        return Create2.computeAddress(
            _salt(creator, params.salt),
            keccak256(
                bytes.concat(
                    type(CookV1Token).creationCode,
                    abi.encode(
                        params.name,
                        params.symbol,
                        vault,
                        poolManager,
                        uint256(params.wholeSupply) * 1 ether
                    )
                )
            )
        );
    }

    function previewLaunch(address creator, LaunchParams calldata params)
        external
        view
        returns (address meme, uint256 issuanceFee, LaunchMath.PoolPreview[] memory previews)
    {
        (meme, previews) = _preview(creator, params, _supply(params.wholeSupply));
        issuanceFee = nativeIssuanceFee;
    }

    function createLaunch(LaunchParams calldata params)
        external
        payable
        nonReentrant
        returns (address meme, PoolId[] memory poolIds)
    {
        if (msg.value != nativeIssuanceFee) {
            revert IncorrectIssuanceFee(nativeIssuanceFee, msg.value);
        }
        uint128 supply = _supply(params.wholeSupply);
        LaunchMath.PoolPreview[] memory previews;
        (meme, previews) = _preview(msg.sender, params, supply);
        new CookV1Token{ salt: _salt(msg.sender, params.salt) }(
            params.name, params.symbol, address(vault), address(poolManager), supply
        );

        launches[meme] = Launch(
            msg.sender,
            params.dev,
            supply,
            params.lpFee,
            params.dividendBps,
            params.buybackBps,
            params.devBps
        );
        nativeIssuanceFeesAccrued += msg.value;
        address[] memory stocks = new address[](previews.length);
        for (uint256 i; i < previews.length; ++i) {
            stocks[i] = params.pools[i].stock;
        }
        emit LaunchCreated(
            meme,
            msg.sender,
            params.dev,
            params.name,
            params.symbol,
            supply,
            params.lpFee,
            params.dividendBps,
            params.buybackBps,
            params.devBps,
            params.salt,
            stocks
        );
        emit CreationFeePaid(meme, msg.sender, issuanceFeeRecipient, msg.value);

        poolIds = new PoolId[](previews.length);
        for (uint256 i; i < previews.length; ++i) {
            LaunchMath.PoolPreview memory p = previews[i];
            LaunchMath.PoolInput calldata input = params.pools[i];
            uint256 tokenId = vault.openPool(meme, input.stock, p);
            launchPools[meme].push(p.poolId);
            poolIds[i] = p.poolId;
            emit PoolRegistered(
                p.poolId,
                meme,
                input.stock,
                Currency.unwrap(p.key.currency0),
                Currency.unwrap(p.key.currency1),
                params.lpFee,
                p.key.tickSpacing,
                p.tickLower,
                p.tickUpper,
                p.sqrtPriceX96,
                p.targetSqrtStockPerMemeX96,
                p.alignedSqrtStockPerMemeX96,
                p.inventory,
                p.expectedDeposited,
                p.liquidity,
                p.dust,
                input.weightBps,
                tokenId
            );
        }
    }

    function setIssuanceFeeRecipient(address recipient) external nonReentrant {
        if (msg.sender != issuanceFeeRecipient) revert Unauthorized();
        if (recipient == address(0)) revert InvalidRecipient();
        issuanceFeeRecipient = recipient;
        emit IssuanceFeeRecipientChanged(msg.sender, recipient);
    }

    function setTradeFeeRecipient(address recipient) external nonReentrant {
        if (msg.sender != tradeFeeRecipient) revert Unauthorized();
        if (recipient == address(0)) revert InvalidRecipient();
        tradeFeeRecipient = recipient;
        emit TradeFeeRecipientChanged(msg.sender, recipient);
    }

    function claimIssuanceFees() external nonReentrant returns (uint256 amount) {
        if (msg.sender != issuanceFeeRecipient) revert Unauthorized();
        amount = nativeIssuanceFeesAccrued;
        if (amount != 0) {
            nativeIssuanceFeesAccrued = 0;
            Address.sendValue(payable(msg.sender), amount);
            emit IssuanceFeesClaimed(msg.sender, amount);
        }
    }

    function _preview(address creator, LaunchParams calldata params, uint128 supply)
        private
        view
        returns (address meme, LaunchMath.PoolPreview[] memory previews)
    {
        if (!_validMetadata(bytes(params.name), 64) || !_validMetadata(bytes(params.symbol), 16)) {
            revert InvalidMetadata();
        }
        if (params.dev == address(0)) revert InvalidRecipient();
        if (params.lpFee != 10_000 && params.lpFee != 20_000 && params.lpFee != 30_000) {
            revert InvalidLpFee();
        }
        if (uint256(params.dividendBps) + params.buybackBps + params.devBps != 7000) {
            revert InvalidAllocation();
        }
        uint256 count = params.pools.length;
        if (
            count == 0 || count > 2
                || (count == 2 && params.pools[0].stock == params.pools[1].stock)
        ) {
            revert InvalidAssets();
        }
        uint256 weights = params.pools[0].weightBps;
        if (count == 2) {
            if (weights == 0 || params.pools[1].weightBps == 0) revert InvalidWeights();
            weights += params.pools[1].weightBps;
        }
        if (weights != LaunchMath.BPS) revert InvalidWeights();

        meme = predictTokenAddress(creator, params);
        if (meme.code.length != 0) revert TokenAlreadyDeployed(meme);
        previews = new LaunchMath.PoolPreview[](count);
        LaunchMath.Template memory config = template;
        uint128 remaining = supply;
        for (uint256 i; i < count; ++i) {
            LaunchMath.PoolInput calldata input = params.pools[i];
            _validateStock(input.stock, meme);
            // safecast: input.weightBps <= BPS.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 inventory = i == count - 1
                ? remaining
                : uint128(uint256(supply) * input.weightBps / LaunchMath.BPS);
            remaining -= inventory;
            LaunchMath.PoolPreview memory p =
                LaunchMath.preview(config, meme, params.lpFee, input, inventory);
            (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(p.poolId);
            if (sqrtPriceX96 != 0) revert PoolAlreadyInitialized(p.poolId);
            previews[i] = p;
        }
    }

    function _validateStock(address stock, address meme) private view {
        if (stock.code.length == 0 || stock == meme) revert InvalidStock(stock);
        (bool ok, bytes memory data) = stock.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || data.length != 32 || abi.decode(data, (uint256)) != 18) {
            revert InvalidStock(stock);
        }
    }

    function _validMetadata(bytes calldata value, uint256 maxBytes) private pure returns (bool) {
        if (value.length == 0 || value.length > maxBytes) return false;
        for (uint256 i; i < value.length;) {
            uint8 lead = uint8(value[i++]);
            if (lead < 0x80) {
                if (lead < 0x20 || lead == 0x7f) return false;
                continue;
            }
            if (lead < 0xc2 || lead > 0xf4) return false;
            uint256 continuation = lead < 0xe0 ? 1 : lead < 0xf0 ? 2 : 3;
            if (i + continuation > value.length) return false;
            uint8 second = uint8(value[i]);
            // Exclude overlong encodings, UTF-16 surrogates and values beyond U+10FFFF.
            if (
                (lead == 0xe0 && second < 0xa0) || (lead == 0xed && second >= 0xa0)
                    || (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second >= 0x90)
            ) return false;
            for (uint256 end = i + continuation; i < end; ++i) {
                if (uint8(value[i]) & 0xc0 != 0x80) return false;
            }
        }
        return true;
    }

    function _supply(uint64 wholeSupply) private pure returns (uint128) {
        if (
            wholeSupply != 21_000_000 && wholeSupply != 1_000_000_000
                && wholeSupply != 10_000_000_000
        ) {
            revert InvalidSupply();
        }
        return uint128(wholeSupply) * 1 ether;
    }

    function _salt(address creator, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(creator, salt));
    }
}
