// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookCoreCreditHarness } from "./CookCoreBase.t.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { CookTypes } from "../../src/types/CookTypes.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookPayoutCreditHarness is CookCoreCreditHarness {
    constructor(address factory_, address manager_) CookCoreCreditHarness(factory_, manager_) { }

    function creditCreator(address token, uint128 pairedAmount, uint128 memeAmount) external {
        address asset = _requireMarket(token).pairedAsset;
        uint256 nextLiability = pairedAssetLiability[asset].value + pairedAmount;
        require(MockSPCX(asset).balanceOf(address(this)) >= nextLiability, "UNBACKED_CREDIT");
        _creatorRewards[token].paired += pairedAmount;
        _creatorRewards[token].meme += memeAmount;
        pairedAssetLiability[asset].value = nextLiability;
    }

    function payoutStateHash(address token) external view returns (bytes32) {
        return keccak256(abi.encode(_accounting[token], _creatorRewards[token]));
    }
}

contract ImpairedPairedAsset is MockSPCX {
    bool public frozen;
    bool public rejectTransfer;
    uint256 public extraDebit;

    constructor() MockSPCX("Impaired SPCX", "iSPCX", 18) { }

    function configure(bool frozen_, bool reject_, uint256 extraDebit_) external {
        frozen = frozen_;
        rejectTransfer = reject_;
        extraDebit = extraDebit_;
    }

    function seize(address account, uint256 amount) public {
        balanceOf[account] -= amount;
        totalSupply -= amount;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        require(!frozen, "FROZEN");
        if (rejectTransfer) return false;
        super.transfer(to, amount);
        if (extraDebit != 0) seize(msg.sender, extraDebit);
        return true;
    }
}

contract CookPayoutBackingTest is Test {
    uint40 private constant START = 7_200;
    address private constant MANAGER = address(0xBEEF);
    address private constant CREATOR = address(0xC0FFEE);
    address private constant DEV = address(0xD00D);
    address private constant ALICE = address(0xA11CE);
    address public constant tradeFeeRecipient = address(0xCAFE);

    CookPayoutCreditHarness private core;
    ImpairedPairedAsset private paired;
    CookToken private token;
    CookToken private sibling;

    function setUp() external {
        vm.warp(START);
        core = new CookPayoutCreditHarness(address(this), MANAGER);
        paired = new ImpairedPairedAsset();
        token = _market(address(paired), "ONE");
        sibling = _market(address(paired), "TWO");
        paired.mint(address(core), 140 ether);
        _creditAll(token);
        core.credit(address(sibling), CookTypes.Purpose.Buyback, 100 ether);
        vm.warp(START + 7_200);
    }

    function test_sharedAssetShortfallRejectsEveryPayoutUntilBackingIsRestored() external {
        // The balance still exceeds every individual claim, but cannot back both markets.
        paired.seize(address(core), 1 ether);
        _assertEveryPayoutReverts(ICookCore.InsufficientAssetBacking.selector);
        paired.mint(address(core), 1 ether);
        _claimAll(token);
    }

    function test_siblingMarketCannotClaimAheadOfOtherMarketDuringShortfall() external {
        paired.mint(address(core), 10 ether);
        core.credit(address(sibling), CookTypes.Purpose.Dev, 10 ether);
        paired.seize(address(core), 1 ether);
        bytes32 beforeClaim = _claimState();
        vm.expectRevert(ICookCore.InsufficientAssetBacking.selector);
        core.claimDevIncome(address(sibling));
        assertEq(_claimState(), beforeClaim);

        paired.mint(address(core), 1 ether);
        assertEq(core.claimDevIncome(address(sibling)), 10 ether);
        assertEq(core.accounting(address(token)).devClaimable, 10 ether);
        assertEq(core.accounting(address(sibling)).buybackBudget, 100 ether);
        assertEq(core.pairedAssetLiability(address(paired)), 140 ether);
        assertEq(paired.balanceOf(address(core)), 140 ether);
    }

    function test_frozenAssetRejectsEveryPayoutUntilUnfrozen() external {
        paired.configure(true, false, 0);
        _assertEveryPayoutReverts(ICookCore.AssetTransferFailed.selector);
        paired.configure(false, false, 0);
        _claimAll(token);
    }

    function test_falseTransferReturnRollsBackEveryPayoutThenAllowsRetry() external {
        paired.configure(false, true, 0);
        _assertEveryPayoutReverts(ICookCore.AssetTransferFailed.selector);
        paired.configure(false, false, 0);
        _claimAll(token);
    }

    function test_successfulTransferThatImpairsBackingRollsBackEveryPayout() external {
        paired.configure(false, false, 1 ether);
        _assertEveryPayoutReverts(ICookCore.InsufficientAssetBacking.selector);
        paired.configure(false, false, 0);
        _claimAll(token);
    }

    function test_payoutCanUseSurplusWithoutRejectingRemainingBacking() external {
        paired.mint(address(core), 1 ether);
        paired.configure(false, false, 1 ether);
        _claim(1, token);
        assertEq(paired.balanceOf(DEV), 10 ether);
        assertEq(paired.balanceOf(address(core)), 130 ether);
        assertEq(core.pairedAssetLiability(address(paired)), 130 ether);
    }

    function test_otherAssetPayoutsRemainAvailableDuringSharedAssetShortfall() external {
        MockSPCX healthy = new MockSPCX("Healthy SPCX", "hSPCX", 18);
        CookToken healthyToken = _market(address(healthy), "HEALTHY");
        healthy.mint(address(core), 40 ether);
        _creditAll(healthyToken);
        vm.warp(START + 14_400);
        paired.seize(address(core), 1 ether);
        paired.configure(true, false, 0);
        bytes32 impairedBefore = _claimState();
        _claimAll(healthyToken);
        assertEq(_claimState(), impairedBefore);
        assertEq(healthy.balanceOf(ALICE), 10 ether);
        assertEq(healthy.balanceOf(DEV), 10 ether);
        assertEq(healthy.balanceOf(tradeFeeRecipient), 10 ether);
        assertEq(healthy.balanceOf(CREATOR), 10 ether);
        assertEq(core.pairedAssetLiability(address(healthy)), 0);
    }

    function test_creatorMemeOnlyClaimIgnoresFrozenAndUnbackedPairedAsset() external {
        _claim(3, token);
        token.transfer(address(core), 1 ether);
        core.creditCreator(address(token), 0, 1 ether);
        paired.seize(address(core), 1 ether);
        paired.configure(true, false, 0);
        uint256 liabilityBefore = core.pairedAssetLiability(address(paired));
        uint256 pairedBefore = paired.balanceOf(address(core));
        vm.prank(CREATOR);
        (uint256 paidPaired, uint256 paidMeme) = core.claimCreatorIncome(address(token));
        assertEq(paidPaired, 0);
        assertEq(paidMeme, 1 ether);
        assertEq(token.balanceOf(CREATOR), 2 ether);
        assertEq(core.pairedAssetLiability(address(paired)), liabilityBefore);
        assertEq(paired.balanceOf(address(core)), pairedBefore);
        (uint256 pendingPaired, uint256 pendingMeme) = core.creatorClaimable(address(token));
        assertEq(pendingPaired, 0);
        assertEq(pendingMeme, 0);
    }

    function test_creatorMemeTransferFailureAlsoRollsBackThePairedPayment() external {
        bytes32 beforeClaim = _claimState();
        vm.mockCall(
            address(token), abi.encodeCall(token.transfer, (CREATOR, 1 ether)), abi.encode(false)
        );
        vm.prank(CREATOR);
        vm.expectRevert(ICookCore.AssetTransferFailed.selector);
        core.claimCreatorIncome(address(token));
        assertEq(_claimState(), beforeClaim);
        vm.clearMockedCalls();
        _claim(3, token);
        assertEq(paired.balanceOf(CREATOR), 10 ether);
        assertEq(token.balanceOf(CREATOR), 1 ether);
    }

    function _assertEveryPayoutReverts(bytes4 errorSelector) private {
        bytes32 beforeClaim = _claimState();
        assertEq(core.pendingHolderDividends(address(token), ALICE), 10 ether);
        for (uint8 kind; kind < 4; ++kind) {
            if (kind == 0) vm.prank(ALICE);
            else if (kind == 3) vm.prank(CREATOR);
            vm.expectRevert(errorSelector);
            _claimWithoutPrank(kind, token);
            assertEq(_claimState(), beforeClaim);
        }
    }

    function _claim(uint8 kind, CookToken marketToken) private {
        if (kind == 0) vm.prank(ALICE);
        else if (kind == 3) vm.prank(CREATOR);
        _claimWithoutPrank(kind, marketToken);
    }

    function _claimWithoutPrank(uint8 kind, CookToken marketToken) private {
        if (kind == 0) marketToken.claimDividends();
        else if (kind == 1) core.claimDevIncome(address(marketToken));
        else if (kind == 2) core.claimPlatformTradeFees(address(marketToken));
        else core.claimCreatorIncome(address(marketToken));
    }

    function _claimAll(CookToken marketToken) private {
        for (uint8 kind; kind < 4; ++kind) {
            _claim(kind, marketToken);
        }
        ICookCore.AccountingView memory accounting = core.accounting(address(marketToken));
        assertEq(accounting.devClaimable, 0);
        assertEq(accounting.platformClaimable, 0);
        assertEq(core.pendingHolderDividends(address(marketToken), ALICE), 0);
        (uint256 pendingPaired, uint256 pendingMeme) = core.creatorClaimable(address(marketToken));
        assertEq(pendingPaired, 0);
        assertEq(pendingMeme, 0);
        assertEq(marketToken.balanceOf(CREATOR), 1 ether);
        assertEq(core.accounting(address(sibling)).buybackBudget, 100 ether);
        address asset = core.market(address(marketToken)).pairedAsset;
        assertEq(core.pairedAssetLiability(asset), asset == address(paired) ? 100 ether : 0);
        assertEq(MockSPCX(asset).balanceOf(ALICE), 10 ether);
        assertEq(MockSPCX(asset).balanceOf(DEV), 10 ether);
        assertEq(MockSPCX(asset).balanceOf(tradeFeeRecipient), 10 ether);
        assertEq(MockSPCX(asset).balanceOf(CREATOR), 10 ether);
    }

    function _claimState() private view returns (bytes32) {
        (uint256 checkpoint, uint128 claimable, uint120 remainder) = token.holderState(ALICE);
        (uint256 creatorPaired, uint256 creatorMeme) = core.creatorClaimable(address(token));
        return keccak256(
            abi.encode(
                core.payoutStateHash(address(token)),
                core.payoutStateHash(address(sibling)),
                core.pairedAssetLiability(address(paired)),
                creatorPaired,
                creatorMeme,
                checkpoint,
                claimable,
                remainder,
                token.dividendIndex(),
                token.holderNumeratorRemainder(),
                token.holderScaledReserve(),
                token.balanceOf(address(core)),
                token.balanceOf(CREATOR),
                paired.balanceOf(address(core)),
                paired.balanceOf(ALICE),
                paired.balanceOf(DEV),
                paired.balanceOf(tradeFeeRecipient),
                paired.balanceOf(CREATOR),
                paired.totalSupply()
            )
        );
    }

    function _creditAll(CookToken marketToken) private {
        marketToken.transfer(ALICE, 100 ether);
        marketToken.transfer(address(core), 1 ether);
        core.credit(address(marketToken), CookTypes.Purpose.Holder, 10 ether);
        core.credit(address(marketToken), CookTypes.Purpose.Dev, 10 ether);
        core.credit(address(marketToken), CookTypes.Purpose.Platform, 10 ether);
        core.creditCreator(address(marketToken), 10 ether, 1 ether);
    }

    function _market(address asset, string memory symbol) private returns (CookToken marketToken) {
        marketToken = new CookToken(symbol, symbol, 21_000_000 ether, address(core), MANAGER);
        bytes32 poolId = core.computePoolId(address(marketToken), asset);
        core.registerMarket(
            ICookCore.RegisterMarketParams({
                token: address(marketToken),
                pairedAsset: asset,
                creator: CREATOR,
                devRecipient: DEV,
                poolId: poolId,
                tradeFeeBps: 200,
                holderWeight: 30,
                buybackWeight: 20,
                devWeight: 10,
                launchTickLower: -120,
                launchTickUpper: 120,
                launchPositionSalt: keccak256(abi.encode(poolId))
            })
        );
    }
}
