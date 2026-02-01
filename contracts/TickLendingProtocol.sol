// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import "./SimpleOracle.sol";
import "./libraries/TickMath.sol";
import "./PositionNFT.sol";

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/**
 * @title TickLendingProtocol
 * @notice Tick-range based lending protocol with NFT positions
 * @dev Uses Fluid TickMath for precise tick calculations
 * 
 * Each position is represented as an ERC721 NFT (like Uniswap V3)
 * 
 * Health Factor = (collateralValue / debtValue) * BASIS_POINTS
 * - FULL_COLLATERAL_THRESHOLD health → ratio = 1.0 → tick = 0
 * - SOFT_LIQUIDATION_THRESHOLD health → ratio = 1.4286 → tick ≈ +2390
 * 
 * Collateral is distributed evenly across tick range from SOFT_LIQUIDATION_THRESHOLD to FULL_COLLATERAL_THRESHOLD
 */
contract TickLendingProtocol {
    using TickMath for uint256;
    using TickMath for int24;
    
    // ============ Constants ============
    
    /// @notice Soft liquidation threshold health factor
    uint256 public constant SOFT_LIQUIDATION_THRESHOLD = 7000;
    
    /// @notice Full collateral threshold health factor
    uint256 public constant FULL_COLLATERAL_THRESHOLD = 10000;
    
    /// @notice Basis points for percentage calculations
    uint256 public constant BASIS_POINTS = 10000;
    
    /// @notice Collateral factor: users can borrow up to 75% of collateral value
    uint256 public constant COLLATERAL_FACTOR = 7500;
    
    /// @notice Price precision (1e18)
    uint256 public constant PRICE_PRECISION = 1e18;
    
    // ============ Immutable Variables (Set at Deployment) ============
    
    /// @notice The fixed collateral token for this protocol
    address public immutable COLLATERAL_TOKEN;
    
    /// @notice The fixed borrow token for this protocol
    address public immutable BORROW_TOKEN;
    
    // ============ Structs ============
    
    /**
     * @notice User position with tick range
     * @param collateralAmount Total collateral deposited (using fixed COLLATERAL_TOKEN)
     * @param debtAmount Total debt owed (using fixed BORROW_TOKEN)
     * @param tickLower Lower tick (at FULL_COLLATERAL_THRESHOLD health - ratio 1.0)
     * @param tickUpper Upper tick (at SOFT_LIQUIDATION_THRESHOLD health - ratio ~1.43)
     */
    struct Position {
        uint256 collateralAmount;
        uint256 debtAmount;
        int24 tickLower;    // Tick at FULL_COLLATERAL_THRESHOLD health
        int24 tickUpper;    // Tick at SOFT_LIQUIDATION_THRESHOLD health
    }
    
    /**
     * @notice Tick data tracking liquidity
     * @param liquidityNet Net liquidity change when crossing this tick
     */
    struct TickInfo {
        int128 liquidityNet;
    }
    
    /**
     * @notice Global protocol state
     * @param currentTick Current price tick of the protocol
     * @param activeLiquidity Total liquidity active at current tick
     */
    struct State {
        int24 currentTick;
        uint128 activeLiquidity;
    }
    
    // ============ State Variables ============
    
    SimpleOracle public oracle;
    PositionNFT public positionNFT;
    
    /// @notice Global protocol state (like Uniswap V3's slot0)
    State public state;
    
    /// @notice NFT positions: tokenId -> Position
    mapping(uint256 => Position) public positions;
    
    /// @notice Tick data: tick -> TickInfo  
    mapping(int24 => TickInfo) public ticks;
    
    /// @notice Protocol liquidity pools: token -> available amount
    mapping(address => uint256) public liquidityPool;
    
    // ============ Events ============
    
    event PositionCreated(uint256 indexed tokenId, address indexed owner, address indexed token, uint256 amount);
    event Borrowed(uint256 indexed tokenId, address indexed token, uint256 amount, int24 tickLower, int24 tickUpper);
    event Repaid(uint256 indexed tokenId, address indexed token, uint256 amount);
    event Withdrawn(uint256 indexed tokenId, address indexed token, uint256 amount);
    event LiquidityAdded(address indexed token, uint256 amount);
    event PositionClosed(uint256 indexed tokenId);
    
    // ============ Constructor ============
    
    constructor(address _oracle, address _collateralToken, address _borrowToken) {
        require(_oracle != address(0), "Invalid oracle address");
        require(_collateralToken != address(0), "Invalid collateral token");
        require(_borrowToken != address(0), "Invalid borrow token");
        
        oracle = SimpleOracle(_oracle);
        COLLATERAL_TOKEN = _collateralToken;
        BORROW_TOKEN = _borrowToken;
        
        // Deploy PositionNFT contract
        positionNFT = new PositionNFT(address(this));
    }
    
    // ============ Core Functions ============
    
    /**
     * @notice Mint a new position NFT by depositing collateral
     * @param amount The amount of COLLATERAL_TOKEN to deposit
     * @return tokenId The ID of the minted position NFT
     */
    function mint(uint256 amount) external returns (uint256 tokenId) {
        require(amount > 0, "Amount must be greater than 0");
        require(oracle.hasPriceSet(COLLATERAL_TOKEN), "Collateral token price not set");
        
        // Mint NFT to represent this position
        tokenId = positionNFT.mint(msg.sender);
        
        Position storage position = positions[tokenId];
        position.collateralAmount = amount;
        
        require(
            IERC20(COLLATERAL_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        
        emit PositionCreated(tokenId, msg.sender, COLLATERAL_TOKEN, amount);
    }
    
    /**
     * @notice Deposit more collateral to existing position
     * @param tokenId The position NFT ID
     * @param amount The amount to deposit
     */
    function deposit(uint256 tokenId, uint256 amount) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        require(amount > 0, "Amount must be greater than 0");
        
        Position storage position = positions[tokenId];
        require(position.collateralAmount > 0, "Position doesn't exist");
        
        require(
            IERC20(COLLATERAL_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        
        position.collateralAmount += amount;
        
        emit PositionCreated(tokenId, msg.sender, COLLATERAL_TOKEN, amount);
    }
    
    /**
     * @notice Borrow BORROW_TOKEN against NFT position collateral
     * @param tokenId The position NFT ID
     * @param amount The amount of BORROW_TOKEN to borrow
     */
    function borrow(uint256 tokenId, uint256 amount) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        require(amount > 0, "Amount must be greater than 0");
        require(oracle.hasPriceSet(BORROW_TOKEN), "Borrow token price not set");
        require(liquidityPool[BORROW_TOKEN] >= amount, "Insufficient protocol liquidity");
        
        Position storage position = positions[tokenId];
        require(position.collateralAmount > 0, "No collateral deposited");
        
        // Calculate maximum borrowable amount

        // (uint256 currVirtDebt, uint256 currVirtCollateral) =  _calculateCurrentPositionValue(tokenId);
        //  require(position.collateralAmount > 0, "No collateral deposited");

        uint256 collateralValue = _getTokenValue(COLLATERAL_TOKEN, position.collateralAmount);
        uint256 maxBorrow = (collateralValue * COLLATERAL_FACTOR) / BASIS_POINTS;
        uint256 maxBorrowTokens = (maxBorrow * PRICE_PRECISION) / oracle.getPrice(BORROW_TOKEN);
        
        uint256 newDebt = position.debtAmount + amount;
        require(newDebt <= maxBorrowTokens, "Exceeds collateral factor");
        
        // Calculate tick range based on position's actual debt/collateral
        (int24 tickLower, int24 tickUpper) = _calculateTickRange(
            position.collateralAmount,
            newDebt
        );
        
        // If first borrow, initialize tick range
        if (position.debtAmount == 0) {
            position.tickLower = tickLower;
            position.tickUpper = tickUpper;
            
                // Update tick liquidity
            _updateTickLiquidity(tickLower, tickUpper, uint128(position.collateralAmount), true);
        }
        
        position.debtAmount = newDebt;
        liquidityPool[BORROW_TOKEN] -= amount;
        
        require(IERC20(BORROW_TOKEN).transfer(msg.sender, amount), "Transfer failed");
        
        emit Borrowed(tokenId, BORROW_TOKEN, amount, tickLower, tickUpper);
    }
    
    /**
     * @notice Repay BORROW_TOKEN for NFT position
     * @param tokenId The position NFT ID
     * @param amount The amount to repay
     */
    function repay(uint256 tokenId, uint256 amount) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        
        Position storage position = positions[tokenId];
        require(position.debtAmount > 0, "No debt to repay");
        
        if (amount >= position.debtAmount) {
            amount = position.debtAmount;
        }
        
        require(amount > 0, "Amount must be greater than 0");
        
        require(
            IERC20(BORROW_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        
        position.debtAmount -= amount;
        liquidityPool[BORROW_TOKEN] += amount;
        
        // If fully repaid, clear tick liquidity
        if (position.debtAmount == 0) {
            _updateTickLiquidity(position.tickLower, position.tickUpper, uint128(position.collateralAmount), false);
            position.tickLower = 0;
            position.tickUpper = 0;
        }
        
        emit Repaid(tokenId, BORROW_TOKEN, amount);
    }
    
    /**
     * @notice Redeem/withdraw collateral from NFT position
     * @param tokenId The position NFT ID
     * @param amount The amount to redeem
     */
    function redeem(uint256 tokenId, uint256 amount) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        
        Position storage position = positions[tokenId];
        require(position.collateralAmount > 0, "No collateral to withdraw");
        require(position.collateralAmount >= amount, "Insufficient collateral");
        require(position.debtAmount == 0, "Must repay debt first");
        
        position.collateralAmount -= amount;
        
        require(IERC20(COLLATERAL_TOKEN).transfer(msg.sender, amount), "Transfer failed");
        
        emit Withdrawn(tokenId, COLLATERAL_TOKEN, amount);
    }
    
    /**
     * @notice Burn position NFT (close position completely)
     * @param tokenId The position NFT ID
     */
    function burn(uint256 tokenId) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        
        Position storage position = positions[tokenId];
        require(position.debtAmount == 0, "Must repay debt first");
        require(position.collateralAmount == 0, "Must redeem collateral first");
        
        // Burn the NFT
        positionNFT.burn(tokenId);
        
        // Clean up position data
        delete positions[tokenId];
        
        emit PositionClosed(tokenId);
    }
    
    // ============ Liquidity Provider Functions ============
    
    /**
     * @notice Supply liquidity to the protocol for borrowing
     * @param amount The amount to supply
     */
    function supply(uint256 amount) external {
        require(amount > 0, "Amount must be greater than 0");
        require(
            IERC20(BORROW_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        
        liquidityPool[BORROW_TOKEN] += amount;
        emit LiquidityAdded(BORROW_TOKEN, amount);
    }
    
    /**
     * @notice Rebalance protocol state based on current oracle price
     * @dev Iterates through ticks from old currentTick to new currentTick
     *      accumulating liquidityNet to update activeLiquidity
     */
    function rebalance() external {
        // Get current price from oracle
        uint256 collateralPrice = oracle.getPrice(COLLATERAL_TOKEN);
        uint256 borrowPrice = oracle.getPrice(BORROW_TOKEN);
        
        // Calculate current ratio: debt/collateral in terms of token amounts
        // For protocol-wide ratio, we use the price ratio
        // ratio = borrowPrice / collateralPrice (how much borrow per unit collateral)
        uint256 currentRatio = (borrowPrice * TickMath.ZERO_TICK_SCALED_RATIO) / collateralPrice;
        
        // Get new tick from current ratio
        (int newTick, ) = TickMath.getTickAtRatio(currentRatio);
        int24 newCurrentTick = int24(newTick);
        
        int24 oldTick = state.currentTick;
        
        if (newCurrentTick == oldTick) {
            return; // No change needed
        }
        
        // Start with current active liquidity
        int128 newActiveLiquidity = int128(state.activeLiquidity);
        
        if (newCurrentTick > oldTick) {
            // Price moved up: iterate from old to new tick, accumulate liquidityNet
            for (int24 tick = oldTick; tick < newCurrentTick; tick++) {
                newActiveLiquidity += ticks[tick].liquidityNet;
            }
        } else {
            // Price moved down: iterate from new to old tick (backwards)
            for (int24 tick = newCurrentTick; tick < oldTick; tick++) {
                newActiveLiquidity -= ticks[tick].liquidityNet;
            }
        }
        
        // Update state
        state.currentTick = newCurrentTick;
        state.activeLiquidity = uint128(newActiveLiquidity);
    }
    
    // ============ Internal Functions ============

    /**
     * @notice Calculate current position value considering soft liquidation
     * @dev Uses current market price from oracle, not position's debt/collateral
     * @param tokenId The position NFT ID
     * @return currentDebt Remaining debt after soft liquidation
     * @return currentCollateral Remaining collateral after soft liquidation
     */
    function _calculateCurrentPositionValue(uint256 tokenId) 
        internal 
        view 
        returns (uint256 currentDebt, uint256 currentCollateral) 
    {
        Position memory position = positions[tokenId];
        
        if (position.debtAmount == 0) {
            return (0, position.collateralAmount);
        }
        
        // Get current market price ratio from oracle
        uint256 collateralPrice = oracle.getPrice(COLLATERAL_TOKEN);
        uint256 borrowPrice = oracle.getPrice(BORROW_TOKEN);
        uint256 currentRatio = (borrowPrice * TickMath.ZERO_TICK_SCALED_RATIO) / collateralPrice;

        // Get tick boundary ratios
        uint256 ratioAtLower = TickMath.getRatioAtTick(position.tickLower);
        uint256 ratioAtUpper = TickMath.getRatioAtTick(position.tickUpper + 1);

        if (currentRatio < ratioAtLower) {
            // Market price healthy: full position remains
            return (position.debtAmount, position.collateralAmount);
        } else if (currentRatio > ratioAtUpper) {
            // Market price above range: fully liquidated
            return (0, 0);
        } else {
            // Market price in soft liquidation range
            uint256 rangeSize = ratioAtUpper - ratioAtLower;
            uint256 progress = currentRatio - ratioAtLower;
            uint256 liquidatedPortion = (progress * PRICE_PRECISION) / rangeSize;
            uint256 remainingPortion = PRICE_PRECISION - liquidatedPortion;
            
            return (
                (position.debtAmount * remainingPortion) / PRICE_PRECISION,
                (position.collateralAmount * remainingPortion) / PRICE_PRECISION
            );
        }
    }
    
    /**
     * @notice Calculate tick range based on position's actual collateral and debt
     * @dev Ticks represent actual market price levels where soft liquidation occurs
     * @param collateralAmount Position's collateral in COLLATERAL_TOKEN
     * @param debtAmount Position's debt in BORROW_TOKEN
     * @return tickLower Tick where health = 100% (debt value = collateral value)
     * @return tickUpper Tick where health = 70% (soft liquidation threshold)
     * 
     * Example: 2 BTC collateral, $100k debt
     * - Current price: $100k / 2 = $50k per BTC
     * - At health 100%: debt = collateral value → price = $100k / 2 = $50k
     * - At health 70%: debt/collateral = 1.43 → price = $100k / (2 * 1.43) = $35k
     * - Collateral distributed between tick($50k) and tick($35k)
     */
    function _calculateTickRange(uint256 collateralAmount, uint256 debtAmount) 
        internal 
        view 
        returns (int24 tickLower, int24 tickUpper) 
    {
        require(collateralAmount > 0, "Zero collateral");
        require(debtAmount > 0, "Zero debt");
        
        // Get current oracle prices
        uint256 collateralPrice = oracle.getPrice(COLLATERAL_TOKEN);
        uint256 borrowPrice = oracle.getPrice(BORROW_TOKEN);
        
        // Calculate current position's debt value in collateral token terms
        uint256 debtValue = debtAmount * borrowPrice; // debt value in USD (or base unit)
        
        // At FULL_COLLATERAL_THRESHOLD:
        // debtValue = collateralValue
        // debtValue = collateralAmount * priceAtFullThreshold
        // priceAtFullThreshold = debtValue / collateralAmount
        uint256 priceAtFullThreshold = debtValue / collateralAmount;
        
        // Calculate ratio: borrowPrice / priceAtFullThreshold
        // This represents how many BORROW tokens per COLLATERAL token at full threshold
        uint256 ratioAtFullThreshold = (borrowPrice * TickMath.ZERO_TICK_SCALED_RATIO) / priceAtFullThreshold;
        (int tick0, ) = TickMath.getTickAtRatio(ratioAtFullThreshold);
        tickLower = int24(tick0);
        
        // At SOFT_LIQUIDATION_THRESHOLD:
        // health = collateralValue / debtValue = SOFT_LIQUIDATION_THRESHOLD / BASIS_POINTS
        // collateralValue = (SOFT_LIQUIDATION_THRESHOLD / BASIS_POINTS) * debtValue
        // collateralAmount * priceAtSoftThreshold = (SOFT_LIQUIDATION_THRESHOLD / BASIS_POINTS) * debtValue
        // priceAtSoftThreshold = (debtValue * SOFT_LIQUIDATION_THRESHOLD) / (collateralAmount * BASIS_POINTS)
        uint256 priceAtSoftThreshold = (debtValue * SOFT_LIQUIDATION_THRESHOLD) / (collateralAmount * BASIS_POINTS);
        
        // Calculate ratio at soft liquidation threshold
        uint256 ratioAtSoftThreshold = (borrowPrice * TickMath.ZERO_TICK_SCALED_RATIO) / priceAtSoftThreshold;
        (int tick1, ) = TickMath.getTickAtRatio(ratioAtSoftThreshold);
        tickUpper = int24(tick1);
    }
    
    /**
     * @notice Update tick liquidity when position is created/closed
     * @dev Only updates liquidityNet at boundary ticks
     *      Position stores its own ticks, so we don't need to track "is tick used"
     * @param tickLower Lower tick
     * @param tickUpper Upper tick
     * @param liquidity Amount of liquidity
     * @param add True to add, false to remove
     */
    function _updateTickLiquidity(
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        bool add
    ) internal {
        // Update lower tick: add liquidity when crossing upward
        if (add) {
            ticks[tickLower].liquidityNet += int128(liquidity);
        } else {
            ticks[tickLower].liquidityNet -= int128(liquidity);
        }
        
        // Update upper tick: remove liquidity when crossing upward
        if (add) {
            ticks[tickUpper].liquidityNet -= int128(liquidity);
        } else {
            ticks[tickUpper].liquidityNet += int128(liquidity);
        }
    }
    
    /**
     * @notice Get token value in USD
     */
    function _getTokenValue(address token, uint256 amount) internal view returns (uint256) {
        return (amount * oracle.getPrice(token)) / PRICE_PRECISION;
    }
    
    // ============ View Functions ============
    
    /**
     * @notice Get position details by NFT tokenId
     * @param tokenId The position NFT ID
     * @return Position struct
     */
    function getPosition(uint256 tokenId) external view returns (Position memory) {
        return positions[tokenId];
    }
    
    /**
     * @notice Get tick info
     * @param tick The tick level
     * @return TickInfo struct
     */
    function getTickInfo(int24 tick) external view returns (TickInfo memory) {
        return ticks[tick];
    }
    
    /**
     * @notice Calculate current tick of a position
     * @param tokenId The position NFT ID
     * @return currentTick Current tick based on debt/collateral ratio
     */
    function getCurrentTick(uint256 tokenId) external view returns (int24 currentTick) {
        Position memory pos = positions[tokenId];
        
        if (pos.debtAmount == 0) {
            return 0;
        }
        
        uint256 collateralValue = _getTokenValue(COLLATERAL_TOKEN, pos.collateralAmount);
        uint256 debtValue = _getTokenValue(BORROW_TOKEN, pos.debtAmount);
        
        // Current ratio = debt / collateral
        uint256 currentRatio = (debtValue * TickMath.ZERO_TICK_SCALED_RATIO) / collateralValue;
        
        (int tick, ) = TickMath.getTickAtRatio(currentRatio);
        currentTick = int24(tick);
    }
    
    /**
     * @notice Calculate health factor of a position
     * @param tokenId The position NFT ID
     * @return Health factor in basis points (10000 = 100%)
     */
    function getHealthFactor(uint256 tokenId) external view returns (uint256) {
        Position memory pos = positions[tokenId];
        
        if (pos.debtAmount == 0) {
            return type(uint256).max;
        }
        
        uint256 collateralValue = _getTokenValue(COLLATERAL_TOKEN, pos.collateralAmount);
        uint256 debtValue = _getTokenValue(BORROW_TOKEN, pos.debtAmount);
        
        // Health = (collateral / debt) * BASIS_POINTS
        return (collateralValue * BASIS_POINTS) / debtValue;
    }
    
    /**
     * @notice Get available borrowing capacity for a position
     * @param tokenId The position NFT ID
     * @return Available amount to borrow
     */
    function getAvailableToBorrow(uint256 tokenId) external view returns (uint256) {
        Position memory pos = positions[tokenId];
        
        if (pos.collateralAmount == 0) {
            return 0;
        }
        
        uint256 collateralValue = _getTokenValue(COLLATERAL_TOKEN, pos.collateralAmount);
        uint256 maxBorrowValue = (collateralValue * COLLATERAL_FACTOR) / BASIS_POINTS;
        uint256 maxBorrowTokens = (maxBorrowValue * PRICE_PRECISION) / oracle.getPrice(BORROW_TOKEN);
        
        if (maxBorrowTokens > pos.debtAmount) {
            return maxBorrowTokens - pos.debtAmount;
        }
        
        return 0;
    }
    
    /**
     * @notice Get tick range for a specific position
     * @param tokenId The position NFT ID
     * @return tickLower Tick at FULL_COLLATERAL_THRESHOLD health
     * @return tickUpper Tick at SOFT_LIQUIDATION_THRESHOLD health
     */
    function getTickRange(uint256 tokenId) external view returns (int24 tickLower, int24 tickUpper) {
        Position memory pos = positions[tokenId];
        require(pos.debtAmount > 0, "No active debt");
        return (pos.tickLower, pos.tickUpper);
    }
}
