// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookToken } from "../../src/interfaces/ICookToken.sol";

contract MockDividendCore {
    CookToken public token;
    uint128 public queuedDividend;
    uint256 public callbackCount;
    uint256 public recycled;

    function setToken(CookToken token_) external {
        token = token_;
    }

    function queueDividend(uint128 amount) external {
        queuedDividend = amount;
    }

    function distribute(uint128 amount) external {
        token.distributeDividends(amount);
    }

    function burnOwned(uint256 amount) external {
        token.burnFromCore(amount);
    }

    function onTokenBalanceChange(uint256, uint256) external {
        require(msg.sender == address(token), "TOKEN_ONLY");
        callbackCount++;
        uint128 amount = queuedDividend;
        if (amount != 0) {
            queuedDividend = 0;
            token.distributeDividends(amount);
        }
    }

    function onHolderRemainderRecycled(uint128 amount) external {
        require(msg.sender == address(token), "TOKEN_ONLY");
        recycled += amount;
    }

    function claimHolderDividends(address token_, address holder)
        external
        returns (uint256 amount)
    {
        require(msg.sender == token_, "TOKEN_ONLY");
        amount = CookToken(token_).consumeDividends(holder);
    }
}

contract CookTokenTest is Test {
    uint256 internal constant SUPPLY = 21_000_000 ether;
    address internal constant POOL_MANAGER = address(0xBEEF);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);

    MockDividendCore internal core;
    CookToken internal token;

    function setUp() external {
        core = new MockDividendCore();
        token = new CookToken("COOK Meme", "COOKM", SUPPLY, address(core), POOL_MANAGER);
        core.setToken(token);
    }

    function test_metadataSingleMintAndFixedExclusions() external view {
        assertEq(token.name(), "COOK Meme");
        assertEq(token.symbol(), "COOKM");
        assertEq(token.decimals(), 18);
        assertEq(token.totalSupply(), SUPPLY);
        assertEq(token.initialSupply(), SUPPLY);
        assertEq(token.balanceOf(address(this)), SUPPLY);
        assertEq(token.eligibleSupply(), 0);
        assertEq(token.dividendIndex(), 0);
        assertEq(token.holderNumeratorRemainder(), 0);
        assertEq(token.holderScaledReserve(), 0);

        (uint256 checkpoint, uint128 claimable, uint120 scaledRemainder) = token.holderState(ALICE);
        assertEq(checkpoint, 0);
        assertEq(claimable, 0);
        assertEq(scaledRemainder, 0);

        assertTrue(token.isHolderExcluded(address(0)));
        assertTrue(token.isHolderExcluded(token.DEAD()));
        assertTrue(token.isHolderExcluded(address(token)));
        assertTrue(token.isHolderExcluded(address(core)));
        assertTrue(token.isHolderExcluded(address(this)));
        assertTrue(token.isHolderExcluded(POOL_MANAGER));
        assertFalse(token.isHolderExcluded(ALICE));
    }

    function test_transferSettlesOldBalancesAndKeepsFutureRewardsWithNewBalances() external {
        token.transfer(ALICE, 100 ether);
        core.distribute(30 ether);

        vm.prank(ALICE);
        token.transfer(BOB, 40 ether);
        core.distribute(20 ether);

        assertEq(token.pendingDividends(ALICE), 42 ether);
        assertEq(token.pendingDividends(BOB), 8 ether);

        vm.prank(ALICE);
        assertEq(token.claimDividends(), 42 ether);
        vm.prank(BOB);
        assertEq(token.claimDividends(), 8 ether);
        assertEq(token.pendingDividends(ALICE), 0);
        assertEq(token.pendingDividends(BOB), 0);
    }

    function test_callbackAdvancesBeforeBalanceCompositionChanges() external {
        token.transfer(ALICE, 100 ether);
        core.queueDividend(10 ether);

        vm.prank(ALICE);
        token.transfer(BOB, 50 ether);

        assertEq(token.pendingDividends(ALICE), 10 ether);
        assertEq(token.pendingDividends(BOB), 0);
    }

    function test_personalRemainderSurvivesSellOutAndReentry() external {
        token.transfer(ALICE, 2);
        token.transfer(BOB, 1);
        core.distribute(1);

        vm.prank(ALICE);
        token.transfer(address(this), 2);
        (,, uint120 remainderAfterExit) = token.holderState(ALICE);
        assertGt(remainderAfterExit, 0);

        token.transfer(ALICE, 2);
        core.distribute(1);
        assertEq(token.pendingDividends(ALICE), 1);
        (,, uint120 remainderAfterReentry) = token.holderState(ALICE);
        assertEq(remainderAfterReentry, remainderAfterExit);
    }

    function test_burnAndCoreBurnReduceTrueSupplyWithoutCreatingAllowance() external {
        token.transfer(ALICE, 100 ether);
        vm.prank(ALICE);
        token.burn(40 ether);
        assertEq(token.totalSupply(), SUPPLY - 40 ether);
        assertEq(token.eligibleSupply(), 60 ether);

        token.transfer(address(core), 10 ether);
        core.burnOwned(10 ether);
        assertEq(token.totalSupply(), SUPPLY - 50 ether);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(token.eligibleSupply(), 60 ether);
    }

    function test_allowanceSupportsFiniteAndInfiniteApproval() external {
        token.transfer(ALICE, 100 ether);
        vm.prank(ALICE);
        token.approve(BOB, 30 ether);
        vm.prank(BOB);
        token.transferFrom(ALICE, BOB, 20 ether);
        assertEq(token.allowance(ALICE, BOB), 10 ether);

        vm.prank(ALICE);
        token.approve(BOB, type(uint256).max);
        vm.prank(BOB);
        token.transferFrom(ALICE, BOB, 10 ether);
        assertEq(token.allowance(ALICE, BOB), type(uint256).max);
    }

    function test_zeroAndSelfTransfersStillAdvanceCoreButDoNotChangeSupply() external {
        token.transfer(ALICE, 10 ether);
        uint256 beforeCallbacks = core.callbackCount();
        vm.prank(ALICE);
        token.transfer(ALICE, 0);
        assertEq(core.callbackCount(), beforeCallbacks + 1);
        assertEq(token.eligibleSupply(), 10 ether);
        assertEq(token.totalSupply(), SUPPLY);
    }

    function test_unauthorizedAccountingAndInvalidTransfersFailClosed() external {
        vm.expectRevert(ICookToken.UnauthorizedCore.selector);
        token.distributeDividends(1);
        vm.expectRevert(ICookToken.UnauthorizedCore.selector);
        token.consumeDividends(ALICE);
        vm.expectRevert(ICookToken.UnauthorizedCore.selector);
        token.previewDividends(ALICE, 1);
        vm.expectRevert(ICookToken.UnauthorizedCore.selector);
        token.burnFromCore(1);

        vm.expectRevert(ICookToken.InvalidReceiver.selector);
        token.transfer(address(0), 1);
        vm.expectRevert(ICookToken.InsufficientBalance.selector);
        vm.prank(ALICE);
        token.transfer(BOB, 1);
    }
}
