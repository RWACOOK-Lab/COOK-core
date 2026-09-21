// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { CookBuybackMath } from "../../src/libraries/CookBuybackMath.sol";
import { CookFeeMath } from "../../src/libraries/CookFeeMath.sol";
import { CookIssuanceMath } from "../../src/libraries/CookIssuanceMath.sol";
import { CookMath } from "../../src/libraries/CookMath.sol";
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { CookTypes } from "../../src/types/CookTypes.sol";

contract CookProductionMathHarness {
    CookTypes.HourlyStream internal lpStream;
    CookTypes.PurposeLedger internal ledger;

    function preview(CookTypes.LaunchParameters calldata params)
        external
        pure
        returns (CookTypes.LaunchQuote memory)
    {
        return CookIssuanceMath.preview(params);
    }

    function maximumPoolInput(uint256 gross, uint16 feeBps) external pure returns (uint256) {
        return CookFeeMath.maximumPoolInput(gross, feeBps);
    }

    function settleBuy(uint256 gross, uint256 actual, uint16 feeBps)
        external
        pure
        returns (CookFeeMath.BuyResult memory)
    {
        return CookFeeMath.settleBuy(gross, actual, feeBps);
    }

    function settleSell(uint256 output, uint16 feeBps) external pure returns (uint256, uint256) {
        return CookFeeMath.settleSell(output, feeBps);
    }

    function tradeSplit(uint256 total, uint8 holder, uint8 buyback, uint8 dev)
        external
        pure
        returns (CookTypes.PurposeAmounts memory)
    {
        return CookRewardMath.tradeEntitlements(total, holder, buyback, dev);
    }

    function launchSplit(uint256 total, uint8 holder, uint8 buyback, uint8 dev)
        external
        pure
        returns (CookTypes.PurposeAmounts memory)
    {
        return CookRewardMath.launchEntitlements(total, holder, buyback, dev);
    }

    function addIncome(uint128 current, uint128 amount) external pure returns (uint128) {
        return CookRewardMath.addAccountedIncome(current, amount);
    }

    function vested(uint256 amount, uint256 start, uint256 timestamp)
        external
        pure
        returns (uint256)
    {
        return CookRewardMath.vested(amount, start, timestamp);
    }

    function distribute(uint256 reward, uint256 supply, uint256 remainder)
        external
        pure
        returns (uint256, uint256)
    {
        return CookRewardMath.distribute(reward, supply, remainder);
    }

    function accrue(uint256 balance, uint256 delta, uint256 remainder)
        external
        pure
        returns (uint256, uint256)
    {
        return CookRewardMath.accrue(balance, delta, remainder);
    }

    function buybackBounds(uint256 budget) external pure returns (uint256, uint256) {
        return CookBuybackMath.spendBounds(budget);
    }

    function buybackLimit(uint160 twap, uint160 start, bool memeIsToken0)
        external
        pure
        returns (uint160)
    {
        return CookBuybackMath.exactSqrtPriceLimit(twap, start, memeIsToken0);
    }

    function minimumBuybackOutput(uint256 spent, uint160 limit, bool memeIsToken0)
        external
        pure
        returns (uint256)
    {
        return CookBuybackMath.minimumMemeOutput(spent, limit, memeIsToken0);
    }

    function sqrt(uint256 value) external pure returns (uint256) {
        return CookMath.sqrt(value);
    }

    function configureLpStream(uint40 currentStart, uint128 collected) external {
        lpStream.currentStart = currentStart;
        lpStream.lastUpdate = currentStart;
        lpStream.currentCollected = collected;
    }

    function advanceLp(uint40 timestamp, uint128 activeLiquidity)
        external
        returns (uint128 donateAmount)
    {
        return CookRewardMath.advanceLp(lpStream, ledger, timestamp, activeLiquidity);
    }

    function recoverLp(uint128 activeLiquidity) external {
        CookRewardMath.rescheduleLp(lpStream, activeLiquidity);
    }

    function lpState()
        external
        view
        returns (uint128 collecting, uint128 releasing, uint128 reserve, uint128 ready)
    {
        return (
            lpStream.currentCollected,
            lpStream.releasingAmount - lpStream.released,
            lpStream.rescheduleReserve,
            ledger.lp
        );
    }
}

contract CookProductionMathTest is Test {
    CookProductionMathHarness internal harness = new CookProductionMathHarness();

    function test_allFiftyFourLaunchVectorsMatchIndependentTicks() external view {
        uint256[3] memory supplies =
            [uint256(21_000_000 ether), 1_000_000_000 ether, 10_000_000_000 ether];
        uint256[3] memory fdvs = [uint256(10), 100, 10_000];
        uint8[3] memory decimals = [uint8(6), 8, 18];
        int24[9] memory tier21m = [
            int24(421_920), 375_840, 145_560, 398_880, 352_800, 122_580, 352_800, 306_780, 76_500
        ];
        int24[9] memory tier1b = [
            int24(460_560), 414_480, 184_200, 437_520, 391_440, 161_160, 391_440, 345_420, 115_140
        ];
        int24[9] memory tier10b = [
            int24(483_540), 437_520, 207_240, 460_560, 414_480, 184_200, 414_480, 368_460, 138_180
        ];

        for (uint256 tier; tier < supplies.length; ++tier) {
            for (uint256 fdvIndex; fdvIndex < fdvs.length; ++fdvIndex) {
                for (uint256 decimalIndex; decimalIndex < decimals.length; ++decimalIndex) {
                    uint256 vectorIndex = fdvIndex * decimals.length + decimalIndex;
                    int24 expected = tier == 0
                        ? tier21m[vectorIndex]
                        : tier == 1 ? tier1b[vectorIndex] : tier10b[vectorIndex];
                    uint256 rawFdv = fdvs[fdvIndex] * 10 ** decimals[decimalIndex];
                    _assertLaunch(supplies[tier], rawFdv, decimals[decimalIndex], true, -expected);
                    _assertLaunch(supplies[tier], rawFdv, decimals[decimalIndex], false, expected);
                }
            }
        }
    }

    function test_launchInputDomainFailsClosed() external {
        CookTypes.LaunchParameters memory params = _launchParams(21_000_000 ether, 100e18, 18, true);
        params.initialSupply = 22_000_000 ether;
        vm.expectRevert(CookIssuanceMath.InvalidSupplyTier.selector);
        harness.preview(params);

        params = _launchParams(21_000_000 ether, 100e18, 12, true);
        vm.expectRevert(CookIssuanceMath.InvalidPairedDecimals.selector);
        harness.preview(params);

        params = _launchParams(21_000_000 ether, 9e18, 18, true);
        vm.expectRevert(CookIssuanceMath.InvalidInitialFdv.selector);
        harness.preview(params);

        params = _launchParams(21_000_000 ether, 100e18, 18, true);
        params.maximumTail = 0;
        vm.expectRevert(CookIssuanceMath.InitializationTailTooLarge.selector);
        harness.preview(params);
    }

    function test_feeCounterexamplesAndSellRoundingMatchReferenceModel() external view {
        CookFeeMath.BuyResult memory partialResult = harness.settleBuy(100, 49, 200);
        assertEq(partialResult.poolInput, 49);
        assertEq(partialResult.fee, 1);
        assertEq(partialResult.spent, 50);
        assertEq(partialResult.unused, 50);

        assertEq(harness.maximumPoolInput(51, 200), 49);
        CookFeeMath.BuyResult memory full = harness.settleBuy(51, 49, 200);
        assertEq(full.fee, 2);
        assertEq(full.spent, 51);
        assertEq(full.unused, 0);

        (uint256 sellFee, uint256 net) = harness.settleSell(51, 200);
        assertEq(sellFee, 2);
        assertEq(net, 49);
    }

    function test_invalidFeeAndWeightsFailClosed() external {
        vm.expectRevert(CookFeeMath.InvalidTradeFee.selector);
        harness.maximumPoolInput(100, 250);

        vm.expectRevert(CookRewardMath.InvalidWeights.selector);
        harness.tradeSplit(100, 30, 20, 9);
        vm.expectRevert(CookRewardMath.InvalidWeights.selector);
        harness.launchSplit(100, 61, 0, 0);
        vm.expectRevert(CookRewardMath.InvalidWeights.selector);
        harness.tradeSplit(100, 0, 19, 41);
        vm.expectRevert(CookRewardMath.RewardRangeExceeded.selector);
        harness.tradeSplit(uint256(type(uint128).max) + 1, 30, 20, 10);
    }

    function testFuzz_feeConservation(uint96 gross, uint96 actualSeed, uint8 feeIndex)
        external
        view
    {
        uint16[3] memory fees = [uint16(100), 200, 300];
        uint16 feeBps = fees[feeIndex % fees.length];
        gross = uint96(bound(gross, 2, type(uint96).max));
        uint256 maximum = harness.maximumPoolInput(gross, feeBps);
        vm.assume(maximum != 0);
        uint256 actual = bound(actualSeed, 1, maximum);
        CookFeeMath.BuyResult memory result = harness.settleBuy(gross, actual, feeBps);
        assertEq(result.spent, result.poolInput + result.fee);
        assertEq(gross, result.spent + result.unused);
    }

    function test_cumulativeAndLaunchSplitsMatchReferenceModel() external view {
        CookTypes.PurposeAmounts memory nine = harness.tradeSplit(9, 30, 20, 10);
        assertEq(nine.lp, 2);
        assertEq(nine.platform, 0);
        assertEq(nine.holder, 2);
        assertEq(nine.buyback, 1);
        assertEq(nine.dev, 0);
        assertEq(nine.reserve, 4);

        CookTypes.PurposeAmounts memory ten = harness.tradeSplit(10, 30, 20, 10);
        assertEq(ten.lp, 3);
        assertEq(ten.platform, 1);
        assertEq(ten.holder, 3);
        assertEq(ten.buyback, 2);
        assertEq(ten.dev, 1);
        assertEq(ten.reserve, 0);

        CookTypes.PurposeAmounts memory launch = harness.launchSplit(60, 30, 20, 10);
        assertEq(launch.lp, 0);
        assertEq(launch.platform, 0);
        assertEq(launch.holder, 30);
        assertEq(launch.buyback, 20);
        assertEq(launch.dev, 10);
        assertEq(launch.reserve, 0);
    }

    function test_rewardRangeHourlyAndHolderPrecision() external {
        assertEq(harness.addIncome(type(uint128).max - 1, 1), type(uint128).max);
        vm.expectRevert(CookRewardMath.RewardRangeExceeded.selector);
        harness.addIncome(type(uint128).max, 1);

        assertEq(harness.vested(3_601, 7_200, 10_800), 0);
        assertEq(harness.vested(3_601, 7_200, 10_801), 1);
        assertEq(harness.vested(3_601, 7_200, 14_399), 3_599);
        assertEq(harness.vested(3_601, 7_200, 14_400), 3_601);

        (uint256 delta, uint256 globalRemainder) = harness.distribute(1, 3, 0);
        assertEq(delta, uint256(1e36) / 3);
        assertEq(globalRemainder, 1);
        (uint256 claimable, uint256 personalRemainder) = harness.accrue(1, delta, 0);
        assertEq(claimable, 0);
        assertEq(personalRemainder, delta);
    }

    function test_hourlyVestingBoundariesAcrossSmallAndMaximumBudgets() external view {
        uint256 collectedStart = 7_200;
        uint256 releaseStart = collectedStart + 3_600;
        uint256[5] memory budgets = [uint256(1), 60, 3_599, 3_600, 3_601];

        for (uint256 i; i < budgets.length; i++) {
            uint256 budget = budgets[i];
            assertEq(harness.vested(budget, collectedStart, releaseStart), 0);
            assertEq(
                harness.vested(budget, collectedStart, releaseStart + 3_599), budget * 3_599 / 3_600
            );
            assertEq(harness.vested(budget, collectedStart, releaseStart + 3_600), budget);
            assertEq(harness.vested(budget, collectedStart, releaseStart + 3_601), budget);
        }

        uint256 maximumBudget = type(uint128).max;
        assertEq(
            harness.vested(maximumBudget, collectedStart, releaseStart + 1_800), maximumBudget / 2
        );
    }

    function test_lpEmptyWindowReschedulesWithoutGivingRecoveryAnInstantReward() external {
        harness.configureLpStream(7_200, 3_600);
        assertEq(harness.advanceLp(14_400, 0), 0);
        (uint128 collecting, uint128 releasing, uint128 reserve, uint128 ready) = harness.lpState();
        assertEq(collecting, 0);
        assertEq(releasing, 0);
        assertEq(reserve, 3_600);
        assertEq(ready, 0);

        harness.recoverLp(1);
        (collecting, releasing, reserve, ready) = harness.lpState();
        assertEq(collecting, 3_600);
        assertEq(reserve, 0);
        assertEq(harness.advanceLp(18_000, 1), 0);
        assertEq(harness.advanceLp(19_800, 1), 1_800);
        (collecting, releasing, reserve, ready) = harness.lpState();
        assertEq(collecting, 0);
        assertEq(releasing, 1_800);
        assertEq(reserve, 0);
        assertEq(ready, 0);
    }

    function test_buybackBoundsAndExactLimitsMatchReferenceModel() external view {
        _assertBounds(0, 0, 0);
        _assertBounds(9, 0, 0);
        _assertBounds(10, 1, 1);
        _assertBounds(99, 1, 9);
        _assertBounds(100, 1, 10);
        _assertBounds(101, 1, 10);

        uint160 q96 = uint160(1 << 96);
        assertEq(harness.buybackLimit(q96, q96, true), 79_327_135_897_655_774_786_014_198_609);
        assertEq(harness.buybackLimit(q96, q96, false), 79_129_312_616_115_486_070_837_105_847);
    }

    function test_buybackMinimumOutputUsesRawLimitPriceForBothOrderings() external view {
        uint160 q96 = uint160(1 << 96);
        assertEq(harness.minimumBuybackOutput(1 ether, q96, true), 1 ether);
        assertEq(harness.minimumBuybackOutput(1 ether, q96, false), 1 ether);

        uint160 twiceQ96 = uint160(2 << 96);
        assertEq(harness.minimumBuybackOutput(1 ether, twiceQ96, true), 0.25 ether);
        assertEq(harness.minimumBuybackOutput(1 ether, twiceQ96, false), 4 ether);
    }

    function testFuzz_buybackMinimumOutputRoundsAgainstTheBuyer(
        uint128 pairedAmount,
        bool memeIsToken0
    ) external view {
        uint256 spent = bound(uint256(pairedAmount), 1, type(uint96).max);
        uint160 q96 = uint160(1 << 96);
        assertEq(harness.minimumBuybackOutput(spent, q96, memeIsToken0), spent);
    }

    function test_sqrtIsFloor() external view {
        uint256[7] memory values = [uint256(0), 1, 2, 3, 4, 10 ** 36, type(uint128).max];
        for (uint256 i; i < values.length; ++i) {
            uint256 root = harness.sqrt(values[i]);
            assertLe(root * root, values[i]);
            assertGt((root + 1) * (root + 1), values[i]);
        }
        assertEq(harness.sqrt(type(uint256).max), type(uint128).max);
    }

    function _assertLaunch(
        uint256 supply,
        uint256 rawFdv,
        uint8 pairedDecimals,
        bool memeIsToken0,
        int24 expectedTick
    ) private view {
        CookTypes.LaunchQuote memory quote = harness.preview(
            _launchParams(supply, rawFdv, pairedDecimals, memeIsToken0)
        );
        assertEq(quote.initialTick, expectedTick);
        assertEq(quote.initialSqrtPriceX96, TickMath.getSqrtPriceAtTick(expectedTick));
        assertGt(quote.liquidity, 0);
        assertEq(quote.pooledMeme + quote.burnedTail, supply);
        assertLe(quote.burnedTail, 1e12);
        uint256 difference = quote.actualInitialFdv > rawFdv
            ? quote.actualInitialFdv - rawFdv
            : rawFdv - quote.actualInitialFdv;
        assertLe(difference * 10_000, rawFdv * 31);
        if (memeIsToken0) {
            assertEq(quote.tickLower, expectedTick);
            assertEq(quote.tickUpper, TickMath.maxUsableTick(60));
        } else {
            assertEq(quote.tickLower, TickMath.minUsableTick(60));
            assertEq(quote.tickUpper, expectedTick);
        }
    }

    function _launchParams(uint256 supply, uint256 rawFdv, uint8 pairedDecimals, bool memeIsToken0)
        private
        pure
        returns (CookTypes.LaunchParameters memory params)
    {
        params = CookTypes.LaunchParameters({
            initialSupply: supply,
            initialFdv: rawFdv,
            pairedDecimals: pairedDecimals,
            memeIsToken0: memeIsToken0,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
    }

    function _assertBounds(uint256 budget, uint256 minimum, uint256 target) private view {
        (uint256 actualMinimum, uint256 actualTarget) = harness.buybackBounds(budget);
        assertEq(actualMinimum, minimum);
        assertEq(actualTarget, target);
    }
}
