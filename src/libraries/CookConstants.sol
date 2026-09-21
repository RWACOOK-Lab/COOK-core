// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Frozen V1 configuration shared by production modules.
library CookConstants {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant PERCENT_DENOMINATOR = 100;

    uint8 internal constant LP_WEIGHT = 30;
    uint8 internal constant PLATFORM_WEIGHT = 10;
    uint8 internal constant CONFIGURABLE_WEIGHT = 60;
    uint8 internal constant MIN_BUYBACK_WEIGHT = 20;

    uint16 internal constant FEE_ONE_PERCENT = 100;
    uint16 internal constant FEE_TWO_PERCENT = 200;
    uint16 internal constant FEE_THREE_PERCENT = 300;

    uint256 internal constant SUPPLY_21_MILLION = 21_000_000 ether;
    uint256 internal constant SUPPLY_1_BILLION = 1_000_000_000 ether;
    uint256 internal constant SUPPLY_10_BILLION = 10_000_000_000 ether;
    uint256 internal constant MAX_MEME_SUPPLY = SUPPLY_10_BILLION;

    uint256 internal constant MIN_INITIAL_FDV_WHOLE = 10;
    uint256 internal constant MAX_INITIAL_FDV_WHOLE = 10_000;
    int24 internal constant TICK_SPACING = 60;
    uint256 internal constant MAX_INITIAL_PRICE_DEVIATION_BPS = 31;
    uint256 internal constant MAX_INITIAL_TAIL = 1e12;

    uint256 internal constant HOUR = 3600;
    uint256 internal constant HOLDER_INDEX_SCALE = 1e36;
    uint16 internal constant HOLDER_MIN_RETAINED_SUPPLY_BPS = 100;
    uint16 internal constant OBSERVATION_CAPACITY = 2048;
    uint40 internal constant BUYBACK_WINDOW = 1800;
    uint40 internal constant BUYBACK_COOLDOWN = 300;
}
