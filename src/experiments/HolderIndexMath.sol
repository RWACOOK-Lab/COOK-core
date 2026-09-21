// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { FullMath } from "v4-core/src/libraries/FullMath.sol";

/// @notice P0 precision model. Amounts are paired-asset raw units and balances
/// are MEME raw units. Production state layout is intentionally not frozen here.
library HolderIndexMath {
    uint256 internal constant INDEX_SCALE = 1e36;
    uint256 internal constant MAX_ACCOUNTED_REWARDS = type(uint128).max;

    error NoEligibleSupply();
    error RewardRangeExceeded();

    function distribute(uint256 reward, uint256 eligibleSupply, uint256 numeratorRemainder)
        internal
        pure
        returns (uint256 indexDelta, uint256 nextRemainder)
    {
        if (eligibleSupply == 0) revert NoEligibleSupply();
        if (reward > MAX_ACCOUNTED_REWARDS) revert RewardRangeExceeded();
        uint256 scaled = reward * INDEX_SCALE + numeratorRemainder;
        indexDelta = scaled / eligibleSupply;
        nextRemainder = scaled % eligibleSupply;
    }

    function accrue(uint256 balance, uint256 indexDelta, uint256 personalScaledRemainder)
        internal
        pure
        returns (uint256 claimable, uint256 nextPersonalScaledRemainder)
    {
        uint256 scaledEarned =
            FullMath.mulDiv(balance, indexDelta, 1) + personalScaledRemainder;
        claimable = scaledEarned / INDEX_SCALE;
        nextPersonalScaledRemainder = scaledEarned % INDEX_SCALE;
    }
}

