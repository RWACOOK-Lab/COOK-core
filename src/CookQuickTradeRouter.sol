// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { CookStoveGateway } from "./CookStoveGateway.sol";
import { ICookCore } from "./interfaces/ICookCore.sol";
import { ICookFactory } from "./interfaces/ICookFactory.sol";
import { ICookSwapExecutor } from "./interfaces/ICookSwapExecutor.sol";
import { IAssetRegistry } from "./interfaces/IAssetRegistry.sol";
import { IStoveRouter } from "./interfaces/IStoveRouter.sol";

/// @notice Settles USDT and Cook meme swaps through the existing Gateway and Core.
contract CookQuickTradeRouter is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct BuyParams {
        bytes32 operationId;
        address meme;
        uint256 maxUsdtIn;
        uint128 minMemeOut;
        uint40 deadline;
    }

    struct SellParams {
        bytes32 operationId;
        address meme;
        uint128 memeIn;
        uint256 minUsdtOut;
        uint40 deadline;
    }

    struct Balances {
        uint256 usdt;
        uint256 stock;
        uint256 meme;
    }

    ICookCore public immutable core;
    CookStoveGateway public immutable gateway;
    address public immutable swapExecutor;
    IERC20 public immutable usdt;
    IAssetRegistry public immutable registry;

    uint16[] private exchanges;
    mapping(uint16 => bool) private exchangeAllowed;
    mapping(address => mapping(bytes32 => bool)) public operationExecuted;

    error InvalidDependency(address dependency);
    error InvalidExchangeList();
    error ExchangeNotAllowed(uint16 exchange);
    error StockNotRegistered(address stock);
    error StockMarketMismatch();
    error InvalidQuote();
    error InvalidAmount();
    error QuoteExpired();
    error BudgetExceeded();
    error OperationAlreadyExecuted();
    error PartialFill();
    error BalanceMismatch(address token);
    error AllowanceMismatch(address token, address spender);
    error InsufficientStock(uint256 received, uint256 required);
    error RenunciationDisabled();

    event AllowedExchangesUpdated(uint16[] exchanges);
    event QuickTradeExecuted(
        bytes32 indexed operationId,
        bytes32 indexed quoteId,
        address indexed user,
        address meme,
        address stock,
        bool isBuy,
        uint256 amountIn,
        uint256 amountOut,
        uint256 inputRefund,
        uint256 stockReceived,
        uint256 stockRedeemed,
        uint256 stockRefunded,
        uint256 cookFee
    );

    constructor(
        address core_,
        address gateway_,
        address usdt_,
        address owner_,
        uint16[] memory initial
    ) Ownable(owner_) {
        _requireCode(core_);
        _requireCode(gateway_);
        _requireCode(usdt_);
        core = ICookCore(core_);
        gateway = CookStoveGateway(gateway_);
        usdt = IERC20(usdt_);

        address factory = core.factory();
        _requireCode(factory);
        if (ICookFactory(factory).core() != core_) revert InvalidDependency(factory);
        address registry_ = ICookFactory(factory).assetRegistry();
        _requireCode(registry_);
        registry = IAssetRegistry(registry_);

        address executor = core.swapExecutor();
        _requireCode(executor);
        address poolManager = core.poolManager();
        _requireCode(poolManager);
        if (
            ICookSwapExecutor(executor).core() != core_
                || address(ICookSwapExecutor(executor).poolManager()) != poolManager
        ) revert InvalidDependency(executor);
        swapExecutor = executor;
        _requireCode(address(gateway.stoveRouter()));
        if (!gateway.isSupportedAsset(usdt_)) revert InvalidDependency(usdt_);
        _setAllowedExchanges(initial);
    }

    function allowedExchanges() external view returns (uint16[] memory) {
        return exchanges;
    }

    function isExchangeAllowed(uint16 exchange) external view returns (bool) {
        return exchangeAllowed[exchange];
    }

    function setAllowedExchanges(uint16[] calldata values) external nonReentrant onlyOwner {
        _setAllowedExchanges(values);
    }

    function pause() external nonReentrant onlyOwner {
        _pause();
    }

    function unpause() external nonReentrant onlyOwner {
        _unpause();
    }

    function transferOwnership(address newOwner) public override nonReentrant onlyOwner {
        super.transferOwnership(newOwner);
    }

    function renounceOwnership() public view override onlyOwner {
        revert RenunciationDisabled();
    }

    function buy(BuyParams calldata p, IStoveRouter.Quote calldata q, bytes calldata signature)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 usdtSpent, uint256 memeReceived)
    {
        bool memeIsToken0 = _validate(p.operationId, p.meme, p.deadline, q, signature, true);
        if (p.minMemeOut == 0 || q.amountOut > uint256(uint128(type(int128).max))) {
            revert InvalidAmount();
        }
        // A stablecoin_in quote caps the complete debit, including the Stove fee.
        uint256 budget = q.amountIn;
        if (budget > p.maxUsdtIn || q.amountInUsed > budget) {
            revert BudgetExceeded();
        }
        if (q.feeAmount > q.amountInUsed) revert InvalidQuote();
        IERC20 stock = IERC20(q.stockToken);
        IERC20 meme = IERC20(p.meme);
        Balances memory reserve = _balances(stock, meme, address(this));
        Balances memory user = _balances(stock, meme, msg.sender);
        _take(usdt, reserve.usdt, user.usdt, p.maxUsdtIn);
        _approve(usdt, address(gateway), budget);
        uint256 stockReceived;
        (usdtSpent, stockReceived) = gateway.trade(q, signature, budget, q.amountOut);
        _approve(usdt, address(gateway), 0);
        if (usdtSpent == 0 || usdtSpent > budget) revert BudgetExceeded();
        if (stock.balanceOf(address(this)) != reserve.stock + stockReceived) {
            revert BalanceMismatch(q.stockToken);
        }

        ICookCore.SwapPreview memory fill = _swap(
            stock,
            stock,
            p.meme,
            stockReceived,
            p.minMemeOut,
            p.deadline,
            msg.sender,
            true,
            !memeIsToken0
        );
        memeReceived = fill.amountOut;
        uint256 refund = p.maxUsdtIn - usdtSpent;
        if (refund != 0) usdt.safeTransfer(msg.sender, refund);
        _checkBalances(stock, meme, address(this), reserve);
        _checkBalances(
            stock,
            meme,
            msg.sender,
            Balances(user.usdt - usdtSpent, user.stock, user.meme + memeReceived)
        );
        _checkAllowance(usdt, address(gateway), 0);
        _checkAllowance(stock, swapExecutor, 0);
        _complete(p.operationId, q.stockToken);
        emit QuickTradeExecuted(
            p.operationId,
            q.quoteId,
            msg.sender,
            p.meme,
            q.stockToken,
            true,
            usdtSpent,
            memeReceived,
            refund,
            stockReceived,
            0,
            0,
            fill.cookFee
        );
    }

    function sell(SellParams calldata p, IStoveRouter.Quote calldata q, bytes calldata signature)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 usdtReceived, uint256 stockRefunded)
    {
        bool memeIsToken0 = _validate(p.operationId, p.meme, p.deadline, q, signature, false);
        if (p.memeIn == 0 || p.memeIn > uint128(type(int128).max) || p.minUsdtOut == 0) {
            revert InvalidAmount();
        }
        IERC20 stock = IERC20(q.stockToken);
        IERC20 meme = IERC20(p.meme);
        Balances memory reserve = _balances(stock, meme, address(this));
        Balances memory user = _balances(stock, meme, msg.sender);
        _take(meme, reserve.meme, user.meme, p.memeIn);
        ICookCore.SwapPreview memory fill =
            _swap(meme, stock, p.meme, p.memeIn, 0, p.deadline, address(this), false, memeIsToken0);
        uint256 stockReceived = fill.amountOut;
        if (stock.balanceOf(address(this)) != reserve.stock + stockReceived) {
            revert BalanceMismatch(q.stockToken);
        }
        if (stockReceived < q.amountIn) revert InsufficientStock(stockReceived, q.amountIn);
        _approve(stock, address(gateway), q.amountIn);
        uint256 redeemed;
        (redeemed, usdtReceived) = gateway.trade(q, signature, q.amountIn, p.minUsdtOut);
        _approve(stock, address(gateway), 0);
        if (redeemed == 0 || redeemed > q.amountIn || usdtReceived < p.minUsdtOut) {
            revert InvalidAmount();
        }
        stockRefunded = stockReceived - redeemed;
        usdt.safeTransfer(msg.sender, usdtReceived);
        if (stockRefunded != 0) stock.safeTransfer(msg.sender, stockRefunded);
        _checkBalances(stock, meme, address(this), reserve);
        _checkBalances(
            stock,
            meme,
            msg.sender,
            Balances(user.usdt + usdtReceived, user.stock + stockRefunded, user.meme - p.memeIn)
        );
        _checkAllowance(stock, address(gateway), 0);
        _checkAllowance(meme, swapExecutor, 0);
        _complete(p.operationId, q.stockToken);
        emit QuickTradeExecuted(
            p.operationId,
            q.quoteId,
            msg.sender,
            p.meme,
            q.stockToken,
            false,
            p.memeIn,
            usdtReceived,
            0,
            stockReceived,
            redeemed,
            stockRefunded,
            fill.cookFee
        );
    }

    function _validate(
        bytes32 operationId,
        address meme,
        uint40 deadline,
        IStoveRouter.Quote calldata q,
        bytes calldata signature,
        bool isBuy
    ) private view returns (bool memeIsToken0) {
        if (!exchangeAllowed[q.exchange]) revert ExchangeNotAllowed(q.exchange);
        if (!registry.isRegistered(q.stockToken)) revert StockNotRegistered(q.stockToken);
        if (operationId == bytes32(0) || operationExecuted[msg.sender][operationId]) {
            revert OperationAlreadyExecuted();
        }
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= deadline || deadline > q.expiresAt) revert QuoteExpired();
        if (
            q.chainId != block.chainid || q.isBuy != isBuy || q.assetToken != address(usdt)
                || q.quoteId == bytes32(0) || bytes(q.ticker).length == 0 || signature.length != 65
                || keccak256(bytes(q.amountType))
                    != (isBuy ? keccak256("stablecoin_in") : keccak256("stocktoken_in"))
        ) revert InvalidQuote();
        if (q.amountIn == 0 || q.amountInUsed == 0 || q.amountOut == 0 || q.price == 0) {
            revert InvalidAmount();
        }
        ICookCore.MarketView memory market = core.market(meme);
        if (
            market.pairedAsset != q.stockToken || q.stockToken == address(usdt)
                || meme == address(usdt) || meme == q.stockToken || q.stockToken.code.length == 0
        ) revert StockMarketMismatch();
        return market.memeIsToken0;
    }

    function _swap(
        IERC20 input,
        IERC20 stock,
        address meme,
        uint256 amount,
        uint128 minOut,
        uint40 deadline,
        address recipient,
        bool isBuy,
        bool zeroForOne
    ) private returns (ICookCore.SwapPreview memory fill) {
        if (amount == 0 || amount > uint256(uint128(type(int128).max))) {
            revert InvalidAmount();
        }
        uint256 beforeBalance = stock.balanceOf(address(core));
        uint256 beforeLiability = core.pairedAssetLiability(address(stock));
        _approve(input, swapExecutor, amount);
        fill = core.exactInput(
            ICookCore.ExactInputParams({
                token: meme,
                grossAmountIn: uint128(amount),
                minimumAmountOut: minOut,
                sqrtPriceLimitX96: zeroForOne
                    ? TickMath.MIN_SQRT_PRICE + 1
                    : TickMath.MAX_SQRT_PRICE - 1,
                deadline: deadline,
                recipient: recipient,
                buyMeme: isBuy
            })
        );
        _approve(input, swapExecutor, 0);
        if (fill.actualAmountIn != amount || fill.unusedAmountIn != 0) revert PartialFill();
        uint256 liability = core.pairedAssetLiability(address(stock));
        if (
            liability < beforeLiability
                || stock.balanceOf(address(core)) != beforeBalance + (liability - beforeLiability)
        ) revert BalanceMismatch(address(stock));
    }

    function _take(IERC20 token, uint256 reserve, uint256 userBalance, uint256 amount) private {
        if (userBalance < amount) revert InvalidAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        if (
            token.balanceOf(address(this)) != reserve + amount
                || token.balanceOf(msg.sender) != userBalance - amount
        ) {
            revert BalanceMismatch(address(token));
        }
    }

    function _balances(IERC20 stock, IERC20 meme, address account)
        private
        view
        returns (Balances memory)
    {
        return Balances(usdt.balanceOf(account), stock.balanceOf(account), meme.balanceOf(account));
    }

    function _checkBalances(IERC20 stock, IERC20 meme, address account, Balances memory expected)
        private
        view
    {
        if (usdt.balanceOf(account) != expected.usdt) revert BalanceMismatch(address(usdt));
        if (stock.balanceOf(account) != expected.stock) revert BalanceMismatch(address(stock));
        if (meme.balanceOf(account) != expected.meme) revert BalanceMismatch(address(meme));
    }

    function _approve(IERC20 token, address spender, uint256 amount) private {
        token.forceApprove(spender, amount);
        _checkAllowance(token, spender, amount);
    }

    function _checkAllowance(IERC20 token, address spender, uint256 amount) private view {
        if (token.allowance(address(this), spender) != amount) {
            revert AllowanceMismatch(address(token), spender);
        }
    }

    function _complete(bytes32 operationId, address stock) private {
        if (!registry.isRegistered(stock)) revert StockNotRegistered(stock);
        operationExecuted[msg.sender][operationId] = true;
    }

    function _setAllowedExchanges(uint16[] memory values) private {
        if (values.length > 32) revert InvalidExchangeList();
        for (uint256 i; i < exchanges.length; ++i) {
            delete exchangeAllowed[exchanges[i]];
        }
        for (uint256 i; i < values.length; ++i) {
            if (i != 0 && values[i] <= values[i - 1]) revert InvalidExchangeList();
            exchangeAllowed[values[i]] = true;
        }
        exchanges = values;
        emit AllowedExchangesUpdated(values);
    }

    function _requireCode(address dependency) private view {
        if (dependency.code.length == 0) revert InvalidDependency(dependency);
    }
}
