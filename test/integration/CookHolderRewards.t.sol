// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { PoolManager } from "v4-core/src/PoolManager.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookHolderRewardsTest is Test {
    uint40 internal constant START = 7_200;
    address internal constant HOOK_ADDRESS = address(0x2fcc);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I06");

    PoolManager internal manager;
    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;

    function setUp() external {
        vm.warp(START);
        manager = new PoolManager(address(this));
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 1 ether);
        token = _createMarket();
        paired.mint(ALICE, 1_000 ether);
        address executor = core.swapExecutor();
        vm.prank(ALICE);
        paired.approve(executor, type(uint256).max);
    }

    function test_nextHourReleasesLinearlyAndPendingViewIncludesUncheckpointedTime() external {
        vm.warp(START + 1);
        uint256 budget = _buy(ALICE).cookFee * 30 / 100;
        uint256 pairedAfterBuy = paired.balanceOf(ALICE);
        assertEq(core.accounting(address(token)).holderCollecting, budget);

        vm.warp(START + 5_400);
        uint256 halfway = core.pendingHolderDividends(address(token), ALICE);
        assertApproxEqAbs(halfway, budget / 2, 1);
        assertEq(paired.balanceOf(ALICE), pairedAfterBuy);
        ICookCore.AccountingView memory beforeCheckpoint = core.accounting(address(token));
        assertEq(beforeCheckpoint.holderCollecting, budget);
        assertEq(beforeCheckpoint.holderReleasing, 0);

        vm.prank(ALICE);
        uint256 firstClaim = token.claimDividends();
        assertEq(firstClaim, halfway);
        ICookCore.AccountingView memory middle = core.accounting(address(token));
        assertEq(middle.holderCollecting, 0);
        assertEq(middle.holderReleasing, budget - budget / 2);

        vm.warp(START + 7_200);
        uint256 remaining = core.pendingHolderDividends(address(token), ALICE);
        vm.prank(ALICE);
        uint256 secondClaim = token.claimDividends();
        assertEq(secondClaim, remaining);
        assertApproxEqAbs(firstClaim + secondClaim, budget, 1);
        assertEq(core.pendingHolderDividends(address(token), ALICE), 0);
    }

    function test_fullTransferAtHalfwaySettlesOldHolderBeforeBalanceMoves() external {
        vm.warp(START + 1);
        uint256 budget = _buy(ALICE).cookFee * 30 / 100;
        uint256 pairedAfterBuy = paired.balanceOf(ALICE);

        vm.warp(START + 5_400);
        uint256 aliceTokens = token.balanceOf(ALICE);
        vm.prank(ALICE);
        token.transfer(BOB, aliceTokens);

        vm.warp(START + 7_200);
        uint256 alicePending = core.pendingHolderDividends(address(token), ALICE);
        uint256 bobPending = core.pendingHolderDividends(address(token), BOB);
        assertApproxEqAbs(alicePending, budget / 2, 1);
        assertApproxEqAbs(bobPending, budget / 2, 1);
        assertLe(alicePending + bobPending, budget);

        vm.prank(ALICE);
        token.claimDividends();
        vm.prank(BOB);
        token.claimDividends();
        assertApproxEqAbs(
            paired.balanceOf(ALICE) + paired.balanceOf(BOB), pairedAfterBuy + budget, 2
        );
        (,, uint120 aliceRemainder) = token.holderState(ALICE);
        (,, uint120 bobRemainder) = token.holderState(BOB);
        assertGt(uint256(aliceRemainder) + bobRemainder, 0);
    }

    function test_emptyHolderWindowMovesToBuybackAndCannotBeClaimedAfterRecovery() external {
        vm.warp(START + 1);
        uint256 firstFee = _buy(address(core)).cookFee;
        uint256 firstBudget = firstFee * 30 / 100;
        assertEq(token.eligibleSupply(), 0);

        vm.warp(START + 7_200);
        core.claimDevIncome(address(token));
        ICookCore.AccountingView memory empty = core.accounting(address(token));
        assertEq(empty.holderRescheduleReserve, 0);
        assertEq(empty.holderCollecting, 0);
        assertEq(empty.buybackBudget, firstFee * 20 / 100 + firstBudget);

        uint256 secondBudget = _buy(ALICE).cookFee * 30 / 100;
        ICookCore.AccountingView memory recovered = core.accounting(address(token));
        assertEq(recovered.holderRescheduleReserve, 0);
        assertEq(recovered.holderCollecting, secondBudget);
        assertEq(core.pendingHolderDividends(address(token), ALICE), 0);

        vm.warp(START + 14_400);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), ALICE), secondBudget, 1);
    }

    function test_lastHolderExitRedirectsUnvestedBudgetBeforeDustHolderCanEnter() external {
        vm.warp(START + 1);
        uint256 firstFee = _buy(ALICE).cookFee;
        uint256 firstBudget = firstFee * 30 / 100;
        uint256 buybackBeforeExit = core.accounting(address(token)).buybackBudget;

        uint256 aliceBalance = token.balanceOf(ALICE);
        vm.prank(ALICE);
        token.burn(aliceBalance);
        ICookCore.AccountingView memory afterExit = core.accounting(address(token));
        assertEq(token.eligibleSupply(), 0);
        assertEq(afterExit.holderCollecting, 0);
        assertEq(afterExit.holderReleasing, 0);
        assertEq(afterExit.buybackBudget, buybackBeforeExit + firstBudget);

        vm.warp(START + 2);
        uint256 secondBudget = _buy(BOB).cookFee * 30 / 100;
        vm.warp(START + 7_200);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), BOB), secondBudget, 1);
        assertLt(core.pendingHolderDividends(address(token), BOB), firstBudget + secondBudget);
    }

    function test_lastHolderExitKeepsEarnedHalfAndRedirectsOnlyUnvestedHalf() external {
        vm.warp(START + 1);
        uint256 firstFee = _buy(ALICE).cookFee;
        uint256 budget = firstFee * 30 / 100;
        uint256 buybackBeforeExit = core.accounting(address(token)).buybackBudget;

        vm.warp(START + 5_400);
        uint256 aliceBalance = token.balanceOf(ALICE);
        vm.prank(ALICE);
        token.burn(aliceBalance);

        uint256 earned = core.pendingHolderDividends(address(token), ALICE);
        ICookCore.AccountingView memory afterExit = core.accounting(address(token));
        assertApproxEqAbs(earned, budget / 2, 1);
        assertEq(afterExit.holderCollecting, 0);
        assertEq(afterExit.holderReleasing, 0);
        assertApproxEqAbs(afterExit.buybackBudget, buybackBeforeExit + budget / 2, 1);

        vm.prank(ALICE);
        uint256 claimed = token.claimDividends();
        assertEq(claimed, earned);
    }

    function test_remainingOnePercentCohortKeepsUnvestedBudget() external {
        vm.warp(START + 1);
        uint256 budget = _buy(ALICE).cookFee * 30 / 100;
        uint256 aliceBalance = token.balanceOf(ALICE);
        uint256 retained = (aliceBalance + 99) / 100;

        vm.prank(ALICE);
        token.transfer(BOB, retained);
        vm.prank(ALICE);
        token.burn(aliceBalance - retained);

        assertEq(token.eligibleSupply(), retained);
        assertGt(core.accounting(address(token)).holderCollecting, 0);
        vm.warp(START + 7_200);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), BOB), budget, 1);
    }

    function test_temporaryLargeHolderExitCannotClearExistingCohortBudget() external {
        vm.warp(START + 1);
        uint256 oldBudget = _buyAmount(ALICE, 0.01 ether).cookFee * 30 / 100;
        uint256 aliceBalance = token.balanceOf(ALICE);

        _buyAmount(BOB, 100 ether);
        assertGt(token.balanceOf(BOB), aliceBalance * 99);
        address executor = core.swapExecutor();
        vm.prank(BOB);
        token.approve(executor, type(uint256).max);
        _sellAll(BOB);

        assertEq(token.balanceOf(BOB), 0);
        assertEq(token.balanceOf(ALICE), aliceBalance);
        assertGe(core.accounting(address(token)).holderCollecting, oldBudget);
        vm.warp(START + 7_200);
        assertGe(core.pendingHolderDividends(address(token), ALICE), oldBudget);
    }

    function test_newIncomeDoesNotExtendEarlierReleaseWindow() external {
        vm.warp(START + 1);
        uint256 firstBudget = _buy(ALICE).cookFee * 30 / 100;

        vm.warp(START + 5_400);
        uint256 secondBudget = _buy(ALICE).cookFee * 30 / 100;

        vm.warp(START + 7_200);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), ALICE), firstBudget, 1);
        vm.prank(ALICE);
        uint256 firstClaim = token.claimDividends();
        assertApproxEqAbs(firstClaim, firstBudget, 1);

        vm.warp(START + 9_000);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), ALICE), secondBudget / 2, 1);
        vm.warp(START + 10_800);
        assertApproxEqAbs(core.pendingHolderDividends(address(token), ALICE), secondBudget, 1);
    }

    function test_monthsOfIdleAdvanceAndClaimInConstantGas() external {
        vm.warp(START + 1);
        uint256 budget = _buy(ALICE).cookFee * 30 / 100;
        vm.warp(START + uint40(180 days));

        vm.prank(ALICE);
        uint256 gasBefore = gasleft();
        uint256 claimed = token.claimDividends();
        uint256 gasUsed = gasBefore - gasleft();

        emit log_named_uint("holder claim after 180 days gas", gasUsed);
        assertApproxEqAbs(claimed, budget, 1);
        assertLe(gasUsed, 350_000);
    }

    function _buy(address recipient) private returns (ICookCore.SwapPreview memory result) {
        return _buyAmount(recipient, 1 ether);
    }

    function _buyAmount(address recipient, uint128 amount)
        private
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = address(paired) < address(token);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: amount,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: recipient,
            buyMeme: true
        });
        vm.prank(ALICE);
        result = core.exactInput(params);
    }

    function _sellAll(address seller) private returns (ICookCore.SwapPreview memory result) {
        bool zeroForOne = address(token) < address(paired);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: uint128(token.balanceOf(seller)),
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: seller,
            buyMeme: false
        });
        vm.prank(seller);
        result = core.exactInput(params);
    }

    function _createMarket() private returns (CookToken marketToken) {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: address(paired),
            name: "COOK Holder Market",
            symbol: "COOKH",
            initialSupply: 21_000_000 ether,
            initialFdv: 100 ether,
            tradeFeeBps: 200,
            holderWeight: 30,
            buybackWeight: 20,
            devWeight: 10,
            devRecipient: DEV,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
        vm.prank(CREATOR);
        (address tokenAddress,) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        marketToken = CookToken(tokenAddress);
    }

    function _deploySystem() private returns (CookCore deployedCore, CookFactory deployedFactory) {
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(HOOK_ADDRESS, manager);
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor));
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCore(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM
        );
    }
}
