// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @notice Aave V3 Pool interface (subset used by Softbands)
interface IAavePool {
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;
    function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf) external;
    function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) external returns (uint256);
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
    /// @notice Current variable-debt index, RAY-scaled (1e27); grows at the variable borrow rate.
    function getReserveNormalizedVariableDebt(address asset) external view returns (uint256);
    /// @notice Current liquidity (supply) index, RAY-scaled (1e27); grows at the supply rate.
    function getReserveNormalizedIncome(address asset) external view returns (uint256);
    /// @notice Reserve configuration bitmap. Bits 0-15 = LTV (basis points).
    function getConfiguration(address asset) external view returns (uint256);
}
