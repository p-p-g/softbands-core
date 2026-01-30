// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import "./SimpleOracle.sol";

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/**
 * @title SimpleDEX
 * @notice A basic decentralized exchange for swapping tokens
 * @dev Uses SimpleOracle for pricing, maintains simple liquidity pools
 */
contract SimpleDEX {
    SimpleOracle public oracle;
    
    // Liquidity pools: token address -> amount
    mapping(address => uint256) public liquidity;
    
    // Events
    event LiquidityAdded(address indexed token, uint256 amount);
    event LiquidityRemoved(address indexed token, uint256 amount);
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
        oracle = SimpleOracle(_oracle);
    }
    
    /**
     * @notice Add liquidity to the DEX for a specific token
     * @param token The token address
     * @param amount The amount to add
     */
    function addLiquidity(address token, uint256 amount) external {
        require(amount > 0, "Amount must be greater than 0");
        require(
            IERC20(token).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        
        liquidity[token] += amount;
        emit LiquidityAdded(token, amount);
    }
    
    /**
     * @notice Remove liquidity from the DEX (only for owner/testing)
     * @param token The token address
     * @param amount The amount to remove
     */
    function removeLiquidity(address token, uint256 amount) external {
        require(amount > 0, "Amount must be greater than 0");
        require(liquidity[token] >= amount, "Insufficient liquidity");
        
        liquidity[token] -= amount;
        require(IERC20(token).transfer(msg.sender, amount), "Transfer failed");
        
        emit LiquidityRemoved(token, amount);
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
        
        require(liquidity[tokenOut] >= amountOut, "Insufficient liquidity for swap");
        
        // Transfer tokenIn from user to DEX
        require(
            IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn),
            "Transfer in failed"
        );
        
        // Update liquidity pools
        liquidity[tokenIn] += amountIn;
        liquidity[tokenOut] -= amountOut;
        
        // Transfer tokenOut from DEX to user
        require(IERC20(tokenOut).transfer(msg.sender, amountOut), "Transfer out failed");
        
        emit Swap(msg.sender, tokenIn, tokenOut, amountIn, amountOut);
    }
    
    /**
     * @notice Get the liquidity available for a token
     * @param token The token address
     * @return The liquidity amount
     */
    function getLiquidity(address token) external view returns (uint256) {
        return liquidity[token];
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
