// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookStoveGateway } from "../../src/CookStoveGateway.sol";
import { IStoveRouter } from "../../src/interfaces/IStoveRouter.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { MockStoveRouter } from "./mocks/MockStoveRouter.sol";
import { GatewayFixture } from "./GatewayFixture.sol";

contract GatewayHandler is Test {
    CookStoveGateway public immutable gateway;
    MockERC20 public immutable asset;
    MockERC20 public immutable assetSecond;
    MockERC20 public immutable stock;
    MockStoveRouter public immutable router;
    uint256 private immutable signerKey;
    address[3] public users;
    address[3] public admins;
    uint256 public assetDonations;
    uint256 public assetSecondDonations;
    uint256 public stockDonations;
    uint256 public successfulTrades;
    uint256 public failedTrades;
    uint256 public ownershipTransfers;
    uint256 public assetSupportUpdates;
    uint256 public nonce;

    constructor(
        CookStoveGateway gateway_,
        MockERC20 asset_,
        MockERC20 assetSecond_,
        MockERC20 stock_,
        MockStoveRouter router_,
        uint256 signerKey_
    ) {
        gateway = gateway_;
        asset = asset_;
        assetSecond = assetSecond_;
        stock = stock_;
        router = router_;
        signerKey = signerKey_;
        for (uint256 i; i < 3; ++i) {
            users[i] = address(uint160(uint256(keccak256(abi.encode("invariant user", i)))));
            admins[i] = address(uint160(uint256(keccak256(abi.encode("invariant admin", i)))));
            asset.mint(users[i], 1e30);
            assetSecond.mint(users[i], 1e30);
            stock.mint(users[i], 1e30);
            vm.startPrank(users[i]);
            asset.approve(address(gateway), type(uint256).max);
            assetSecond.approve(address(gateway), type(uint256).max);
            stock.approve(address(gateway), type(uint256).max);
            vm.stopPrank();
        }
    }

    function trade(
        uint256 userSeed,
        bool buy,
        bool secondStable,
        uint96 rawSpend,
        uint96 rawOutput,
        uint96 rawRefund,
        uint96 rawFee,
        bool wrongMinimum
    ) external {
        address user = users[userSeed % users.length];
        MockERC20 selected = secondStable ? assetSecond : asset;
        MockERC20 other = secondStable ? asset : assetSecond;
        uint256 spend = bound(rawSpend, 1, 1e20);
        uint256 output = bound(rawOutput, 1, 1e20);
        uint256 refund = bound(rawRefund, 0, 1e20);
        uint256 fee = bound(rawFee, 0, 1e19);
        uint256 actualSpent = spend + (buy ? fee : 0);
        uint256 budget = actualSpent + refund;
        IStoveRouter.Quote memory q = IStoveRouter.Quote({
            quoteId: keccak256(abi.encode("invariant quote", ++nonce)),
            ticker: "AAPLs",
            exchange: 0,
            isBuy: buy,
            chainId: block.chainid,
            amountType: buy ? "stablecoin_in" : "stocktoken_in",
            amountIn: spend,
            amountInUsed: spend,
            amountOut: output,
            feeAmount: fee,
            stockToken: address(stock),
            assetToken: address(selected),
            price: 100e18,
            expiresAt: block.timestamp + 10
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, router.getQuoteDigest(q));
        bytes memory sig = abi.encodePacked(r, s, v);
        MockERC20 input = buy ? selected : stock;
        MockERC20 out = buy ? stock : selected;
        uint256 otherUserBefore = other.balanceOf(user);
        uint256 otherRouterBefore = other.balanceOf(address(router));
        uint256 otherSupplyBefore = other.totalSupply();
        uint256 inputBefore = input.balanceOf(user);
        uint256 outputBefore = out.balanceOf(user);
        uint256 routerBefore = input.balanceOf(address(router));
        uint256 inputSupply = input.totalSupply();
        uint256 outputSupply = out.totalSupply();
        uint256 userAllowance = input.allowance(user, address(gateway));
        bool mustFail =
            gateway.paused() || !gateway.isSupportedAsset(address(selected)) || wrongMinimum;
        vm.prank(user);
        (bool ok, bytes memory result) = address(gateway)
            .call(
                abi.encodeCall(gateway.trade, (q, sig, budget, wrongMinimum ? output + 1 : output))
            );
        if (mustFail) {
            assertFalse(ok, "paused, unsupported asset or insufficient receipt must fail");
            ++failedTrades;
            assertEq(input.balanceOf(user), inputBefore);
            assertEq(out.balanceOf(user), outputBefore);
            assertEq(input.balanceOf(address(router)), routerBefore);
            assertEq(input.totalSupply(), inputSupply);
            assertEq(out.totalSupply(), outputSupply);
            assertEq(input.allowance(user, address(gateway)), userAllowance);
            assertFalse(router.isQuoteUsed(q.quoteId));
        } else {
            assertTrue(ok, "valid unpaused trade succeeds");
            ++successfulTrades;
            (uint256 spent, uint256 received) = abi.decode(result, (uint256, uint256));
            assertEq(spent, actualSpent);
            assertLe(spent, budget);
            assertEq(received, output);
            assertEq(input.balanceOf(user), inputBefore - spent);
            assertEq(out.balanceOf(user), outputBefore + received);
            assertEq(input.balanceOf(address(router)), routerBefore + spent);
            assertTrue(router.isQuoteUsed(q.quoteId));
        }
        assertEq(other.balanceOf(user), otherUserBefore, "other stable user funds isolated");
        assertEq(
            other.balanceOf(address(router)), otherRouterBefore, "other stable router isolated"
        );
        assertEq(other.totalSupply(), otherSupplyBefore, "other stable supply isolated");
        _assertReservedFunds();
    }

    function donate(uint256 userSeed, uint8 tokenSeed, uint96 rawAmount) external {
        address user = users[userSeed % users.length];
        uint256 amount = bound(rawAmount, 1, 1e20);
        uint256 tokenIndex = tokenSeed % 3;
        MockERC20 token = tokenIndex == 0 ? asset : (tokenIndex == 1 ? assetSecond : stock);
        vm.prank(user);
        token.transfer(address(gateway), amount);
        if (tokenIndex == 0) assetDonations += amount;
        else if (tokenIndex == 1) assetSecondDonations += amount;
        else stockDonations += amount;
        _assertReservedFunds();
    }

    function togglePause() external {
        bool wasPaused = gateway.paused();
        vm.prank(gateway.owner());
        if (wasPaused) gateway.unpause();
        else gateway.pause();
    }

    function transferAdmin(uint256 seed) external {
        address oldOwner = gateway.owner();
        address newOwner = admins[seed % admins.length];
        vm.prank(oldOwner);
        gateway.transferOwnership(newOwner);
        ++ownershipTransfers;
        assertEq(gateway.owner(), newOwner);
        if (oldOwner != newOwner) {
            vm.prank(oldOwner);
            (bool ok,) = address(gateway).call(abi.encodeCall(gateway.pause, ()));
            assertFalse(ok, "old owner must immediately lose permissions");
            vm.prank(oldOwner);
            (bool assetOk,) = address(gateway)
                .call(abi.encodeCall(gateway.setAssetSupported, (address(asset), false)));
            assertFalse(assetOk, "old owner cannot change asset support");
        }
    }

    function setAssetSupport(bool secondStable, bool supported) external {
        address selected = address(secondStable ? assetSecond : asset);
        vm.prank(gateway.owner());
        gateway.setAssetSupported(selected, supported);
        ++assetSupportUpdates;
        assertEq(gateway.isSupportedAsset(selected), supported);
        _assertReservedFunds();
    }

    function _assertReservedFunds() private view {
        assertEq(
            asset.balanceOf(address(gateway)),
            assetDonations,
            "stable donations preserved across all histories"
        );
        assertEq(
            stock.balanceOf(address(gateway)),
            stockDonations,
            "stock donations preserved across all histories"
        );
        assertEq(
            assetSecond.balanceOf(address(gateway)),
            assetSecondDonations,
            "second stable donations preserved across all histories"
        );
        assertEq(asset.allowance(address(gateway), address(router)), 0);
        assertEq(assetSecond.allowance(address(gateway), address(router)), 0);
        assertEq(stock.allowance(address(gateway), address(router)), 0);
    }
}

contract CookStoveGatewayInvariantTest is GatewayFixture {
    GatewayHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new GatewayHandler(gateway, asset, assetSecond, stock, router, signerKey);
        gateway.transferOwnership(address(handler));
        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = GatewayHandler.trade.selector;
        selectors[1] = GatewayHandler.donate.selector;
        selectors[2] = GatewayHandler.togglePause.selector;
        selectors[3] = GatewayHandler.transferAdmin.selector;
        selectors[4] = GatewayHandler.setAssetSupport.selector;
        targetSelector(FuzzSelector({ addr: address(handler), selectors: selectors }));
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariantGatewayHoldsOnlyHistoricalDonations() public view {
        assertEq(asset.balanceOf(address(gateway)), handler.assetDonations());
        assertEq(assetSecond.balanceOf(address(gateway)), handler.assetSecondDonations());
        assertEq(stock.balanceOf(address(gateway)), handler.stockDonations());
    }

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariantRouterHasNoResidualAuthorization() public view {
        assertEq(asset.allowance(address(gateway), address(router)), 0);
        assertEq(assetSecond.allowance(address(gateway), address(router)), 0);
        assertEq(stock.allowance(address(gateway), address(router)), 0);
    }

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariantOwnerIsNeverZero() public view {
        assertTrue(gateway.owner() != address(0));
    }
}
