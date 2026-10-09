// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { CookTypes } from "../../src/types/CookTypes.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookCoreCreditHarness is CookCore {
    constructor(address factory_, address poolManager_)
        CookCore(factory_, poolManager_, address(0xE))
    { }

    function credit(address token, CookTypes.Purpose purpose, uint128 amount) external {
        CookTypes.MarketState storage market_ = _requireMarket(token);
        uint256 nextLiability = pairedAssetLiability[market_.pairedAsset].value + amount;
        if (MockSPCX(market_.pairedAsset).balanceOf(address(this)) < nextLiability) {
            revert InsufficientAssetBacking();
        }
        CookTypes.AccountingState storage state = _accounting[token];
        if (purpose == CookTypes.Purpose.Platform) {
            state.ledger.platform = CookRewardMath.addAccountedIncome(state.ledger.platform, amount);
        } else if (purpose == CookTypes.Purpose.Holder) {
            state.holderStream.currentCollected =
                CookRewardMath.addAccountedIncome(state.holderStream.currentCollected, amount);
        } else if (purpose == CookTypes.Purpose.Buyback) {
            state.ledger.buyback = CookRewardMath.addAccountedIncome(state.ledger.buyback, amount);
        } else {
            state.ledger.dev = CookRewardMath.addAccountedIncome(state.ledger.dev, amount);
        }
        pairedAssetLiability[market_.pairedAsset].value = nextLiability;
    }

    function creditVestedHolder(address token, uint128 amount) external {
        CookTypes.MarketState storage market_ = _requireMarket(token);
        uint256 nextLiability = pairedAssetLiability[market_.pairedAsset].value + amount;
        if (MockSPCX(market_.pairedAsset).balanceOf(address(this)) < nextLiability) {
            revert InsufficientAssetBacking();
        }
        _accounting[token].ledger.holder =
            CookRewardMath.addAccountedIncome(_accounting[token].ledger.holder, amount);
        pairedAssetLiability[market_.pairedAsset].value = nextLiability;
    }

    function setHolderSupplyBaseline(address token, uint96 supplyBaseline) external {
        _requireMarket(token);
        _accounting[token].holderStream.supplyBaseline = supplyBaseline;
    }

    function registeredToken(bytes32 poolId) external view returns (address) {
        return tokenForPool[poolId];
    }
}

contract CookCoreExecutionHarness is CookCore {
    constructor(address factory_, address poolManager_)
        CookCore(factory_, poolManager_, address(0xE))
    { }

    function enterAndRequire(address token, CookTypes.ExecutionState state)
        external
        returns (address)
    {
        _enterExecution(token, state);
        return _requirePoolManagerCallback(state);
    }
}

contract ReentrantPairedAsset is MockSPCX {
    address public target;
    address public marketToken;
    bool public attack;
    bool public reentryBlocked;
    bytes4 public revertSelector;

    constructor() MockSPCX("Reentrant SPCX", "rSPCX", 18) { }

    function configure(address target_, address marketToken_) external {
        target = target_;
        marketToken = marketToken_;
        attack = true;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (attack) {
            attack = false;
            (bool success, bytes memory result) =
                target.call(abi.encodeCall(ICookCore.claimDevIncome, (marketToken)));
            reentryBlocked = !success;
            if (result.length >= 4) {
                revertSelector = bytes4(result);
            }
        }
        return super.transfer(to, amount);
    }
}

contract CallbackPairedAsset is MockSPCX {
    address private feeFactory;
    address private target;
    address private marketToken;
    address private nextRecipient;
    bool private rejectPayment;
    bytes4 public reentryError;

    constructor() MockSPCX("Callback SPCX", "cbSPCX", 18) { }

    function configure(address factory_, address core_, address token_, address next_, bool reject_)
        external
    {
        feeFactory = factory_;
        target = core_;
        marketToken = token_;
        nextRecipient = next_;
        rejectPayment = reject_;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (rejectPayment) return false;
        (bool success, bytes memory result) =
            target.call(abi.encodeCall(ICookCore.claimPlatformTradeFees, (marketToken)));
        require(!success, "REENTRY_SUCCEEDED");
        if (result.length >= 4) reentryError = bytes4(result);
        if (nextRecipient != address(0)) {
            ICookFactory(feeFactory).setTradeFeeRecipient(nextRecipient);
        }
        return super.transfer(to, amount);
    }
}

contract CookCoreBaseTest is Test {
    address public tradeFeeRecipient = address(0xCAFE);
    address internal constant POOL_MANAGER = address(0xBEEF);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant DEV = address(0xD00D);
    address internal constant ALICE = address(0xA11CE);

    CookCoreCreditHarness internal core;
    MockSPCX internal paired;
    CookToken internal token;

    function setTradeFeeRecipient(address nextRecipient) external {
        require(msg.sender == tradeFeeRecipient, "UNAUTHORIZED");
        tradeFeeRecipient = nextRecipient;
    }

    function setUp() external {
        core = new CookCoreCreditHarness(address(this), POOL_MANAGER);
        paired = new MockSPCX("SPCX", "SPCX", 18);
        token = new CookToken("Market One", "ONE", 21_000_000 ether, address(core), POOL_MANAGER);
        core.registerMarket(_params(address(token), address(paired), DEV));
    }

    function test_registrationFixesIdentityWeightsAndDistinctDevRecipient() external view {
        ICookCore.MarketView memory result = core.market(address(token));
        assertEq(result.pairedAsset, address(paired));
        assertEq(result.devRecipient, DEV);
        assertEq(result.poolId, core.computePoolId(address(token), address(paired)));
        assertEq(result.tradeFeeBps, 200);
        assertEq(result.holderWeight, 30);
        assertEq(result.buybackWeight, 20);
        assertEq(result.devWeight, 10);
        assertEq(result.memeIsToken0, address(token) < address(paired));
        assertEq(core.registeredToken(result.poolId), address(token));
    }

    function test_registrationAuthorizationAndUniquenessFailClosed() external {
        CookToken tokenTwo =
            new CookToken("Market Two", "TWO", 21_000_000 ether, address(core), POOL_MANAGER);
        ICookCore.RegisterMarketParams memory second =
            _params(address(tokenTwo), address(paired), DEV);

        vm.prank(ALICE);
        vm.expectRevert(ICookCore.UnauthorizedFactory.selector);
        core.registerMarket(second);

        ICookCore.RegisterMarketParams memory duplicate =
            _params(address(token), address(paired), DEV);
        vm.expectRevert(ICookCore.MarketAlreadyRegistered.selector);
        core.registerMarket(duplicate);

        second.poolId = bytes32(uint256(1));
        vm.expectRevert(ICookCore.InvalidMarketConfiguration.selector);
        core.registerMarket(second);
    }

    function test_malformedRegistrationFailsClosed() external {
        CookToken tokenTwo =
            new CookToken("Market Two", "TWO", 21_000_000 ether, address(core), POOL_MANAGER);
        ICookCore.RegisterMarketParams memory second =
            _params(address(tokenTwo), address(paired), address(0));
        vm.expectRevert(ICookCore.InvalidMarketConfiguration.selector);
        core.registerMarket(second);

        CookToken wrongManagerToken = new CookToken(
            "Wrong Manager", "WRONG", 21_000_000 ether, address(core), address(0xBAD)
        );
        ICookCore.RegisterMarketParams memory wrongManager =
            _params(address(wrongManagerToken), address(paired), DEV);
        vm.expectRevert(ICookCore.InvalidMarketConfiguration.selector);
        core.registerMarket(wrongManager);
    }

    function test_devAndPlatformPaymentsIgnoreCaller() external {
        paired.mint(address(core), 50 ether);
        core.credit(address(token), CookTypes.Purpose.Dev, 30 ether);
        core.credit(address(token), CookTypes.Purpose.Platform, 20 ether);

        vm.prank(ALICE);
        assertEq(core.claimDevIncome(address(token)), 30 ether);
        vm.prank(ALICE);
        assertEq(core.claimPlatformTradeFees(address(token)), 20 ether);

        assertEq(paired.balanceOf(DEV), 30 ether);
        assertEq(paired.balanceOf(PLATFORM), 20 ether);
        assertEq(paired.balanceOf(ALICE), 0);
        assertEq(core.pairedAssetLiability(address(paired)), 0);
    }

    function test_purposeCreditCannotCreateAnUnbackedLiability() external {
        vm.expectRevert(ICookCore.InsufficientAssetBacking.selector);
        core.credit(address(token), CookTypes.Purpose.Dev, 1);
    }

    function test_samePairedAssetMarketsKeepIndependentPurposeBalances() external {
        CookToken tokenTwo =
            new CookToken("Market Two", "TWO", 21_000_000 ether, address(core), POOL_MANAGER);
        address secondDev = address(0xD022);
        core.registerMarket(_params(address(tokenTwo), address(paired), secondDev));
        paired.mint(address(core), 18 ether);
        core.credit(address(token), CookTypes.Purpose.Dev, 7 ether);
        core.credit(address(tokenTwo), CookTypes.Purpose.Dev, 11 ether);

        core.claimDevIncome(address(token));
        assertEq(paired.balanceOf(DEV), 7 ether);
        assertEq(paired.balanceOf(secondDev), 0);
        assertEq(core.accounting(address(tokenTwo)).devClaimable, 11 ether);
        assertEq(core.pairedAssetLiability(address(paired)), 11 ether);
    }

    function test_counterfeitTokenCallbackIsRejected() external {
        vm.prank(ALICE);
        vm.expectRevert(ICookCore.UnauthorizedCallback.selector);
        core.onTokenBalanceChange(0, 0);
        vm.prank(ALICE);
        vm.expectRevert(ICookCore.UnauthorizedCallback.selector);
        core.onHolderRemainderRecycled(1);
    }

    function test_recycledHolderRemainderWithNoEligibleSupplyMovesToBuyback() external {
        paired.mint(address(core), 1);
        core.creditVestedHolder(address(token), 1);

        vm.prank(address(token));
        core.onHolderRemainderRecycled(1);

        ICookCore.AccountingView memory result = core.accounting(address(token));
        assertEq(result.holderCollecting, 0);
        assertEq(result.buybackBudget, 1);
        assertEq(core.pairedAssetLiability(address(paired)), 1);
    }

    function test_recycledHolderRemainderAfterSameTimestampCollapseMovesToBuyback() external {
        token.transfer(ALICE, 10_000);
        paired.mint(address(core), 2);
        core.credit(address(token), CookTypes.Purpose.Holder, 1);
        core.setHolderSupplyBaseline(address(token), 10_000);

        vm.prank(address(token));
        core.onTokenBalanceChange(10_000, 99);
        core.creditVestedHolder(address(token), 1);
        vm.prank(address(token));
        core.onHolderRemainderRecycled(1);

        ICookCore.AccountingView memory result = core.accounting(address(token));
        assertEq(result.holderCollecting, 0);
        assertEq(result.buybackBudget, 2);
        assertEq(core.pairedAssetLiability(address(paired)), 2);
    }

    function test_executionMarkerBindsPoolManagerAndExpectedState() external {
        CookCoreExecutionHarness executionCore =
            new CookCoreExecutionHarness(address(this), POOL_MANAGER);
        CookToken executionToken = new CookToken(
            "Execution Market", "EXEC", 21_000_000 ether, address(executionCore), POOL_MANAGER
        );
        executionCore.registerMarket(
            _paramsForCore(executionCore, address(executionToken), address(paired), DEV)
        );

        vm.expectRevert(ICookCore.UnauthorizedCallback.selector);
        executionCore.enterAndRequire(address(executionToken), CookTypes.ExecutionState.UserSwap);
        vm.prank(POOL_MANAGER);
        assertEq(
            executionCore.enterAndRequire(
                address(executionToken), CookTypes.ExecutionState.UserSwap
            ),
            address(executionToken)
        );
    }

    function test_pairedAssetReentryCannotClaimTwice() external {
        ReentrantPairedAsset reentrant = new ReentrantPairedAsset();
        CookToken reentrantToken =
            new CookToken("Reentrant Market", "RE", 21_000_000 ether, address(core), POOL_MANAGER);
        core.registerMarket(_params(address(reentrantToken), address(reentrant), DEV));
        reentrant.mint(address(core), 10 ether);
        core.credit(address(reentrantToken), CookTypes.Purpose.Dev, 10 ether);
        reentrant.configure(address(core), address(reentrantToken));

        assertEq(core.claimDevIncome(address(reentrantToken)), 10 ether);
        assertTrue(reentrant.reentryBlocked());
        assertEq(reentrant.revertSelector(), ICookCore.ReentrantCall.selector);
        assertEq(reentrant.balanceOf(DEV), 10 ether);
    }

    function test_tradeFeePaymentSnapshotsRecipientDuringTokenCallback() external {
        CallbackPairedAsset callbackAsset = new CallbackPairedAsset();
        CookToken callbackToken =
            new CookToken("Callback Market", "CALL", 21_000_000 ether, address(core), POOL_MANAGER);
        core.registerMarket(_params(address(callbackToken), address(callbackAsset), DEV));
        callbackAsset.mint(address(core), 10 ether);
        core.credit(address(callbackToken), CookTypes.Purpose.Platform, 10 ether);
        tradeFeeRecipient = address(callbackAsset);
        callbackAsset.configure(address(this), address(core), address(callbackToken), ALICE, false);
        vm.expectEmit(true, true, false, true, address(core));
        emit ICookCore.PairedIncomeClaimed(
            address(callbackToken),
            address(callbackAsset),
            uint8(CookTypes.Purpose.Platform),
            10 ether
        );
        assertEq(core.claimPlatformTradeFees(address(callbackToken)), 10 ether);
        assertEq(tradeFeeRecipient, ALICE);
        assertEq(callbackAsset.balanceOf(address(callbackAsset)), 10 ether);
        assertEq(callbackAsset.balanceOf(ALICE), 0);
        assertEq(callbackAsset.reentryError(), ICookCore.ReentrantCall.selector);
        assertEq(core.accounting(address(callbackToken)).platformClaimable, 0);
        assertEq(core.pairedAssetLiability(address(callbackAsset)), 0);
    }

    function test_failedTradeFeePaymentRestoresLedgerAndLiability() external {
        CallbackPairedAsset callbackAsset = new CallbackPairedAsset();
        CookToken callbackToken = new CookToken(
            "Failed Payment Market", "FAIL", 21_000_000 ether, address(core), POOL_MANAGER
        );
        core.registerMarket(_params(address(callbackToken), address(callbackAsset), DEV));
        callbackAsset.mint(address(core), 10 ether);
        core.credit(address(callbackToken), CookTypes.Purpose.Platform, 10 ether);
        callbackAsset.configure(
            address(this), address(core), address(callbackToken), address(0), true
        );
        vm.expectRevert(ICookCore.AssetTransferFailed.selector);
        core.claimPlatformTradeFees(address(callbackToken));
        assertEq(core.accounting(address(callbackToken)).platformClaimable, 10 ether);
        assertEq(core.pairedAssetLiability(address(callbackAsset)), 10 ether);
        assertEq(callbackAsset.balanceOf(address(core)), 10 ether);
        callbackAsset.configure(
            address(this), address(core), address(callbackToken), address(0), false
        );
        assertEq(core.claimPlatformTradeFees(address(callbackToken)), 10 ether);
        assertEq(callbackAsset.balanceOf(PLATFORM), 10 ether);
        assertEq(core.pairedAssetLiability(address(callbackAsset)), 0);
    }

    function _params(address token_, address paired_, address dev_)
        private
        view
        returns (ICookCore.RegisterMarketParams memory params)
    {
        return _paramsForCore(core, token_, paired_, dev_);
    }

    function _paramsForCore(CookCore target, address token_, address paired_, address dev_)
        private
        view
        returns (ICookCore.RegisterMarketParams memory params)
    {
        bytes32 poolId_ = target.computePoolId(token_, paired_);
        params = ICookCore.RegisterMarketParams({
            token: token_,
            pairedAsset: paired_,
            creator: address(this),
            devRecipient: dev_,
            poolId: poolId_,
            tradeFeeBps: 200,
            holderWeight: 30,
            buybackWeight: 20,
            devWeight: 10,
            launchTickLower: -120,
            launchTickUpper: 120,
            launchPositionSalt: keccak256(abi.encode(poolId_))
        });
    }
}
