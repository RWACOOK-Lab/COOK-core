// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ICookCore } from "../interfaces/ICookCore.sol";
import { ICookToken } from "../interfaces/ICookToken.sol";
import { CookConstants } from "./CookConstants.sol";
import { CookFeeMath } from "./CookFeeMath.sol";
import { CookRewardMath } from "./CookRewardMath.sol";

/// @notice Stateless registration validation shared by the Core market seam.
library CookMarketValidation {
    error InvalidMarketConfiguration();

    function validateRegistration(
        ICookCore.RegisterMarketParams calldata params,
        address core,
        address factory,
        address poolManager,
        bytes32 expectedPoolId
    ) public view {
        if (
            params.token == address(0) || params.pairedAsset == address(0)
                || params.creator == address(0) || params.devRecipient == address(0)
                || params.token == params.pairedAsset
                || params.launchTickLower >= params.launchTickUpper
                || params.launchTickLower % CookConstants.TICK_SPACING != 0
                || params.launchTickUpper % CookConstants.TICK_SPACING != 0
                || params.poolId != expectedPoolId
        ) revert InvalidMarketConfiguration();

        CookFeeMath.validateFee(params.tradeFeeBps);
        CookRewardMath.validateWeights(params.holderWeight, params.buybackWeight, params.devWeight);
        ICookToken token = ICookToken(params.token);
        if (
            token.core() != core || token.factory() != factory || token.poolManager() != poolManager
        ) revert InvalidMarketConfiguration();
    }
}
