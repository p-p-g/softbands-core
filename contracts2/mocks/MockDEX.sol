// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

interface IMockOracle {
    function getPrice(address token) external view returns (uint256);
}

interface IERC20Mock {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function mint(address to, uint256 amount) external;
}

/// @notice DEX that swaps at oracle prices (perfect execution, no slippage)
contract MockDEX {
    IMockOracle public oracle;

    constructor(address _oracle) {
        oracle = IMockOracle(_oracle);
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn) external returns (uint256 amountOut) {
        uint256 priceIn = oracle.getPrice(tokenIn);
        uint256 priceOut = oracle.getPrice(tokenOut);
        amountOut = (amountIn * priceIn) / priceOut;

        IERC20Mock(tokenIn).transferFrom(msg.sender, address(this), amountIn);

        // mint output tokens if not enough balance
        uint256 bal = IERC20Mock(tokenOut).balanceOf(address(this));
        if (bal < amountOut) {
            IERC20Mock(tokenOut).mint(address(this), amountOut - bal);
        }
        IERC20Mock(tokenOut).transfer(msg.sender, amountOut);
    }
}
