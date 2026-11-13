// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CookQuickTradeRouter } from "../../src/CookQuickTradeRouter.sol";
import { IStoveRouter } from "../../src/interfaces/IStoveRouter.sol";
import { QuickTradeFixture } from "./CookQuickTradeRouter.t.sol";

contract CookQuickTradeRouterInvariantTest is QuickTradeFixture {
    mapping(bytes32 => bool) private settledOperations;
    mapping(bytes32 => bool) private settledQuotes;
    uint256 private memeReserve;
    uint256 private completedBuys;
    uint256 private completedSells;
    bool private paused;
    bool private registered = true;
    uint8 private exchanges = 3;

    function setUp() public override {
        super.setUp();
        stock.mint(CORE, 77 ether);
        usdt.mint(address(router), 13 ether);
        stock.mint(address(router), 17 ether);
        usdt.mint(address(gateway), 5 ether);
        stock.mint(address(gateway), 7 ether);
        trade(true, 1 ether, 0, 0, 2);
        memeReserve = meme.balanceOf(TRADER) / 20;
        vm.startPrank(TRADER);
        meme.transfer(address(router), memeReserve);
        meme.approve(address(router), type(uint256).max);
        vm.stopPrank();

        bytes4[] memory selectors = new bytes4[](2);
        selectors[0] = this.trade.selector;
        selectors[1] = this.configure.selector;
        targetSelector(FuzzSelector({ addr: address(this), selectors: selectors }));
        targetContract(address(this));
    }

    function configure(bool pause, uint8 policy, bool active) public {
        if (pause != paused) {
            if (pause) router.pause();
            else router.unpause();
            paused = pause;
        }
        policy &= 3;
        if (policy != exchanges) {
            uint16[] memory allowed = new uint16[](uint256(policy & 1) + (policy >> 1));
            if (policy & 2 != 0) allowed[allowed.length - 1] = 3;
            router.setAllowedExchanges(allowed);
            exchanges = policy;
        }
        if (active != registered) {
            if (active) registry.registerAssets(_stocks());
            else registry.unregisterAssets(_stocks());
            registered = active;
        }
    }

    function trade(bool buy, uint96 seed, uint8 operationSlot, uint8 quoteSlot, uint8 flags)
        public
    {
        uint256 memeBefore = meme.balanceOf(TRADER);
        if (!buy && memeBefore < 4) return;
        bytes32 operation = bytes32(uint256(operationSlot % 32) + 1);
        uint256 quoteNumber = uint256(quoteSlot % 32) + 1;
        uint16 exchange = flags & 8 == 0 ? 0 : 3;
        bool badMinimum = flags % 8 == 0;
        bool wrongMarket = flags % 8 == 1;
        uint256 input =
            buy ? bound(uint256(seed), 3 ether, 6 ether) : memeBefore / (2 + uint256(seed) % 3);
        uint256 stockOut = buy ? 0 : _previewSell(uint128(input)).amountOut;
        IStoveRouter.Quote memory q = buy
            ? _quote(quoteNumber, true, exchange, input, 1 ether + seed % 1 ether)
            : _quote(quoteNumber, false, exchange, stockOut * 99 / 100, 2 ether);
        address target = wrongMarket ? address(0xbeef) : address(meme);
        bytes memory data;
        if (buy) {
            q.amountInUsed -= seed % 1000;
            CookQuickTradeRouter.BuyParams memory p = _buyParams(badMinimum ? type(uint128).max : 1);
            (p.operationId, p.meme, p.maxUsdtIn) = (operation, target, input);
            data = abi.encodeCall(router.buy, (p, q, _sign(q)));
        } else {
            CookQuickTradeRouter.SellParams memory p =
                _sellParams(uint128(input), q.amountOut + (badMinimum ? 1 : 0));
            (p.operationId, p.meme) = (operation, target);
            data = abi.encodeCall(router.sell, (p, q, _sign(q)));
        }
        uint256 usdtBefore = usdt.balanceOf(TRADER);
        uint256 stockBefore = stock.balanceOf(TRADER);
        bytes32 beforeState = _funds();
        bool expected = !paused && registered && exchanges & (exchange == 0 ? 1 : 2) != 0
            && !settledOperations[operation] && !settledQuotes[q.quoteId] && !badMinimum
            && !wrongMarket;
        vm.prank(TRADER);
        (bool success, bytes memory result) = address(router).call(data);
        assertEq(success, expected, "trade did not follow live policy, market and replay rules");
        if (!success) {
            assertEq(_funds(), beforeState, "failed trade changed funds, fees, or allowances");
        } else {
            (uint256 first, uint256 second) = abi.decode(result, (uint256, uint256));
            settledOperations[operation] = true;
            settledQuotes[q.quoteId] = true;
            if (buy) {
                ++completedBuys;
                assertGt(first, 0);
                assertLe(first, input);
                assertEq(first, q.amountInUsed);
                assertEq(usdtBefore - usdt.balanceOf(TRADER), first);
                assertEq(meme.balanceOf(TRADER) - memeBefore, second);
                assertEq(stock.balanceOf(TRADER), stockBefore);
            } else {
                ++completedSells;
                assertEq(memeBefore - meme.balanceOf(TRADER), input);
                assertEq(first, q.amountOut);
                assertEq(usdt.balanceOf(TRADER) - usdtBefore, first);
                assertEq(second, stockOut - q.amountInUsed);
                assertEq(stock.balanceOf(TRADER) - stockBefore, second);
            }
        }
        assertEq(router.operationExecuted(TRADER, operation), settledOperations[operation]);
        assertEq(stove.isQuoteUsed(q.quoteId), settledQuotes[q.quoteId]);
        invariant_reservesAndAllowances();
    }

    function _funds() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                usdt.balanceOf(TRADER),
                stock.balanceOf(TRADER),
                meme.balanceOf(TRADER),
                usdt.allowance(TRADER, address(router)),
                meme.allowance(TRADER, address(router)),
                stock.balanceOf(CORE),
                core.pairedAssetLiability(address(stock)),
                usdt.balanceOf(address(stove)),
                stock.balanceOf(address(stove)),
                stock.totalSupply(),
                core.accounting(address(meme)).cumulativeTradeFees,
                core.pendingHolderDividends(address(meme), TRADER),
                core.pendingHolderDividends(address(meme), address(router))
            )
        );
    }

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_reservesAndAllowances() public view {
        assertEq(usdt.balanceOf(address(router)), 13 ether);
        assertEq(stock.balanceOf(address(router)), 17 ether);
        assertEq(meme.balanceOf(address(router)), memeReserve);
        assertEq(usdt.balanceOf(address(gateway)), 5 ether);
        assertEq(stock.balanceOf(address(gateway)), 7 ether);
        assertEq(stock.balanceOf(CORE) - core.pairedAssetLiability(address(stock)), 77 ether);
        _assertInternalAllowances();
    }

    function test_failedQuoteAndOperationRecoverAfterPauseAndPolicyChanges() external {
        configure(true, 3, true);
        trade(false, 2, 1, 1, 2);
        configure(false, 2, true);
        trade(false, 2, 1, 1, 2);
        configure(false, 3, false);
        trade(false, 2, 1, 1, 2);
        configure(false, 3, true);
        trade(false, 2, 1, 1, 0);
        trade(false, 2, 1, 1, 1);
        assertEq(completedSells, 0);
        trade(false, 2, 1, 1, 2);
        assertEq(completedSells, 1);
        trade(true, 3, 1, 2, 2);
        trade(true, 3, 2, 1, 2);
        assertEq(completedBuys, 1);
        trade(true, 3, 2, 2, 2);
        assertEq(completedBuys, 2);
    }
}
