// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/**
 * @title SimpleOracle
 * @notice A basic oracle contract for testing that allows manual price setting
 * @dev Prices are stored in 1e18 decimals (e.g., 1 ETH = 2000 USD -> price = 2000e18)
 */
contract SimpleOracle {
    // Mapping from token address to its price in USD (1e18 decimals)
    mapping(address => uint256) private prices;
    
    // Events
    event PriceUpdated(address indexed token, uint256 newPrice);
    
    /**
     * @notice Sets the price for a token
     * @param token The token address
     * @param price The price in 1e18 decimals
     */
    function setPrice(address token, uint256 price) external {
        require(price > 0, "Price must be greater than 0");
        prices[token] = price;
        emit PriceUpdated(token, price);
    }
    
    /**
     * @notice Gets the current price for a token
     * @param token The token address
     * @return The price in 1e18 decimals
     */
    function getPrice(address token) external view returns (uint256) {
        uint256 price = prices[token];
        require(price > 0, "Price not set for token");
        return price;
    }
    
    /**
     * @notice Checks if a price is set for a token
     * @param token The token address
     * @return True if price is set, false otherwise
     */
    function hasPriceSet(address token) external view returns (bool) {
        return prices[token] > 0;
    }
}
