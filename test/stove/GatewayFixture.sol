// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookStoveGateway } from "../../src/stove/CookStoveGateway.sol";
import { IStoveRouter } from "../../src/stove/IStoveRouter.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { MockStoveRouter } from "./mocks/MockStoveRouter.sol";

abstract contract GatewayFixture is Test {
    // Local test-only key. Never used as a deployment key or embedded in production config.
    uint256 internal signerKey;
    address internal alice;
    address internal bob;
    MockERC20 internal asset;
    MockERC20 internal assetSecond;
    MockERC20 internal stock;
    MockStoveRouter internal router;
    CookStoveGateway internal gateway;
    uint256 internal nonce;
    uint256 internal constant FUNDS = 1e30;

    struct Snapshot {
        uint256 userIn;
        uint256 userOut;
        uint256 gatewayIn;
        uint256 gatewayOut;
        uint256 routerIn;
        uint256 routerOut;
        uint256 userAllowance;
        uint256 routerAllowance;
        uint256 inputSupply;
        uint256 outputSupply;
        uint256 approvals;
        uint256 otherUser;
        uint256 otherGateway;
        uint256 otherRouter;
        uint256 otherAllowance;
        uint256 otherSupply;
        address lastCaller;
        address lastRecipient;
    }

    function setUp() public virtual {
        vm.chainId(56);
        vm.warp(1_800_000_000);
        signerKey = uint256(keccak256("CookStoveGateway local mock signing key"));
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        asset = new MockERC20("USDT", 18);
        assetSecond = new MockERC20("USDC", 6);
        stock = new MockERC20("AAPLs", 18);
        router = new MockStoveRouter(vm.addr(signerKey));
        gateway = new CookStoveGateway(address(router), address(asset), address(this));
        gateway.setAssetSupported(address(assetSecond), true);
        router.setWhitelist(address(gateway), true, true);
        _fund(alice);
        _fund(bob);
    }

    function _fund(address user) internal {
        asset.mint(user, FUNDS);
        assetSecond.mint(user, FUNDS);
        stock.mint(user, FUNDS);
        vm.startPrank(user);
        asset.approve(address(gateway), type(uint256).max);
        assetSecond.approve(address(gateway), type(uint256).max);
        stock.approve(address(gateway), type(uint256).max);
        vm.stopPrank();
    }

    function _quote(bool buy, uint256 spend_, uint256 output_)
        internal
        returns (IStoveRouter.Quote memory q)
    {
        q = IStoveRouter.Quote({
            quoteId: keccak256(abi.encode("quote", ++nonce)),
            ticker: "AAPLs",
            exchange: 0,
            isBuy: buy,
            chainId: block.chainid,
            amountType: buy ? "stablecoin_in" : "stocktoken_in",
            amountIn: spend_,
            amountInUsed: spend_,
            amountOut: output_,
            feeAmount: 0,
            stockToken: address(stock),
            assetToken: address(asset),
            price: 100e18,
            expiresAt: block.timestamp + 10
        });
    }

    function _sign(IStoveRouter.Quote memory q) internal view returns (bytes memory) {
        return _signDigest(router.getQuoteDigest(q), signerKey);
    }

    function _quoteWithAsset(bool buy, MockERC20 selected, uint256 spend_, uint256 output_)
        internal
        returns (IStoveRouter.Quote memory q)
    {
        q = _quote(buy, spend_, output_);
        q.assetToken = address(selected);
    }

    function _signDigest(bytes32 digest, uint256 key) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _tokens(IStoveRouter.Quote memory q)
        internal
        view
        returns (MockERC20 input, MockERC20 output)
    {
        MockERC20 selected = q.assetToken.code.length == 0 ? asset : MockERC20(q.assetToken);
        return q.isBuy ? (selected, stock) : (stock, selected);
    }

    function _snapshot(IStoveRouter.Quote memory q, address user)
        internal
        view
        returns (Snapshot memory s)
    {
        (MockERC20 input, MockERC20 output) = _tokens(q);
        MockERC20 other = q.assetToken == address(assetSecond) ? asset : assetSecond;
        s = Snapshot({
            userIn: input.balanceOf(user),
            userOut: output.balanceOf(user),
            gatewayIn: input.balanceOf(address(gateway)),
            gatewayOut: output.balanceOf(address(gateway)),
            routerIn: input.balanceOf(address(router)),
            routerOut: output.balanceOf(address(router)),
            userAllowance: input.allowance(user, address(gateway)),
            routerAllowance: input.allowance(address(gateway), address(router)),
            inputSupply: input.totalSupply(),
            outputSupply: output.totalSupply(),
            approvals: input.approveCalls(),
            otherUser: other.balanceOf(user),
            otherGateway: other.balanceOf(address(gateway)),
            otherRouter: other.balanceOf(address(router)),
            otherAllowance: other.allowance(address(gateway), address(router)),
            otherSupply: other.totalSupply(),
            lastCaller: router.lastCaller(),
            lastRecipient: router.lastRecipient()
        });
    }

    function _assertRollback(IStoveRouter.Quote memory q, address user, Snapshot memory before_)
        internal
        view
    {
        Snapshot memory after_ = _snapshot(q, user);
        assertEq(
            keccak256(abi.encode(after_)),
            keccak256(abi.encode(before_)),
            "all balances/allowances/router state roll back"
        );
        assertFalse(router.isQuoteUsed(q.quoteId), "failed quote remains unused");
    }

    function _fail(IStoveRouter.Quote memory q, bytes memory sig, uint256 budget, uint256 minimum)
        internal
    {
        Snapshot memory before_ = _snapshot(q, alice);
        vm.expectRevert();
        vm.prank(alice);
        gateway.trade(q, sig, budget, minimum);
        _assertRollback(q, alice, before_);
    }

    function _failWith(
        IStoveRouter.Quote memory q,
        bytes memory sig,
        uint256 budget,
        uint256 minimum,
        bytes4 errorSelector
    ) internal {
        Snapshot memory before_ = _snapshot(q, alice);
        vm.expectPartialRevert(errorSelector);
        vm.prank(alice);
        gateway.trade(q, sig, budget, minimum);
        _assertRollback(q, alice, before_);
    }

    function _trade(address user, IStoveRouter.Quote memory q, uint256 budget, uint256 minimum)
        internal
        returns (uint256 spent, uint256 received)
    {
        bytes memory sig = _sign(q);
        vm.prank(user);
        return gateway.trade(q, sig, budget, minimum);
    }

    function _success(
        address user,
        IStoveRouter.Quote memory q,
        uint256 budget,
        uint256 minimum,
        uint256 expectedSpent,
        uint256 expectedReceived
    ) internal {
        Snapshot memory before_ = _snapshot(q, user);
        (uint256 spent, uint256 received) = _trade(user, q, budget, minimum);
        Snapshot memory after_ = _snapshot(q, user);
        assertEq(spent, expectedSpent, "real input spend");
        assertEq(received, expectedReceived, "real output received");
        assertEq(
            after_.userIn, before_.userIn - spent, "user input debit including accurate refund"
        );
        assertEq(after_.userOut, before_.userOut + received, "recipient output delta");
        assertEq(after_.gatewayIn, before_.gatewayIn, "historical input preserved");
        assertEq(after_.gatewayOut, before_.gatewayOut, "historical output preserved");
        assertEq(after_.routerIn, before_.routerIn + spent, "router receives spend");
        assertEq(after_.routerAllowance, 0, "router allowance reset");
        assertEq(after_.otherUser, before_.otherUser, "other stable user funds isolated");
        assertEq(after_.otherGateway, before_.otherGateway, "other stable gateway funds isolated");
        assertEq(after_.otherRouter, before_.otherRouter, "other stable router funds isolated");
        assertEq(after_.otherAllowance, before_.otherAllowance, "other stable allowance unchanged");
        assertEq(after_.otherSupply, before_.otherSupply, "other stable supply unchanged");
        assertEq(router.lastCaller(), address(gateway));
        assertEq(router.lastRecipient(), user);
        assertTrue(router.isQuoteUsed(q.quoteId));
    }
}
