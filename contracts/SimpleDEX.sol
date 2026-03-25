// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import "./interfaces/IOracle.sol";

interface IERC20Mintable {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function mint(address to, uint256 amount) external;
}

/**
 * @title SimpleDEX
 * @notice A basic decentralized exchange for swapping tokens
 * @dev Uses SimpleOracle for pricing, maintains simple liquidity pools
 */
contract SimpleDEX {
    IOracle public oracle;
    
    // Events
    event Swap(
        address indexed user,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut
    );
    
    /**
     * @notice Constructor
     * @param _oracle Address of the SimpleOracle contract
     */
    constructor(address _oracle) {
        require(_oracle != address(0), "Invalid oracle address");
        oracle = IOracle(_oracle);
    }
    
    /**
     * @notice Swap tokens using oracle prices
     * @param tokenIn The token to swap from
     * @param tokenOut The token to swap to
     * @param amountIn The amount of tokenIn to swap
     * @return amountOut The amount of tokenOut received
     */
    function swap(
        address tokenIn,
        address tokenOut,
        uint256 amountIn
    ) external returns (uint256 amountOut) {
        require(amountIn > 0, "Amount must be greater than 0");
        require(tokenIn != tokenOut, "Cannot swap same token");
        
        // Get prices from oracle
        uint256 priceIn = oracle.getPrice(tokenIn);
        uint256 priceOut = oracle.getPrice(tokenOut);
        
        // Calculate output amount: amountOut = (amountIn * priceIn) / priceOut
        amountOut = (amountIn * priceIn) / priceOut;
        
        // Transfer tokenIn from user to DEX
        require(
            IERC20Mintable(tokenIn).transferFrom(msg.sender, address(this), amountIn),
            "Transfer in failed"
        );

        // Mint tokenOut if DEX doesn't have enough balance
        uint256 balance = IERC20Mintable(tokenOut).balanceOf(address(this));
        if (balance < amountOut) {
            IERC20Mintable(tokenOut).mint(address(this), amountOut - balance);
        }

        // Transfer tokenOut from DEX to user
        require(IERC20Mintable(tokenOut).transfer(msg.sender, amountOut), "Transfer out failed");
        
        emit Swap(msg.sender, tokenIn, tokenOut, amountIn, amountOut);
    }
    
    /**
     * @notice Calculate output amount for a swap without executing it
     * @param tokenIn The token to swap from
     * @param tokenOut The token to swap to
     * @param amountIn The amount of tokenIn
     * @return amountOut The expected amount of tokenOut
     */
    function getSwapOutput(
        address tokenIn,
        address tokenOut,
        uint256 amountIn
    ) external view returns (uint256 amountOut) {
        require(tokenIn != tokenOut, "Cannot swap same token");
        
        uint256 priceIn = oracle.getPrice(tokenIn);
        uint256 priceOut = oracle.getPrice(tokenOut);
        
        amountOut = (amountIn * priceIn) / priceOut;
    }
}
