// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface ICookToken {
    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);
    event DividendsClaimed(address indexed holder, uint256 amount);

    error UnauthorizedCore();
    error InvalidAddress();
    error InvalidSender();
    error InvalidReceiver();
    error InsufficientBalance();
    error InsufficientAllowance();
    error NothingToClaim();

    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external pure returns (uint8);
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
    function burn(uint256 amount) external;

    /// @dev Core may only burn MEME already owned by Core; this is not an allowance bypass.
    function burnFromCore(uint256 amount) external;

    /// @dev Records the caller's claim before Core transfers paired-asset proceeds.
    function claimDividends() external returns (uint256 amount);
    function pendingDividends(address holder) external view returns (uint256 amount);
    function core() external view returns (address);
    function factory() external view returns (address);
    function poolManager() external view returns (address);
    function initialSupply() external view returns (uint256);
    function DEAD() external view returns (address);
    function isHolderExcluded(address account) external view returns (bool);
    function eligibleSupply() external view returns (uint256);
    function dividendIndex() external view returns (uint256);
    function holderNumeratorRemainder() external view returns (uint96);
    function holderScaledReserve() external view returns (uint120);
    function holderState(address holder)
        external
        view
        returns (uint256 checkpoint, uint128 claimable, uint120 scaledRemainder);
}
