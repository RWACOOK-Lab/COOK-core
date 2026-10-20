// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Stove Instant Swap ABI; quantities use each token's raw integer units.
interface IStoveRouter {
    struct Quote {
        bytes32 quoteId;
        string ticker;
        uint16 exchange;
        bool isBuy;
        uint256 chainId;
        string amountType;
        uint256 amountIn;
        uint256 amountInUsed;
        uint256 amountOut;
        uint256 feeAmount;
        address stockToken;
        address assetToken;
        uint256 price;
        uint256 expiresAt;
    }

    function execute(Quote calldata quote, bytes calldata signature, address recipient)
        external
        returns (uint256 amountOut);

    function isQuoteUsed(bytes32 quoteId) external view returns (bool);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function getQuoteDigest(Quote calldata quote) external view returns (bytes32);
}
