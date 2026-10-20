// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { CookStoveGateway } from "../../src/CookStoveGateway.sol";
import { IStoveRouter } from "../../src/interfaces/IStoveRouter.sol";
import { GatewayFixture } from "./GatewayFixture.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { MockStoveRouter } from "./mocks/MockStoveRouter.sol";

contract ContractWallet {
    function approveAndTrade(
        MockERC20 input,
        CookStoveGateway gateway,
        IStoveRouter.Quote calldata q,
        bytes calldata sig,
        uint256 budget,
        uint256 minimum
    ) external returns (uint256, uint256) {
        input.approve(address(gateway), budget);
        return gateway.trade(q, sig, budget, minimum);
    }
}

contract CookStoveGatewayTest is GatewayFixture {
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

    function testMintFullBudget() public {
        _success(alice, _quote(true, 100e18, 2e18), 100e18, 2e18, 100e18, 2e18);
    }

    function testMintRefundsRemainderAndEmitsActualAmounts() public {
        IStoveRouter.Quote memory q = _quote(true, 100e18, 2e18);
        bytes memory sig = _sign(q);
        vm.expectEmit(true, true, true, true, address(gateway));
        emit TradeExecuted(
            q.quoteId,
            alice,
            address(stock),
            true,
            address(asset),
            address(stock),
            100e18,
            2e18,
            10e18
        );
        vm.prank(alice);
        (uint256 spent, uint256 received) = gateway.trade(q, sig, 110e18, 2e18);
        assertEq(spent, 100e18);
        assertEq(received, 2e18);
        assertEq(asset.balanceOf(alice), FUNDS - 100e18);
    }

    function testRedeemFullBudget() public {
        _success(alice, _quote(false, 2e18, 100e18), 2e18, 100e18, 2e18, 100e18);
    }

    function testRedeemRefundsInputStock() public {
        _success(alice, _quote(false, 2e18, 100e18), 3e18, 100e18, 2e18, 100e18);
    }

    function testSecondAssetBuyAndSellWithRefundsAndHistoricalIsolation() public {
        asset.mint(address(gateway), 77e18);
        assetSecond.mint(address(gateway), 88e6);
        stock.mint(address(gateway), 9e18);
        IStoveRouter.Quote memory buy = _quoteWithAsset(true, assetSecond, 100e6, 2e18);
        bytes memory sig = _sign(buy);
        vm.expectEmit(true, true, true, true, address(gateway));
        emit TradeExecuted(
            buy.quoteId,
            alice,
            address(stock),
            true,
            address(assetSecond),
            address(stock),
            100e6,
            2e18,
            10e6
        );
        vm.prank(alice);
        gateway.trade(buy, sig, 110e6, 2e18);
        _success(bob, _quoteWithAsset(false, assetSecond, 2e18, 100e6), 3e18, 100e6, 2e18, 100e6);
        _success(alice, _quote(true, 100e18, 2e18), 110e18, 2e18, 100e18, 2e18);
        _success(bob, _quote(false, 2e18, 100e18), 3e18, 100e18, 2e18, 100e18);
        assertEq(asset.balanceOf(address(gateway)), 77e18);
        assertEq(assetSecond.balanceOf(address(gateway)), 88e6);
        assertEq(stock.balanceOf(address(gateway)), 9e18);
        assertEq(assetSecond.balanceOf(alice), FUNDS - 100e6);
        assertEq(assetSecond.allowance(address(gateway), address(router)), 0);
    }

    function testSecondAssetFailureIsAtomicAndDoesNotTouchFirstAsset() public {
        asset.mint(address(gateway), 77e18);
        assetSecond.mint(address(gateway), 88e6);
        IStoveRouter.Quote memory buy = _quoteWithAsset(true, assetSecond, 100e6, 2e18);
        _failWith(buy, _sign(buy), 110e6, 3e18, CookStoveGateway.InsufficientOutput.selector);
        IStoveRouter.Quote memory sell = _quoteWithAsset(false, assetSecond, 2e18, 100e6);
        _failWith(sell, _sign(sell), 3e18, 101e6, CookStoveGateway.InsufficientOutput.selector);
    }

    function testSignedAssetCannotBeSwitchedToOtherSupportedAsset() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        bytes memory sig = _sign(q);
        q.assetToken = address(assetSecond);
        _failWith(q, sig, 110, 1, MockStoveRouter.InvalidSignature.selector);
    }

    function testMintAdditionalInputFeeUsesActualDebit() public {
        IStoveRouter.Quote memory q = _quote(true, 100e18, 2e18);
        q.feeAmount = 3e18;
        _success(alice, q, 110e18, 2e18, 103e18, 2e18);
    }

    function testRedeemFeeSemanticsDelegatedToRouter() public {
        IStoveRouter.Quote memory q = _quote(false, 2e18, 97e18);
        q.feeAmount = 3e18;
        _success(alice, q, 3e18, 97e18, 2e18, 97e18);
    }

    function testOutputGreaterThanQuoteUsesActualBalance() public {
        router.configureSettlement(false, 0, true, 3e18);
        _success(alice, _quote(true, 100e18, 2e18), 100e18, 2e18, 100e18, 3e18);
    }

    function testOutputLessThanQuoteAllowedWithinUserMinimum() public {
        router.configureSettlement(false, 0, true, 1e18);
        _success(alice, _quote(true, 100e18, 2e18), 100e18, 1e18, 100e18, 1e18);
    }

    function testRouterBogusReturnCannotOverrideActualReceipt() public {
        router.configureAttacks(0, 0, 0, false, true);
        _success(alice, _quote(true, 100e18, 2e18), 100e18, 2e18, 100e18, 2e18);
    }

    function testRouterUsesLessThanAmountInUsed() public {
        router.configureSettlement(true, 80e18, false, 0);
        _success(alice, _quote(true, 100e18, 2e18), 110e18, 2e18, 80e18, 2e18);
    }

    function testSmallestRawUnits() public {
        _success(alice, _quote(true, 1, 1), 2, 1, 1, 1);
        _success(alice, _quote(false, 1, 1), 2, 1, 1, 1);
    }

    function testLargeRawAmountsWithoutScaling() public {
        _success(alice, _quote(true, FUNDS - 1, 1), FUNDS, 1, FUNDS - 1, 1);
    }

    function testAllStockAndStablePrecisionCombinations() public {
        for (uint8 a; a < 2; ++a) {
            for (uint8 s; s < 2; ++s) {
                asset = new MockERC20("stable", a == 0 ? 6 : 18);
                stock = new MockERC20("stock", s == 0 ? 0 : 18);
                gateway = new CookStoveGateway(address(router), address(asset), address(this));
                gateway.setAssetSupported(address(assetSecond), true);
                router.setWhitelist(address(gateway), true, true);
                _fund(alice);
                uint256 stableAmount = 100 * 10 ** asset.decimals();
                uint256 stockAmount = 2 * 10 ** stock.decimals();
                _success(
                    alice,
                    _quote(true, stableAmount, stockAmount),
                    stableAmount + 1,
                    stockAmount,
                    stableAmount,
                    stockAmount
                );
                _success(
                    alice,
                    _quote(false, stockAmount, stableAmount),
                    stockAmount + 1,
                    stableAmount,
                    stockAmount,
                    stableAmount
                );
            }
        }
    }

    function testNewStockRequiresNoCookRegistration() public {
        stock = new MockERC20("UNKNOWN", 0);
        _fund(alice);
        _success(alice, _quote(true, 100e18, 2), 100e18, 2, 100e18, 2);
        _success(alice, _quote(false, 2, 100e18), 2, 100e18, 2, 100e18);
    }

    function testContractWalletReceivesOutputAndRefund() public {
        ContractWallet wallet = new ContractWallet();
        asset.mint(address(wallet), 110e18);
        IStoveRouter.Quote memory q = _quote(true, 100e18, 2e18);
        (uint256 spent, uint256 received) =
            wallet.approveAndTrade(asset, gateway, q, _sign(q), 110e18, 2e18);
        assertEq(spent, 100e18);
        assertEq(received, 2e18);
        assertEq(stock.balanceOf(address(wallet)), 2e18);
        assertEq(asset.balanceOf(address(wallet)), 10e18);
        assertEq(router.lastRecipient(), address(wallet));
    }

    function testNoReturnTokenBuyAndSell() public {
        asset.setCompatibility(true, false, false);
        stock.setCompatibility(true, false, false);
        _success(alice, _quote(true, 100e18, 2e18), 110e18, 2e18, 100e18, 2e18);
        _success(alice, _quote(false, 2e18, 100e18), 3e18, 100e18, 2e18, 100e18);
    }

    function testZeroFirstApprovalAndNonConsumingRouter() public {
        asset.setCompatibility(false, true, true);
        asset.forceAllowance(address(gateway), address(router), 7);
        _success(alice, _quote(true, 100e18, 2e18), 110e18, 2e18, 100e18, 2e18);
        assertEq(asset.allowance(address(gateway), address(router)), 0);
    }

    function testManyUsersAndHistoricalBalancesAreIsolated() public {
        asset.mint(address(gateway), 77e18);
        assetSecond.mint(address(gateway), 88e6);
        stock.mint(address(gateway), 9e18);
        MockERC20 unrelated = new MockERC20("OTHER", 18);
        unrelated.mint(address(gateway), 333);
        for (uint256 i; i < 4; ++i) {
            _success(
                i % 2 == 0 ? alice : bob, _quote(true, 100e18, 2e18), 110e18, 2e18, 100e18, 2e18
            );
            _success(
                i % 2 == 0 ? bob : alice, _quote(false, 2e18, 100e18), 3e18, 100e18, 2e18, 100e18
            );
        }
        assertEq(asset.balanceOf(address(gateway)), 77e18);
        assertEq(assetSecond.balanceOf(address(gateway)), 88e6);
        assertEq(stock.balanceOf(address(gateway)), 9e18);
        assertEq(unrelated.balanceOf(address(gateway)), 333);
    }

    function testMaximumUintBudgetCanRefundWithoutOverflow() public {
        asset = new MockERC20("MAX", 18);
        gateway = new CookStoveGateway(address(router), address(asset), address(this));
        gateway.setAssetSupported(address(assetSecond), true);
        router.setWhitelist(address(gateway), true, true);
        asset.mint(alice, type(uint256).max);
        vm.prank(alice);
        asset.approve(address(gateway), type(uint256).max);
        _success(alice, _quote(true, 1, 1), type(uint256).max, 1, 1, 1);
    }

    function testEmptyTickerAndAmountTypeRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        q.ticker = "";
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InvalidQuote.selector);
        q.ticker = "AAPLs";
        q.amountType = "";
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InvalidQuote.selector);
    }

    function testCleanupCannotClaimSuccessWithoutActuallyZeroingAllowance() public {
        asset.setCompatibility(false, false, true);
        router.setCallback(
            address(asset), abi.encodeCall(asset.setApprovalFailure, (0, true)), false
        );
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.AllowanceMismatch.selector);
    }

    function testRouterCannotConsumeHistoricalOutputEvenWhenUserReceivesEnough() public {
        asset.mint(address(gateway), 1000);
        stock.mint(address(gateway), 1000);
        router.setGatewayOutputBurn(1);
        IStoveRouter.Quote memory buy = _quote(true, 100, 1);
        _failWith(buy, _sign(buy), 110, 1, CookStoveGateway.OutputBalanceMismatch.selector);
        IStoveRouter.Quote memory sell = _quote(false, 1, 100);
        _failWith(sell, _sign(sell), 2, 100, CookStoveGateway.OutputBalanceMismatch.selector);
    }

    function testRefundCallbackThatBurnsOutputIsDetectedAfterRefund() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        asset.setCallback(address(stock), abi.encodeCall(stock.burn, (alice, 1)), 4, false);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InsufficientOutput.selector);
    }

    function testRefundCallbackThatConsumesHistoricalOutputIsRejected() public {
        stock.mint(address(gateway), 1000);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        asset.setCallback(
            address(stock), abi.encodeCall(stock.burn, (address(gateway), 1)), 4, false
        );
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.OutputBalanceMismatch.selector);
    }

    function testBalanceReadFailureAfterExecutionRollsBackEverything() public {
        router.setCallback(
            address(asset), abi.encodeCall(asset.setBalanceReadFailure, (true)), false
        );
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, MockERC20.MockFailure.selector);
        assertFalse(asset.failBalanceRead());
    }

    function testOutputReadFailureAfterSettlementRollsBackEverything() public {
        router.setCallback(
            address(stock), abi.encodeCall(stock.setBalanceReadFailure, (true)), false
        );
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, MockERC20.MockFailure.selector);
        assertFalse(stock.failBalanceRead());
    }

    function testRouterPullReturningFalseRollsBackExecutedQuote() public {
        asset.setSenderTransferFailure(address(gateway), false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 110, 1);
    }

    function testRouterPullRevertingRollsBackExecutedQuote() public {
        asset.setSenderTransferFailure(address(gateway), true);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, MockERC20.MockFailure.selector);
    }

    function testRefundHookCannotReopenRouterAllowance() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        asset.setCallback(
            address(asset),
            abi.encodeCall(asset.forceAllowance, (address(gateway), address(router), 1)),
            4,
            false
        );
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.AllowanceMismatch.selector);
    }

    function testMalformedVAndMalleableHighSRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        (uint8 v, bytes32 r, bytes32 lowS) = vm.sign(signerKey, router.getQuoteDigest(q));
        uint256 secp256k1Order = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 highS = bytes32(secp256k1Order - uint256(lowS));
        _failWith(
            q,
            abi.encodePacked(r, highS, v == 27 ? uint8(28) : uint8(27)),
            110,
            1,
            MockStoveRouter.InvalidSignature.selector
        );
        _failWith(
            q,
            abi.encodePacked(r, lowS, uint8(1)),
            110,
            1,
            MockStoveRouter.InvalidSignature.selector
        );
    }

    function testOutputMintOverflowRollsBackUserFunds() public {
        IStoveRouter.Quote memory q = _quote(true, 100, type(uint256).max);
        _fail(q, _sign(q), 110, 1);
    }

    function testQuoteIsNotUserBoundAndOnlySubmittingWalletPays() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        Snapshot memory aliceBefore = _snapshot(q, alice);
        _success(bob, q, 110, 1, 100, 1);
        assertEq(asset.balanceOf(alice), aliceBefore.userIn);
        assertEq(stock.balanceOf(alice), aliceBefore.userOut);
        bytes memory sig = _sign(q);
        Snapshot memory before_ = _snapshot(q, alice);
        vm.expectRevert(MockStoveRouter.QuoteAlreadyUsed.selector);
        vm.prank(alice);
        gateway.trade(q, sig, 110, 1);
        assertEq(keccak256(abi.encode(_snapshot(q, alice))), keccak256(abi.encode(before_)));
    }

    function testZeroBudget() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        _failWith(q, _sign(q), 0, 1, CookStoveGateway.InvalidAmount.selector);
    }

    function testZeroMinimumOutput() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        _failWith(q, _sign(q), 1, 0, CookStoveGateway.InvalidAmount.selector);
    }

    function testZeroAmountIn() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.amountIn = 0;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidAmount.selector);
    }

    function testZeroAmountInUsed() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.amountInUsed = 0;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidAmount.selector);
    }

    function testZeroQuoteOutput() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.amountOut = 0;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidAmount.selector);
    }

    function testWrongChain() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.chainId++;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.ChainIdMismatch.selector);
    }

    function testExpiredQuote() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.expiresAt = block.timestamp - 1;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.QuoteExpired.selector);
    }

    function testExpiryEqualityRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.expiresAt = block.timestamp;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.QuoteExpired.selector);
    }

    function testJustBeforeExpiryAccepted() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        vm.warp(q.expiresAt - 1);
        _success(alice, q, 1, 1, 1, 1);
    }

    function testBudgetBelowAmountInUsed() public {
        IStoveRouter.Quote memory q = _quote(true, 2, 1);
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidAmount.selector);
    }

    function testBudgetFeeOverflowFailsAtomically() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.feeAmount = type(uint256).max;
        _fail(q, _sign(q), 2, 1);
    }

    function testBudgetInsufficientForRouterFee() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        q.feeAmount = 1;
        _fail(q, _sign(q), 100, 1);
    }

    function testMinimumOutputNotMet() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        _failWith(q, _sign(q), 1, 2, CookStoveGateway.InsufficientOutput.selector);
    }

    function testEmptySignature() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        _failWith(q, "", 1, 1, CookStoveGateway.InvalidQuote.selector);
    }

    function testMalformedSignature() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        _failWith(q, hex"123456", 1, 1, MockStoveRouter.InvalidSignature.selector);
    }

    function testZeroQuoteId() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.quoteId = bytes32(0);
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidQuote.selector);
    }

    function testZeroStockAndWrongAssetRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.stockToken = address(0);
        _fail(q, _sign(q), 1, 1);
        q.stockToken = address(stock);
        q.assetToken = address(0);
        _fail(q, _sign(q), 1, 1);
        q.assetToken = address(stock);
        _fail(q, _sign(q), 1, 1);
    }

    function testIdenticalInputOutputRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.stockToken = address(asset);
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InputOutputSame.selector);
    }

    function testEitherSupportedAssetCannotBeUsedAsStockInEitherDirection() public {
        for (uint256 i; i < 2; ++i) {
            for (uint256 j; j < 2; ++j) {
                for (uint256 k; k < 2; ++k) {
                    IStoveRouter.Quote memory q =
                        _quoteWithAsset(k == 0, i == 0 ? asset : assetSecond, 1, 1);
                    q.stockToken = j == 0 ? address(asset) : address(assetSecond);
                    _failWith(q, _sign(q), 1, 1, CookStoveGateway.InputOutputSame.selector);
                }
            }
        }
    }

    function testThirdAssetRejectedInEitherDirection() public {
        MockERC20 third = new MockERC20("OTHER", 18);
        for (uint256 i; i < 2; ++i) {
            IStoveRouter.Quote memory q = _quoteWithAsset(i == 0, third, 1, 1);
            _failWith(q, _sign(q), 1, 1, CookStoveGateway.UnsupportedAsset.selector);
        }
    }

    function testEOAStockRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 1, 1);
        q.stockToken = bob;
        _failWith(q, _sign(q), 1, 1, CookStoveGateway.InvalidContract.selector);
    }

    function testUserInsufficientBalance() public {
        IStoveRouter.Quote memory q = _quote(true, FUNDS + 1, 1);
        _failWith(q, _sign(q), FUNDS + 1, 1, CookStoveGateway.InsufficientBalance.selector);
    }

    function testUserInsufficientAllowance() public {
        vm.prank(alice);
        asset.approve(address(gateway), 99);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 100, 1);
        assertEq(asset.allowance(alice, address(gateway)), 99, "earlier approval tx is preserved");
    }

    function testPullReturningFalse() public {
        asset.setTransferFailures(true, false, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 100, 1);
    }

    function testPullReverting() public {
        asset.setTransferFailures(false, false, true, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 100, 1, MockERC20.MockFailure.selector);
    }

    function testBudgetApprovalReturningFalse() public {
        asset.setApprovalFailure(asset.approveCalls() + 1, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 100, 1);
    }

    function testBudgetApprovalClaimsSuccessWithoutAllowance() public {
        asset.setApprovalFailure(0, true);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 100, 1, CookStoveGateway.AllowanceMismatch.selector);
    }

    function testClearingApprovalFailureRollsBackSettlement() public {
        asset.setCompatibility(false, false, true);
        asset.setApprovalFailure(asset.approveCalls() + 2, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 110, 1);
    }

    function testRouterFailureAfterTransfersRollsBackEverything() public {
        router.setExecuteFailure(true);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, MockStoveRouter.RouterFailure.selector);
    }

    function testRefundReturningFalseRollsBackEverything() public {
        asset.setTransferFailures(false, true, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 110, 1);
    }

    function testRefundRevertingRollsBackEverything() public {
        asset.setTransferFailures(false, false, false, true);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, MockERC20.MockFailure.selector);
    }

    function testTransferTaxOnPullRejected() public {
        asset.setTaxes(address(gateway), 1, 0, 0);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InputTransferMismatch.selector);
    }

    function testExtraDebitFromUserRejectedEvenIfGatewayGetsBudget() public {
        asset.setTaxes(address(gateway), 0, 0, 1);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InputTransferMismatch.selector);
    }

    function testTransferTaxOnRefundRejected() public {
        asset.setTaxes(address(gateway), 0, 1, 0);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.RefundMismatch.selector);
    }

    function testRouterCannotConsumeHistoricalFunds() public {
        asset.mint(address(gateway), 1000);
        router.configureAttacks(11, 0, 0, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InputBalanceMismatch.selector);
    }

    function testRouterCannotPullAboveBudgetEvenWithDonations() public {
        asset.mint(address(gateway), 1000);
        router.configureSettlement(true, 111, false, 0);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _fail(q, _sign(q), 110, 1);
    }

    function testRebaseBelowHistoricalBaselineRejected() public {
        asset.mint(address(gateway), 1000);
        router.configureAttacks(1001, 0, 0, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InputBalanceMismatch.selector);
    }

    function testBalanceIncreaseBeyondBudgetRejected() public {
        router.configureAttacks(0, 0, 101, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InputBalanceMismatch.selector);
    }

    function testOutputBalanceCanNeverDecrease() public {
        router.configureAttacks(0, 2, 0, false, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.OutputBalanceMismatch.selector);
    }

    function testOutputDeliveredToGatewayInsteadOfUserRejected() public {
        router.configureAttacks(0, 0, 0, true, false);
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(q, _sign(q), 110, 1, CookStoveGateway.InsufficientOutput.selector);
    }

    function testBalanceReadFailureBeforePull() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        bytes memory sig = _sign(q);
        Snapshot memory before_ = _snapshot(q, alice);
        asset.setBalanceReadFailure(true);
        vm.expectRevert();
        vm.prank(alice);
        gateway.trade(q, sig, 110, 1);
        asset.setBalanceReadFailure(false);
        _assertRollback(q, alice, before_);
    }

    function testCallerWhitelistIsGatewayRatherThanUser() public {
        assertFalse(router.callers(alice));
        _success(alice, _quote(true, 100, 1), 100, 1, 100, 1);
        router.setWhitelist(address(gateway), false, true);
        IStoveRouter.Quote memory q = _quote(false, 1, 100);
        _fail(q, _sign(q), 1, 100);
    }

    function testMinimumFailureDoesNotBurnQuoteOrUserApproval() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        bytes memory sig = _sign(q);
        _failWith(q, sig, 110, 2, CookStoveGateway.InsufficientOutput.selector);
        _success(alice, q, 110, 1, 100, 1);
    }

    function testReplayRejectedAndNoSecondDebit() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        bytes memory sig = _sign(q);
        _success(alice, q, 110, 1, 100, 1);
        Snapshot memory before_ = _snapshot(q, alice);
        vm.expectRevert(MockStoveRouter.QuoteAlreadyUsed.selector);
        vm.prank(alice);
        gateway.trade(q, sig, 110, 1);
        assertEq(keccak256(abi.encode(_snapshot(q, alice))), keccak256(abi.encode(before_)));
        assertTrue(router.isQuoteUsed(q.quoteId));
    }

    function testWrongSignerRejected() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        _failWith(
            q,
            _signDigest(router.getQuoteDigest(q), signerKey + 1),
            110,
            1,
            MockStoveRouter.InvalidSignature.selector
        );
    }

    function testDomainSeparatesRouterAndChain() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        MockStoveRouter other = new MockStoveRouter(vm.addr(signerKey));
        _failWith(
            q,
            _signDigest(other.getQuoteDigest(q), signerKey),
            110,
            1,
            MockStoveRouter.InvalidSignature.selector
        );
        vm.chainId(97);
        bytes memory wrongChainSig = _sign(q);
        vm.chainId(56);
        _failWith(q, wrongChainSig, 110, 1, MockStoveRouter.InvalidSignature.selector);
    }

    function testEverySignedFieldTamperRejected() public {
        for (uint256 field; field < 14; ++field) {
            IStoveRouter.Quote memory q = _quote(true, 100, 10);
            bytes memory sig = _sign(q);
            if (field == 0) q.quoteId = keccak256("tampered");
            else if (field == 1) q.ticker = "TSLAs";
            else if (field == 2) q.exchange++;
            else if (field == 3) q.isBuy = false;
            else if (field == 4) q.chainId++;
            else if (field == 5) q.amountType = "stocktoken_in";
            else if (field == 6) q.amountIn++;
            else if (field == 7) q.amountInUsed++;
            else if (field == 8) q.amountOut++;
            else if (field == 9) q.feeAmount++;
            else if (field == 10) q.stockToken = address(new MockERC20("TSLA", 18));
            else if (field == 11) q.assetToken = address(stock);
            else if (field == 12) q.price++;
            else q.expiresAt++;
            _fail(q, sig, 110, 1);
        }
    }

    function testRouterReentryBlockedButOuterTradeMaySucceed() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        router.setCallback(
            address(gateway), abi.encodeCall(gateway.trade, (q, _sign(q), 110, 1)), false
        );
        _success(alice, q, 110, 1, 100, 1);
        assertTrue(router.callbackAttempted());
        assertFalse(router.callbackSucceeded());
        assertEq(
            bytes4(router.callbackResult()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector
        );
    }

    function testPropagatedRouterReentryRevertsAtomically() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        router.setCallback(
            address(gateway), abi.encodeCall(gateway.trade, (q, _sign(q), 110, 1)), true
        );
        _failWith(q, _sign(q), 110, 1, MockStoveRouter.RouterFailure.selector);
    }

    function testTokenReentryDuringPullApprovalAndRefundBlocked() public {
        for (uint8 phase = 1; phase <= 4; phase *= 2) {
            IStoveRouter.Quote memory q = _quote(true, 100, 1);
            asset.setCallback(
                address(gateway), abi.encodeCall(gateway.trade, (q, _sign(q), 110, 1)), phase, false
            );
            _success(alice, q, 110, 1, 100, 1);
            assertTrue(asset.callbackAttempted());
            assertFalse(asset.callbackSucceeded());
            assertEq(
                bytes4(asset.callbackResult()),
                ReentrancyGuard.ReentrancyGuardReentrantCall.selector
            );
        }
    }

    function testPropagatedTokenReentryRevertsAtomically() public {
        IStoveRouter.Quote memory q = _quote(true, 100, 1);
        asset.setCallback(
            address(gateway), abi.encodeCall(gateway.trade, (q, _sign(q), 110, 1)), 1, true
        );
        _failWith(q, _sign(q), 110, 1, MockERC20.MockFailure.selector);
    }

    function testPauseBlocksBothDirectionsAndUnpauseRestores() public {
        gateway.pause();
        IStoveRouter.Quote memory buy = _quote(true, 100, 1);
        IStoveRouter.Quote memory sell = _quote(false, 1, 100);
        _fail(buy, _sign(buy), 100, 1);
        _fail(sell, _sign(sell), 1, 100);
        gateway.unpause();
        _success(alice, buy, 100, 1, 100, 1);
        _success(alice, sell, 1, 100, 1, 100);
    }

    function testUnauthorizedAdminActions() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        gateway.pause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        gateway.unpause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        gateway.setAssetSupported(address(asset), false);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        gateway.setAssetSupported(address(stock), true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        gateway.transferOwnership(bob);
        vm.expectRevert();
        gateway.renounceOwnership();
        vm.stopPrank();
        assertEq(gateway.owner(), address(this));
    }

    function testPauseTransitionsRejectDuplicateActions() public {
        gateway.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        gateway.pause();
        gateway.unpause();
        vm.expectRevert(Pausable.ExpectedPause.selector);
        gateway.unpause();
    }

    function testOwnershipTransferImmediateAndOldOwnerLosesPower() public {
        gateway.transferOwnership(alice);
        assertEq(gateway.owner(), alice);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this))
        );
        gateway.pause();
        vm.prank(alice);
        gateway.pause();
        vm.prank(alice);
        gateway.transferOwnership(bob);
        vm.prank(bob);
        gateway.unpause();
        assertEq(gateway.owner(), bob);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        gateway.pause();
    }

    function testOwnershipTransferWhilePaused() public {
        gateway.pause();
        gateway.transferOwnership(alice);
        assertTrue(gateway.paused());
        vm.prank(alice);
        gateway.unpause();
        assertFalse(gateway.paused());
    }

    function testZeroOwnerTransferAndRenounceRejected() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        gateway.transferOwnership(address(0));
        vm.expectRevert();
        gateway.renounceOwnership();
        assertEq(gateway.owner(), address(this));
    }

    function testConstructorRejectsZeroAndEOAAddresses() public {
        vm.expectRevert();
        new CookStoveGateway(address(0), address(asset), address(this));
        vm.expectRevert();
        new CookStoveGateway(address(router), address(0), address(this));
        vm.expectRevert();
        new CookStoveGateway(alice, address(asset), address(this));
        vm.expectRevert();
        new CookStoveGateway(address(router), alice, address(this));
        vm.expectRevert();
        new CookStoveGateway(address(router), address(asset), address(0));
        vm.expectRevert(CookStoveGateway.UnsupportedAsset.selector);
        new CookStoveGateway(address(router), address(router), address(this));
    }

    function testConstructorEnablesOnlyInitialAssetAndEmitsSupport() public {
        vm.expectEmit(true, false, false, true);
        emit AssetSupportUpdated(address(asset), true);
        gateway = new CookStoveGateway(address(router), address(asset), address(this));
        assertEq(address(gateway.stoveRouter()), address(router));
        assertTrue(gateway.isSupportedAsset(address(asset)));
        assertFalse(gateway.isSupportedAsset(address(assetSecond)));
        assertFalse(gateway.isSupportedAsset(address(stock)));
        assertFalse(gateway.isSupportedAsset(address(0)));
    }

    function testAssetSupportUpdatesEmitOnlyOnChanges() public {
        vm.expectEmit(true, false, false, true, address(gateway));
        emit AssetSupportUpdated(address(assetSecond), false);
        gateway.setAssetSupported(address(assetSecond), false);
        assertFalse(gateway.isSupportedAsset(address(assetSecond)));
        vm.recordLogs();
        gateway.setAssetSupported(address(assetSecond), false);
        assertEq(vm.getRecordedLogs().length, 0);
        vm.expectEmit(true, false, false, true, address(gateway));
        emit AssetSupportUpdated(address(assetSecond), true);
        gateway.setAssetSupported(address(assetSecond), true);
        assertTrue(gateway.isSupportedAsset(address(assetSecond)));
        vm.recordLogs();
        gateway.setAssetSupported(address(assetSecond), true);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function testAssetSupportRejectsZeroEOAAndRouterOnAdd() public {
        vm.expectRevert(
            abi.encodeWithSelector(CookStoveGateway.InvalidContract.selector, address(0))
        );
        gateway.setAssetSupported(address(0), true);
        vm.expectRevert(abi.encodeWithSelector(CookStoveGateway.InvalidContract.selector, alice));
        gateway.setAssetSupported(alice, true);
        vm.expectRevert(CookStoveGateway.UnsupportedAsset.selector);
        gateway.setAssetSupported(address(router), true);
    }

    function testOwnerCanRemoveAllAssetsAndManageSupportWhilePaused() public {
        gateway.pause();
        gateway.setAssetSupported(address(asset), false);
        gateway.setAssetSupported(address(assetSecond), false);
        assertFalse(gateway.isSupportedAsset(address(asset)));
        assertFalse(gateway.isSupportedAsset(address(assetSecond)));
        gateway.setAssetSupported(address(assetSecond), true);
        gateway.unpause();
        _success(alice, _quoteWithAsset(true, assetSecond, 100e6, 2e18), 110e6, 2e18, 100e6, 2e18);
    }

    function testRemovedAssetBlocksPreviouslySignedBuyAndSellAndCanBeReadded() public {
        for (uint256 i; i < 2; ++i) {
            MockERC20 selected = i == 0 ? asset : assetSecond;
            IStoveRouter.Quote memory buy = _quoteWithAsset(true, selected, 100, 1);
            IStoveRouter.Quote memory sell = _quoteWithAsset(false, selected, 1, 100);
            bytes memory buySig = _sign(buy);
            bytes memory sellSig = _sign(sell);
            gateway.setAssetSupported(address(selected), false);
            _failWith(buy, buySig, 110, 1, CookStoveGateway.UnsupportedAsset.selector);
            _failWith(sell, sellSig, 2, 100, CookStoveGateway.UnsupportedAsset.selector);
            gateway.setAssetSupported(address(selected), true);
            _success(alice, buy, 110, 1, 100, 1);
            _success(alice, sell, 2, 100, 1, 100);
        }
    }

    function testOwnerCanAddThirdAssetWithoutChangingExistingAssets() public {
        MockERC20 third = new MockERC20("THIRD", 8);
        third.mint(alice, 1000e8);
        vm.prank(alice);
        third.approve(address(gateway), type(uint256).max);
        assertFalse(gateway.isSupportedAsset(address(third)));
        gateway.setAssetSupported(address(third), true);
        uint256 firstBefore = asset.balanceOf(alice);
        _success(alice, _quoteWithAsset(true, third, 100e8, 2e18), 110e8, 2e18, 100e8, 2e18);
        _success(alice, _quoteWithAsset(false, third, 2e18, 100e8), 3e18, 100e8, 2e18, 100e8);
        assertEq(asset.balanceOf(alice), firstBefore);
        assertEq(third.allowance(address(gateway), address(router)), 0);
        assertTrue(gateway.isSupportedAsset(address(asset)));
        assertTrue(gateway.isSupportedAsset(address(assetSecond)));
    }

    function testOwnerCallbackCannotChangeSupportDuringTrade() public {
        gateway.transferOwnership(address(router));
        router.setCallback(
            address(gateway),
            abi.encodeCall(gateway.setAssetSupported, (address(asset), false)),
            false
        );
        _success(alice, _quote(true, 100, 1), 110, 1, 100, 1);
        assertFalse(router.callbackSucceeded());
        assertEq(
            bytes4(router.callbackResult()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector
        );
        assertTrue(gateway.isSupportedAsset(address(asset)));
    }

    function testNoRescueOrArbitraryCallEntrypointsAndNoNativeDeposit() public {
        asset.mint(address(gateway), 100);
        bytes[3] memory data = [
            abi.encodeWithSignature(
                "recoverERC20(address,address,uint256)", address(asset), alice, 100
            ),
            abi.encodeWithSignature("withdraw(address,uint256)", alice, 100),
            abi.encodeWithSignature(
                "execute(address,bytes)",
                address(asset),
                abi.encodeCall(asset.transfer, (alice, 100))
            )
        ];
        for (uint256 i; i < data.length; ++i) {
            (bool ok,) = address(gateway).call(data[i]);
            assertFalse(ok);
        }
        vm.deal(address(this), 1 ether);
        (bool nativeOk,) = address(gateway).call{ value: 1 }("");
        assertFalse(nativeOk);
        assertEq(asset.balanceOf(address(gateway)), 100);
    }
}
