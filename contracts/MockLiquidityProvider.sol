// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import "./interfaces/ILiquidityProvider.sol";
import "./interfaces/IOracle.sol";

interface IERC20LP {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function mint(address to, uint256 amount) external;
}

/**
 * @title MockLiquidityProvider
 * @notice Mock AAVE-compatible liquidity provider for testing
 * @dev Mints tokens on demand (infinite liquidity)
 */
contract MockLiquidityProvider is ILiquidityProvider {
    IOracle public oracle;

    event Supply(address indexed asset, uint256 amount, address indexed onBehalfOf);
    event Borrow(address indexed asset, uint256 amount, address indexed onBehalfOf);
    event Repay(address indexed asset, uint256 amount, address indexed onBehalfOf);
    event Withdraw(address indexed asset, uint256 amount, address indexed to);

    constructor(address _oracle) {
        require(_oracle != address(0), "Invalid oracle address");
        oracle = IOracle(_oracle);
    }

    function supply(
        address asset,
        uint256 amount,
        address onBehalfOf,
        uint16 /* referralCode */
    ) external override {
        require(
            IERC20LP(asset).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        emit Supply(asset, amount, onBehalfOf);
    }

    function borrow(
        address asset,
        uint256 amount,
        uint256 /* interestRateMode */,
        uint16 /* referralCode */,
        address onBehalfOf
    ) external override {
        // Mint tokens if not enough balance (infinite liquidity for testing)
        uint256 balance = IERC20LP(asset).balanceOf(address(this));
        if (balance < amount) {
            IERC20LP(asset).mint(address(this), amount - balance);
        }
        require(IERC20LP(asset).transfer(onBehalfOf, amount), "Transfer failed");
        emit Borrow(asset, amount, onBehalfOf);
    }

    function repay(
        address asset,
        uint256 amount,
        uint256 /* interestRateMode */,
        address onBehalfOf
    ) external override returns (uint256) {
        require(
            IERC20LP(asset).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        emit Repay(asset, amount, onBehalfOf);
        return amount;
    }

    function withdraw(
        address asset,
        uint256 amount,
        address to
    ) external override returns (uint256) {
        require(IERC20LP(asset).transfer(to, amount), "Transfer failed");
        emit Withdraw(asset, amount, to);
        return amount;
    }
}
