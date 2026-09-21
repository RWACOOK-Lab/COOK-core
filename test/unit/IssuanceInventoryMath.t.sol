// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { Test } from "forge-std/Test.sol";
import { IssuanceInventoryMath } from "../../src/experiments/IssuanceInventoryMath.sol";

contract IssuanceInventoryHarness {
    function token0(uint256 minted, int24 tick)
        external
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        return IssuanceInventoryMath.token0Inventory(minted, tick, 60);
    }

    function token1(uint256 minted, int24 tick)
        external
        pure
        returns (uint128 liquidity, uint256 used, uint256 tail)
    {
        return IssuanceInventoryMath.token1Inventory(minted, tick, 60);
    }
}

contract IssuanceInventoryMathTest is Test {
    IssuanceInventoryHarness internal harness = new IssuanceInventoryHarness();

    function test_threeTiersBothOrderingsAtReferenceFdv() external view {
        _assertTier(21_000_000 ether, -122_580, 122_580);
        _assertTier(1_000_000_000 ether, -161_160, 161_160);
        _assertTier(10_000_000_000 ether, -184_200, 184_200);
    }

    function test_allFiftyFourBusinessVectorsRemainExecutable() external {
        int24[9] memory tier21m = [
            int24(421_920), 375_840, 145_560, 398_880, 352_800, 122_580, 352_800, 306_780, 76_500
        ];
        int24[9] memory tier1b = [
            int24(460_560), 414_480, 184_200, 437_520, 391_440, 161_160, 391_440, 345_420, 115_140
        ];
        int24[9] memory tier10b = [
            int24(483_540), 437_520, 207_240, 460_560, 414_480, 184_200, 414_480, 368_460, 138_180
        ];

        uint256 maximumTail = _checkSet(21_000_000 ether, tier21m);
        maximumTail = _max(maximumTail, _checkSet(1_000_000_000 ether, tier1b));
        maximumTail = _max(maximumTail, _checkSet(10_000_000_000 ether, tier10b));
        emit log_named_uint("maximum initialization tail (raw MEME)", maximumTail);
        assertLe(maximumTail, 1e12);
    }

    function _assertTier(uint256 supply, int24 token0Tick, int24 token1Tick) private view {
        _assertExecutable(supply, token0Tick, true);
        _assertExecutable(supply, token1Tick, false);
    }

    function _assertExecutable(uint256 supply, int24 tick, bool memeIsToken0) private view {
        uint128 liquidity;
        uint256 used;
        uint256 tail;
        if (memeIsToken0) (liquidity, used, tail) = harness.token0(supply, tick);
        else (liquidity, used, tail) = harness.token1(supply, tick);

        assertGt(liquidity, 0);
        assertEq(used + tail, supply);
        assertLt(tail, 1e12);
    }

    function _checkSet(uint256 supply, int24[9] memory absoluteTicks)
        private
        view
        returns (uint256 maximumTail)
    {
        for (uint256 i; i < absoluteTicks.length; i++) {
            (,, uint256 token0Tail) = harness.token0(supply, -absoluteTicks[i]);
            (,, uint256 token1Tail) = harness.token1(supply, absoluteTicks[i]);
            maximumTail = _max(maximumTail, _max(token0Tail, token1Tail));
        }
    }

    function _max(uint256 left, uint256 right) private pure returns (uint256) {
        return left > right ? left : right;
    }
}
