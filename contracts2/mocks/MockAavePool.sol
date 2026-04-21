// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import '../interfaces/IAavePool.sol';

interface IERC20Mock {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function mint(address to, uint256 amount) external;
}

/// @notice Mock Aave Pool — just holds tokens, no interest
contract MockAavePool is IAavePool {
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
}
