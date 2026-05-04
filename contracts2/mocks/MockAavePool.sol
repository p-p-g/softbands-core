// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import '../interfaces/IAavePool.sol';

interface IERC20Mock {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function mint(address to, uint256 amount) external;
}

/// @notice Mock Aave Pool — holds tokens. Indices default to RAY (no interest); admin can advance them.
contract MockAavePool is IAavePool {
    uint256 public constant RAY = 1e27;

    mapping(address => uint256) public liquidityIndexStored;
    mapping(address => uint256) public variableBorrowIndexStored;
    /// @dev Per-asset configuration bitmap. Bits 0-15 = LTV (bps).
    mapping(address => uint256) public configurationData;

    function supply(address asset, uint256 amount, address, uint16) external override {
        IERC20Mock(asset).transferFrom(msg.sender, address(this), amount);
    }

    function borrow(address asset, uint256 amount, uint256, uint16, address onBehalfOf) external override {
        uint256 bal = IERC20Mock(asset).balanceOf(address(this));
        if (bal < amount) {
            IERC20Mock(asset).mint(address(this), amount - bal);
        }
        IERC20Mock(asset).transfer(onBehalfOf, amount);
    }

    function repay(address asset, uint256 amount, uint256, address) external override returns (uint256) {
        IERC20Mock(asset).transferFrom(msg.sender, address(this), amount);
        return amount;
    }

    function withdraw(address asset, uint256 amount, address to) external override returns (uint256) {
        IERC20Mock(asset).transfer(to, amount);
        return amount;
    }

    function getReserveNormalizedIncome(address asset) external view override returns (uint256) {
        uint256 idx = liquidityIndexStored[asset];
        return idx == 0 ? RAY : idx;
    }

    function getReserveNormalizedVariableDebt(address asset) external view override returns (uint256) {
        uint256 idx = variableBorrowIndexStored[asset];
        return idx == 0 ? RAY : idx;
    }

    function getConfiguration(address asset) external view override returns (uint256) {
        return configurationData[asset];
    }

    /// @notice Test-only setter to simulate interest growth.
    function setIndex(address asset, bool isBorrow, uint256 newIndex) external {
        if (isBorrow) variableBorrowIndexStored[asset] = newIndex;
        else          liquidityIndexStored[asset] = newIndex;
    }

    /// @notice Test-only setter for the asset's LTV cap (basis points).
    function setLtv(address asset, uint16 ltvBps) external {
        configurationData[asset] = uint256(ltvBps);
    }
}
