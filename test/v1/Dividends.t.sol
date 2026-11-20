// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { ICookV1RewardState } from "../../src/v1/CookV1Policy.sol";
import { CookV1Vault } from "../../src/v1/CookV1Vault.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";
import { V1Fixture, PausableStock } from "./V1Fixture.sol";

contract ClaimCallbackStock is MockSPCX {
    address public vault;
    address private target;
    bytes private callData;
    bool public attempted;
    bool public callbackSucceeded;

    constructor() MockSPCX("Callback Stock", "CBS", 18) { }

    function arm(address payingVault, address callback, bytes calldata data) external {
        vault = payingVault;
        target = callback;
        callData = data;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (msg.sender == vault) {
            attempted = true;
            (callbackSucceeded,) = target.call(callData);
        }
        return super.transfer(to, amount);
    }
}

contract DividendsTest is V1Fixture {
    uint256 internal constant DAY = 100;
    address internal constant ALICE = address(0xA001);
    address internal constant BOB = address(0xB001);

    CookV1Vault internal vault;
    CookV1Token internal meme;
    LaunchMath.PoolPreview[] internal launchPools;
    address[] internal rewardAssets;

    function setUp() public override {
        super.setUp();
        vault = factory.vault();
        vm.warp(DAY * 1 days);
    }

    function test_halfDaySoleHolderReceivesEntireDayAndNoMidnightCallNeeded() external {
        _prepare(HIGH_STOCK);
        _fund();
        uint256 epoch = DAY + 1;
        uint256 expectedA = _budget(LOW_STOCK, epoch);
        uint256 expectedB = _budget(HIGH_STOCK, epoch);
        assertGt(expectedA, 0);
        assertGt(expectedB, 0);
        meme.transfer(ALICE, 1000 ether);
        vm.warp(epoch * 1 days + 12 hours);
        _enable(ALICE, true);
        vm.warp(epoch * 1 days + 13 hours);
        (uint256 estimate, bool matured) = policy.dividendClaimable(
            ICookV1RewardState(address(vault)), address(meme), LOW_STOCK, epoch, ALICE
        );
        assertEq(estimate, expectedA);
        assertFalse(matured);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.EpochNotEnded.selector, epoch));
        vault.claimDividends(address(meme), rewardAssets, _epochs(epoch));

        vm.warp((epoch + 1) * 1 days + 6 hours);
        _expectWeight(ALICE, epoch, 1000 ether * 12 hours, 1000 ether * 12 hours);
        _enable(ALICE, false);
        vm.prank(ALICE);
        meme.transfer(address(this), 1000 ether);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.EpochHasWeight.selector, epoch));
        vault.rollEmptyEpoch(address(meme), rewardAssets, _epochs(epoch));
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), rewardAssets, _epochs(epoch));
        assertEq(paid[0], expectedA);
        assertEq(paid[1], expectedB);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(ALICE), expectedA);
        assertEq(MockSPCX(HIGH_STOCK).balanceOf(ALICE), expectedB);
    }

    function test_optOutAndReenableRetainsTenHoursAndHistoricalClaim() external {
        _prepare(HIGH_STOCK);
        _fund();
        uint256 epoch = DAY + 1;
        uint256 start = epoch * 1 days;
        meme.transfer(ALICE, 1000 ether);
        vm.warp(start + 8 hours);
        _enable(ALICE, true);
        vm.warp(start + 12 hours);
        _enable(ALICE, false);
        vm.warp(start + 18 hours);
        _enable(ALICE, true);
        vm.warp(start + 1 days);
        vm.prank(ALICE);
        meme.transfer(address(this), 1000 ether);
        _enable(ALICE, false);
        _expectWeight(ALICE, epoch, 1000 ether * 10 hours, 1000 ether * 10 hours);
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), rewardAssets, _epochs(epoch));
        assertEq(paid[0], _budget(LOW_STOCK, epoch));
        assertEq(paid[1], _budget(HIGH_STOCK, epoch));
    }

    function test_transfersBurnAndSameTimestampRoundTripIntegrateCorrectly() external {
        _prepare(HIGH_STOCK);
        meme.transfer(ALICE, 1000 ether);
        meme.transfer(BOB, 1000 ether);
        uint256 epoch = DAY + 1;
        uint256 start = epoch * 1 days;
        vm.warp(start);
        _enable(ALICE, true);
        vm.warp(start + 6 hours);
        _enable(BOB, true);
        vm.prank(ALICE);
        meme.transfer(BOB, 200 ether);
        assertEq(meme.eligibleSupply(), 2000 ether);

        vm.warp(start + 12 hours);
        vm.prank(BOB);
        meme.transfer(ALICE, 333 ether);
        vm.startPrank(ALICE);
        meme.transfer(BOB, 333 ether);
        meme.transfer(ALICE, 99 ether);
        meme.approve(address(this), 100 ether);
        vm.stopPrank();
        meme.transferFrom(ALICE, BOB, 100 ether);
        _enable(BOB, false);
        vm.prank(ALICE);
        meme.burn(100 ether);
        vm.prank(ALICE);
        vm.expectRevert();
        meme.burn(600 ether + 1);
        assertEq(meme.eligibleSupply(), 600 ether);
        vm.warp(start + 18 hours);
        vm.prank(ALICE);
        meme.transfer(address(this), 600 ether);
        assertEq(meme.eligibleSupply(), 0);
        vm.warp(start + 1 days);
        uint256 alice = (1000 + 800 + 600) * 1 ether * 6 hours;
        uint256 bob = 1200 ether * 6 hours;
        _expectWeight(ALICE, epoch, alice, alice + bob);
        _expectWeight(BOB, epoch, bob, alice + bob);
    }

    function test_systemAddressesCannotEnrollAndSmartWalletCan() external {
        _prepare(HIGH_STOCK);
        address[5] memory excluded =
            [address(0), address(0xdEaD), address(factory), address(vault), address(manager)];
        for (uint256 i; i < excluded.length; ++i) {
            vm.prank(excluded[i]);
            vm.expectRevert(
                abi.encodeWithSelector(CookV1Token.DividendAccountExcluded.selector, excluded[i])
            );
            meme.setDividendEligibility(true);
        }
        meme.setDividendEligibility(true);
        assertTrue(meme.dividendEligible(address(this)));
        assertEq(meme.eligibleSupply(), meme.balanceOf(address(this)));
    }

    function test_batchAtomicityDuplicateEpochAndSingleAssetFallback() external {
        PausableStock bad = new PausableStock();
        _prepare(address(bad));
        _enable(ALICE, true);
        meme.transfer(ALICE, 1000 ether);
        _fund();
        vm.warp((DAY + 1) * 1 days);
        _fund();
        vm.warp((DAY + 3) * 1 days);
        uint256 monday = DAY + 1;
        uint256 tuesday = DAY + 2;
        address[] memory healthy = _asset(LOW_STOCK);
        vm.prank(ALICE);
        vault.claimDividends(address(meme), healthy, _epochs(monday));
        uint256 alreadyPaid = MockSPCX(LOW_STOCK).balanceOf(ALICE);
        uint256 liabilityA = vault.totalLiability(LOW_STOCK);
        uint256 liabilityB = vault.totalLiability(address(bad));
        uint256[] memory epochs = new uint256[](3);
        epochs[0] = monday;
        epochs[1] = tuesday;
        epochs[2] = tuesday;

        bad.setPaused(true);
        vm.prank(ALICE);
        vm.expectRevert();
        vault.claimDividends(address(meme), rewardAssets, epochs);
        assertTrue(vault.dividendClaimed(address(meme), LOW_STOCK, monday, ALICE));
        assertFalse(vault.dividendClaimed(address(meme), LOW_STOCK, tuesday, ALICE));
        assertFalse(vault.dividendClaimed(address(meme), address(bad), monday, ALICE));
        assertFalse(vault.dividendClaimed(address(meme), address(bad), tuesday, ALICE));
        assertEq(vault.totalLiability(LOW_STOCK), liabilityA);
        assertEq(vault.totalLiability(address(bad)), liabilityB);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(ALICE), alreadyPaid);
        assertEq(bad.balanceOf(ALICE), 0);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(address(vault)), liabilityA);
        assertEq(bad.balanceOf(address(vault)), liabilityB);
        (, uint256 paidMondayA,) = vault.rewardEpochs(address(meme), LOW_STOCK, monday);
        (, uint256 paidTuesdayA,) = vault.rewardEpochs(address(meme), LOW_STOCK, tuesday);
        (, uint256 paidMondayB,) = vault.rewardEpochs(address(meme), address(bad), monday);
        (, uint256 paidTuesdayB,) = vault.rewardEpochs(address(meme), address(bad), tuesday);
        assertEq(paidMondayA, alreadyPaid);
        assertEq(paidTuesdayA + paidMondayB + paidTuesdayB, 0);

        vm.prank(ALICE);
        vault.claimDividends(address(meme), healthy, epochs);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(ALICE), alreadyPaid + _budget(LOW_STOCK, tuesday));
        bad.setPaused(false);
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), rewardAssets, epochs);
        assertEq(paid[0], 0);
        assertEq(paid[1], _budget(address(bad), monday) + _budget(address(bad), tuesday));
        vm.prank(ALICE);
        paid = vault.claimDividends(address(meme), rewardAssets, epochs);
        assertEq(paid[0] + paid[1], 0);
    }

    function test_firstTransferObservesBothClaimsAndDebits() external {
        ClaimCallbackStock callback = new ClaimCallbackStock();
        _prepare(address(callback));
        meme.transfer(ALICE, 1000 ether);
        _enable(ALICE, true);
        _fund();
        uint256 epoch = DAY + 1;
        vm.warp((epoch + 1) * 1 days);
        uint256 first = _budget(address(callback), epoch);
        uint256 second = _budget(LOW_STOCK, epoch);
        address[] memory order = new address[](2);
        order[0] = address(callback);
        order[1] = LOW_STOCK;
        callback.arm(
            address(vault),
            address(this),
            abi.encodeCall(
                this.observeClaim,
                (
                    address(callback),
                    vault.totalLiability(address(callback)) - first,
                    vault.totalLiability(LOW_STOCK) - second,
                    epoch
                )
            )
        );
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), order, _epochs(epoch));
        assertTrue(callback.attempted());
        assertTrue(
            callback.callbackSucceeded(), "both debits must be visible during first transfer"
        );
        assertEq(paid[0], first);
        assertEq(paid[1], second);
    }

    function observeClaim(address first, uint256 firstDebt, uint256 secondDebt, uint256 epoch)
        external
        view
    {
        assertEq(MockSPCX(first).balanceOf(ALICE) + MockSPCX(LOW_STOCK).balanceOf(ALICE), 0);
        assertEq(vault.totalLiability(first), firstDebt);
        assertEq(vault.totalLiability(LOW_STOCK), secondDebt);
        for (uint256 i; i < rewardAssets.length; ++i) {
            address asset = rewardAssets[i];
            (uint256 budget, uint256 paid,) = vault.rewardEpochs(address(meme), asset, epoch);
            assertGt(paid, 0);
            assertEq(paid, budget);
            assertTrue(vault.dividendClaimed(address(meme), asset, epoch, ALICE));
        }
    }

    function test_duplicateAssetPaysSameAsSingleAssetAndReturnsZeroAtRepeat() external {
        _prepare(HIGH_STOCK);
        meme.transfer(ALICE, 1000 ether);
        _enable(ALICE, true);
        _fund();
        vm.warp((DAY + 2) * 1 days);
        uint256[] memory epochs = _epochs(DAY + 1);
        uint256 snapshot = vm.snapshotState();
        vm.prank(ALICE);
        uint256[] memory single = vault.claimDividends(address(meme), _asset(LOW_STOCK), epochs);
        assertGt(single[0], 0);
        assertTrue(vm.revertToState(snapshot));

        address[] memory assets = new address[](2);
        assets[0] = LOW_STOCK;
        assets[1] = LOW_STOCK;
        uint256 before = vault.totalLiability(LOW_STOCK);
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), assets, epochs);
        assertEq(paid.length, 2);
        assertEq(paid[0], single[0]);
        assertEq(paid[1], 0);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(ALICE), single[0]);
        assertEq(vault.totalLiability(LOW_STOCK), before - single[0]);
    }

    function test_transferCannotReenterClaim() external {
        ClaimCallbackStock callback = new ClaimCallbackStock();
        _prepare(address(callback));
        meme.transfer(ALICE, 1000 ether);
        _enable(ALICE, true);
        _fund();
        vm.warp((DAY + 2) * 1 days);
        uint256[] memory epochs = _epochs(DAY + 1);
        callback.arm(
            address(vault),
            address(vault),
            abi.encodeCall(CookV1Vault.claimDividends, (address(meme), rewardAssets, epochs))
        );
        vm.prank(ALICE);
        uint256[] memory paid = vault.claimDividends(address(meme), rewardAssets, epochs);
        assertTrue(callback.attempted());
        assertFalse(callback.callbackSucceeded());
        assertEq(callback.balanceOf(ALICE), paid[1]);
        assertEq(paid[1], _budget(address(callback), DAY + 1));
    }

    function test_emptyEpochRollsOncePerAssetToNextFullUtcDay() external {
        _prepare(HIGH_STOCK);
        _fund();
        uint256 source = DAY + 1;
        uint256 budgetA = _budget(LOW_STOCK, source);
        uint256 budgetB = _budget(HIGH_STOCK, source);
        assertGt(budgetA, 0);
        assertGt(budgetB, 0);
        uint256 target = DAY + 4;
        vm.warp((target - 1) * 1 days + 1 hours);
        uint256 debtA = vault.totalLiability(LOW_STOCK);
        vault.rollEmptyEpoch(address(meme), _asset(LOW_STOCK), _epochs(source));
        vm.prank(BOB);
        vault.rollEmptyEpoch(address(meme), rewardAssets, _epochs(source));
        assertEq(vault.totalLiability(LOW_STOCK), debtA);
        (, uint256 paid, bool rolled) = vault.rewardEpochs(address(meme), LOW_STOCK, source);
        assertTrue(rolled);
        assertEq(paid, 0);
        assertEq(_budget(LOW_STOCK, source) + _budget(HIGH_STOCK, source), 0);
        assertEq(_budget(LOW_STOCK, target), budgetA);
        assertEq(_budget(HIGH_STOCK, target), budgetB);

        meme.transfer(BOB, 1000 ether);
        _enable(BOB, true);
        vm.warp((target + 1) * 1 days);
        vm.prank(BOB);
        uint256[] memory payouts =
            vault.claimDividends(address(meme), rewardAssets, _epochs(target));
        assertEq(payouts[0], budgetA);
        assertEq(payouts[1], budgetB);
    }

    function test_thirtyFundedEpochsBothCurrenciesAndHistoricalRightsBeyondYear() external {
        _prepare(HIGH_STOCK);
        meme.transfer(ALICE, 1000 ether);
        _enable(ALICE, true);
        uint256[] memory all = new uint256[](31);
        uint256[] memory thirty = new uint256[](30);
        uint256 expectedA;
        uint256 expectedB;
        for (uint256 i; i < all.length; ++i) {
            vm.warp((DAY + i) * 1 days + 1);
            _fund();
            uint256 epoch = DAY + i + 1;
            all[i] = epoch;
            if (i < thirty.length) {
                thirty[i] = epoch;
                expectedA += _budget(LOW_STOCK, epoch);
                expectedB += _budget(HIGH_STOCK, epoch);
            }
            assertGt(_budget(LOW_STOCK, epoch), 0);
            assertGt(_budget(HIGH_STOCK, epoch), 0);
        }
        vm.warp((DAY + 256) * 1 days + 1);
        _fund();
        uint256 sameBitmapOffset = all[0] + 256;
        assertGt(_budget(LOW_STOCK, sameBitmapOffset), 0);
        assertGt(_budget(HIGH_STOCK, sameBitmapOffset), 0);
        vm.warp((DAY + 431) * 1 days + 1);
        vm.prank(ALICE);
        vm.expectRevert(CookV1Vault.InvalidBatch.selector);
        vault.claimDividends(address(meme), rewardAssets, all);
        vm.prank(ALICE);
        uint256 startGas = gasleft();
        uint256[] memory paid = vault.claimDividends(address(meme), rewardAssets, thirty);
        emit log_named_uint(
            "30 funded historical epochs, two assets, execution gas", startGas - gasleft()
        );
        assertEq(paid[0], expectedA);
        assertEq(paid[1], expectedB);
        vm.prank(ALICE);
        paid = vault.claimDividends(address(meme), rewardAssets, _epochs(all[30]));
        assertEq(paid[0], _budget(LOW_STOCK, all[30]));
        assertEq(paid[1], _budget(HIGH_STOCK, all[30]));
        vm.prank(ALICE);
        paid = vault.claimDividends(address(meme), rewardAssets, _epochs(sameBitmapOffset));
        assertEq(paid[0], _budget(LOW_STOCK, sameBitmapOffset));
        assertEq(paid[1], _budget(HIGH_STOCK, sameBitmapOffset));
    }

    function test_timeWeightedTwoToOneLeavesRemainderInEpoch() external {
        _prepare(HIGH_STOCK);
        _fund();
        if (_budget(LOW_STOCK, DAY + 1) % 3 == 0) {
            _donate(launchPools[0], address(meme), 0, 4);
            vault.harvest(_ids(launchPools[0].poolId));
        }
        meme.transfer(ALICE, 1000 ether);
        meme.transfer(BOB, 1000 ether);
        _enable(ALICE, true);
        vm.warp((DAY + 1) * 1 days + 12 hours);
        _enable(BOB, true);
        vm.warp((DAY + 2) * 1 days);
        _expectWeight(ALICE, DAY + 1, 1000 ether * 1 days, 1000 ether * 36 hours);
        _expectWeight(BOB, DAY + 1, 1000 ether * 12 hours, 1000 ether * 36 hours);
        uint256 budget = _budget(LOW_STOCK, DAY + 1);
        address[] memory asset = _asset(LOW_STOCK);
        uint256[] memory epochs = _epochs(DAY + 1);
        vm.prank(ALICE);
        uint256[] memory a = vault.claimDividends(address(meme), asset, epochs);
        vm.prank(BOB);
        uint256[] memory b = vault.claimDividends(address(meme), asset, epochs);
        assertEq(a[0], budget * 2 / 3);
        assertEq(b[0], budget / 3);
        (, uint256 paid,) = vault.rewardEpochs(address(meme), LOW_STOCK, DAY + 1);
        assertEq(paid, a[0] + b[0]);
        assertEq(_budget(LOW_STOCK, DAY + 1) - paid, 1);
        uint256 liability = vault.totalLiability(LOW_STOCK);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.EpochHasWeight.selector, DAY + 1));
        vault.rollEmptyEpoch(address(meme), asset, epochs);
        assertEq(vault.totalLiability(LOW_STOCK), liability);
    }

    function testFuzz_permanentWeightAgainstIndependentTimeSlices(uint32 t, uint32 s, uint96 a)
        external
    {
        _prepare(HIGH_STOCK);
        uint256 first = bound(t, 0, 1 days);
        uint256 second = bound(s, first, 1 days);
        uint256 transfer = bound(a, 0, 1000 ether);
        uint256 epoch = DAY + 1;
        uint256 start = epoch * 1 days;
        meme.transfer(ALICE, 1000 ether);
        vm.warp(start);
        _enable(ALICE, true);
        vm.warp(start + first);
        vm.prank(ALICE);
        meme.transfer(BOB, transfer);
        vm.warp(start + second);
        _enable(BOB, true);
        vm.warp(start + 420 days);
        uint256 alice = 1000 ether * first + (1000 ether - transfer) * (1 days - first);
        uint256 bob = transfer * (1 days - second);
        _expectWeight(ALICE, epoch, alice, alice + bob);
        _expectWeight(BOB, epoch, bob, alice + bob);
    }

    function _prepare(address stockB) private {
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(true);
        p.pools[1].stock = stockB;
        LaunchMath.PoolPreview[] memory previews;
        (meme, previews) = _launch(factory, p);
        for (uint256 i; i < 2; ++i) {
            launchPools.push(previews[i]);
            rewardAssets.push(p.pools[i].stock);
            _firstBuy(meme, previews[i], p.pools[i].stock);
        }
    }

    function _fund() private {
        _donate(launchPools[0], address(meme), 0, 1001);
        _donate(launchPools[1], address(meme), 0, 2002);
        vault.harvest(factory.getLaunchPools(address(meme)));
    }

    function _enable(address holder, bool enabled) private {
        vm.prank(holder);
        meme.setDividendEligibility(enabled);
    }

    function _expectWeight(address holder, uint256 epoch, uint256 expected, uint256 total)
        private
        view
    {
        (uint256 weight, uint256 totalWeight) = meme.dividendWeights(holder, epoch);
        assertEq(weight, expected);
        assertEq(totalWeight, total);
    }

    function _budget(address asset, uint256 epoch) private view returns (uint256 amount) {
        (amount,,) = vault.rewardEpochs(address(meme), asset, epoch);
    }

    function _epochs(uint256 epoch) private pure returns (uint256[] memory out) {
        out = new uint256[](1);
        out[0] = epoch;
    }

    function _asset(address asset) private pure returns (address[] memory out) {
        out = new address[](1);
        out[0] = asset;
    }
}
