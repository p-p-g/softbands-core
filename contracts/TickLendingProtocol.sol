// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import "./interfaces/IOracle.sol";
import "./interfaces/IDEX.sol";
import "./interfaces/ILiquidityProvider.sol";
import "./libraries/TickMath.sol";
import "./PositionNFT.sol";

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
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
    
    /// @notice Soft liquidation threshold health factor (set at deployment)
    uint256 public immutable SOFT_LIQUIDATION_THRESHOLD;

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
     * @param collateralPerTick Amount of collateral distributed per tick
     */
    struct Position {
        uint256 collateralAmount;
        uint256 debtAmount;
        int24 tickLower;    // Tick at FULL_COLLATERAL_THRESHOLD health
        int24 tickUpper;    // Tick at SOFT_LIQUIDATION_THRESHOLD health
        uint128 collateralPerTick; // Collateral amount per tick
    }
    
    /**
     * @notice Tick data tracking token reserves for soft liquidation
     * @param collateralAmount Amount of COLLATERAL_TOKEN at this tick
     * @param debtAmount Amount of BORROW_TOKEN (debt) at this tick
     */
    struct TickInfo {
        uint128 collateralAmount;  // Collateral tokens at this tick
        uint128 debtAmount;        // Debt tokens at this tick
        uint256 swapPriceRatio;    // 1e18 = no loss. Compounds on each sell/buyback.
    }
    
    /**
     * @notice Global protocol state
     * @param currentTick Current price tick of the protocol
     * @param activeLiquidity Total liquidity active at current tick
     * @param lastPrice Price ratio at last rebalance (borrowPrice / collateralPrice in scaled units)
     */
    struct State {
        int24 currentTick;
        uint128 activeLiquidity;
        uint256 lastPrice;  // Price at last rebalance
    }
    
    // ============ State Variables ============
    
    IOracle public oracle;
    PositionNFT public positionNFT;
    IDEX public dex;
    ILiquidityProvider public liquidityProvider;
    
    /// @notice Global protocol state (like Uniswap V3's slot0)
    State public state;
    
    /// @notice NFT positions: tokenId -> Position
    mapping(uint256 => Position) public positions;
    
    /// @notice Tick data: tick -> TickInfo
    mapping(int24 => TickInfo) public ticks;

    /// @notice Per-position swap ratio snapshots: tokenId -> tick -> swapPriceRatio at creation
    mapping(uint256 => mapping(int24 => uint256)) public positionSwapSnapshots;
    
    // ============ Events ============
    
    event PositionCreated(uint256 indexed tokenId, address indexed owner, address indexed token, uint256 amount);
    event Borrowed(uint256 indexed tokenId, address indexed token, uint256 amount, int24 tickLower, int24 tickUpper);
    event Repaid(uint256 indexed tokenId, address indexed token, uint256 amount);
    event Withdrawn(uint256 indexed tokenId, address indexed token, uint256 amount);
    event LiquidityAdded(address indexed token, uint256 amount);
    event PositionClosed(uint256 indexed tokenId);
    
    // ============ Constructor ============
    
    constructor(
        address _oracle,
        address _collateralToken,
        address _borrowToken,
        address _dex,
        address _liquidityProvider,
        uint256 _softLiquidationThreshold
    ) {
        require(_oracle != address(0), "Invalid oracle address");
        require(_collateralToken != address(0), "Invalid collateral token");
        require(_borrowToken != address(0), "Invalid borrow token");
        require(_dex != address(0), "Invalid dex address");
        require(_liquidityProvider != address(0), "Invalid liquidity provider address");
        require(_softLiquidationThreshold < FULL_COLLATERAL_THRESHOLD, "Invalid threshold");

        oracle = IOracle(_oracle);
        COLLATERAL_TOKEN = _collateralToken;
        BORROW_TOKEN = _borrowToken;
        dex = IDEX(_dex);
        liquidityProvider = ILiquidityProvider(_liquidityProvider);
        SOFT_LIQUIDATION_THRESHOLD = _softLiquidationThreshold;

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

    function _destructPosition(uint256 tokenId) internal {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        Position storage position = positions[tokenId];

        if (position.collateralAmount > 0 && position.debtAmount > 0){
            removeSpreadedCollateral(tokenId, position);
        }
    }

    function _constructPosition(uint256 tokenId, uint256 collateralAmount, uint256 debtAmount) internal returns (Position memory position) {
        position.collateralAmount = collateralAmount;
        position.debtAmount = debtAmount;

        uint256 collateralValue = _getTokenValue(COLLATERAL_TOKEN, position.collateralAmount);
        uint256 maxBorrow = (collateralValue * COLLATERAL_FACTOR) / BASIS_POINTS;
        uint256 maxBorrowTokens = (maxBorrow * PRICE_PRECISION) / oracle.getPrice(BORROW_TOKEN);
        require(debtAmount <= maxBorrowTokens, "Exceeds collateral factor");
        if (position.collateralAmount > 0 && position.debtAmount > 0){
            (int24 tickLower, int24 tickUpper) = _calculateTickRange(
                    position.collateralAmount,
                    position.debtAmount
            );
            // Note: tickUpper may be >= currentTick for half-liquidated positions being reconstructed

            position.tickLower = tickLower;
            position.tickUpper = tickUpper;
            position.collateralPerTick = uint128(position.collateralAmount) / uint128(uint24(tickUpper - tickLower));
            addSpreadedCollateral(tokenId, position);
        }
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
        uint256 posValue = _getTotalPositionValue(tokenId);
        require(
            IERC20(COLLATERAL_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        _destructPosition(tokenId);
        positions[tokenId] = _constructPosition(tokenId, posValue + amount, position.debtAmount);

        emit PositionCreated(tokenId, msg.sender, COLLATERAL_TOKEN, amount);
    }
    
    /**
     * @notice Compute position's total collateral value across all ticks (including liquidated)
     * @dev Used internally for position reconstruction — NOT for display
     */
    function _getTotalPositionValue(uint256 tokenId) internal view returns (uint256) {
        Position memory pos = positions[tokenId];
        if (pos.debtAmount == 0) return pos.collateralAmount;

        uint256 totalValue = 0;
        for (int24 tick = pos.tickLower; tick <= pos.tickUpper; tick++) {
            uint256 snapshot = positionSwapSnapshots[tokenId][tick];
            uint256 effectiveRatio;
            if (snapshot == 0 || snapshot == ticks[tick].swapPriceRatio) {
                effectiveRatio = 1e18;
            } else {
                effectiveRatio = (ticks[tick].swapPriceRatio * 1e18) / snapshot;
            }
            totalValue += (uint256(pos.collateralPerTick) * effectiveRatio) / 1e18;
        }
        if (totalValue > pos.collateralAmount) {
            totalValue = pos.collateralAmount;
        }
        return totalValue;
    }

    function removeSpreadedCollateral(uint256 tokenId, Position memory position) internal {
        _updateTickLiquidity(tokenId, position.tickLower, position.tickUpper, position.collateralPerTick, false);
    }

    function addSpreadedCollateral(uint256 tokenId, Position memory position) internal {
        _updateTickLiquidity(tokenId, position.tickLower, position.tickUpper, position.collateralPerTick, true);
    }

    /**
     * @notice Borrow BORROW_TOKEN against NFT position collateral
     * @param tokenId The position NFT ID
     * @param amount The amount of BORROW_TOKEN to borrow
     */

    function borrow(uint256 tokenId, uint256 amount) external {
        require(positionNFT.ownerOf(tokenId) == msg.sender, "Not position owner");
        require(amount > 0, "Amount must be greater than 0");
        // require(oracle.hasPriceSet(BORROW_TOKEN), "Borrow token price not set");
        // require(liquidityPool[BORROW_TOKEN] >= amount, "Insufficient protocol liquidity");

        Position storage position = positions[tokenId];
        uint256 posValue = _getTotalPositionValue(tokenId);
        // Borrow from liquidity provider (AAVE-compatible), then forward to user
        liquidityProvider.borrow(BORROW_TOKEN, amount, 2, 0, address(this));
        require(IERC20(BORROW_TOKEN).transfer(msg.sender, amount), "Transfer failed");
        _destructPosition(tokenId);
        positions[tokenId] = _constructPosition(tokenId, posValue, position.debtAmount + amount);
        emit Borrowed(tokenId, BORROW_TOKEN, amount, 0, 0);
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
        uint256 posValue = _getTotalPositionValue(tokenId);
        require(
            IERC20(BORROW_TOKEN).transferFrom(msg.sender, address(this), amount),
            "Transfer failed"
        );
        // Repay to liquidity provider (AAVE-compatible)
        IERC20(BORROW_TOKEN).approve(address(liquidityProvider), amount);
        liquidityProvider.repay(BORROW_TOKEN, amount, 2, address(this));
        _destructPosition(tokenId);
        positions[tokenId] = _constructPosition(tokenId, posValue, position.debtAmount - amount);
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
        uint256 realCollateral = this.getRealCollateral(tokenId);
        require(realCollateral > 0, "No collateral to withdraw");
        require(realCollateral >= amount, "Insufficient collateral");

        uint256 posValue = _getTotalPositionValue(tokenId);
        require(IERC20(COLLATERAL_TOKEN).transfer(msg.sender, amount), "Transfer failed");
        _destructPosition(tokenId);
        uint256 remainingValue = amount >= posValue ? 0 : posValue - amount;
        positions[tokenId] = _constructPosition(tokenId, remainingValue, position.debtAmount);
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
     * @notice Rebalance protocol state based on current oracle price
     * @dev Swaps collateral for debt or vice versa when crossing ticks
     */
    function rebalance() external {
        // Get current price from oracle
        uint256 collateralPrice = oracle.getPrice(COLLATERAL_TOKEN);
        uint256 borrowPrice = oracle.getPrice(BORROW_TOKEN);
        
        // Calculate current ratio: borrowPrice / collateralPrice
        uint256 currentRatio = (borrowPrice * TickMath.ZERO_TICK_SCALED_RATIO) / collateralPrice;
        
        // Get new tick from current ratio
        (int newTick, ) = TickMath.getTickAtRatio(currentRatio);
        int24 newCurrentTick = int24(newTick);
        
        int24 oldTick = state.currentTick;
        
        if (newCurrentTick == oldTick) {
            return; // No change needed
        }
        
        if (newCurrentTick > oldTick) {
            // Price moved UP: sell collateral for borrow tokens (soft liquidation)
            for (int24 tick = oldTick; tick < newCurrentTick; tick++) {
                uint128 collateralToSell = ticks[tick].collateralAmount;
                if (collateralToSell > 0) {
                    // Track price-lag: sellCoeff = R_tick / R_actual
                    uint256 R_T = TickMath.getRatioAtTick(int(tick));
                    uint256 sellCoeff = (R_T * 1e18) / currentRatio;
                    ticks[tick].swapPriceRatio = (ticks[tick].swapPriceRatio * sellCoeff) / 1e18;

                    // Approve DEX to spend collateral
                    IERC20(COLLATERAL_TOKEN).approve(address(dex), collateralToSell);

                    // Swap collateral for borrow tokens at oracle price
                    uint256 debtReceived = dex.swap(
                        COLLATERAL_TOKEN,
                        BORROW_TOKEN,
                        collateralToSell
                    );

                    // Update tick data
                    ticks[tick].collateralAmount = 0;  // Sold all collateral at this tick
                    ticks[tick].debtAmount += uint128(debtReceived);
                }
            }
        } else {
            // Price moved DOWN: buy back collateral by selling debt tokens
            for (int24 tick = newCurrentTick; tick < oldTick; tick++) {
                uint128 debtToSell = ticks[tick].debtAmount;
                if (debtToSell > 0) {
                    // Track price-lag: buyCoeff = R_actual / R_tick
                    uint256 R_T = TickMath.getRatioAtTick(int(tick));
                    uint256 buyCoeff = (currentRatio * 1e18) / R_T;
                    ticks[tick].swapPriceRatio = (ticks[tick].swapPriceRatio * buyCoeff) / 1e18;

                    // Approve DEX to spend debt tokens
                    IERC20(BORROW_TOKEN).approve(address(dex), debtToSell);

                    // Swap debt tokens for collateral at oracle price
                    uint256 collateralReceived = dex.swap(
                        BORROW_TOKEN,
                        COLLATERAL_TOKEN,
                        debtToSell
                    );

                    // Update tick data
                    ticks[tick].debtAmount = 0;  // Sold all debt at this tick
                    ticks[tick].collateralAmount += uint128(collateralReceived);
                }
            }
        }
        
        // Update state
        state.currentTick = newCurrentTick;
        state.lastPrice = currentRatio;  // Store price at rebalance
        // activeLiquidity can be calculated from total collateral at current tick
        state.activeLiquidity = ticks[newCurrentTick].collateralAmount;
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
     * @notice Update tick token reserves when position is created/closed
     * @dev Distributes collateral evenly across tick range for gradual liquidation
     * @param tickLower Lower tick (healthy position - full collateral)
     * @param tickUpper Upper tick (liquidation threshold - collateral starts converting to debt)
     * @param collateralAmount Amount of collateral to distribute
     * @param add True to add, false to remove
     */
    function _updateTickLiquidity(
        uint256 tokenId,
        int24 tickLower,
        int24 tickUpper,
        uint128 collateralAmount,
        bool add
    ) internal {
        uint24 tickRange = uint24(tickUpper - tickLower);
        require(tickRange > 0, "Invalid tick range");

        uint128 collateralPerTick = collateralAmount / uint128(tickRange);

        for (int24 tick = tickLower; tick <= tickUpper; tick++) {
            if (add) {
                if (ticks[tick].swapPriceRatio == 0) {
                    ticks[tick].swapPriceRatio = 1e18;
                }
                // Snapshot the current ratio for this position at this tick
                positionSwapSnapshots[tokenId][tick] = ticks[tick].swapPriceRatio;
                ticks[tick].collateralAmount += collateralPerTick;
            } else {
                // Compute effective ratio: how much loss happened SINCE this position was created
                uint256 snapshot = positionSwapSnapshots[tokenId][tick];
                uint256 effectiveRatio;
                if (snapshot == 0 || snapshot == ticks[tick].swapPriceRatio) {
                    effectiveRatio = 1e18; // no change since creation
                } else {
                    effectiveRatio = (ticks[tick].swapPriceRatio * 1e18) / snapshot;
                }
                uint128 adjustedAmount = uint128((uint256(collateralPerTick) * effectiveRatio) / 1e18);
                if (adjustedAmount > ticks[tick].collateralAmount) {
                    adjustedAmount = ticks[tick].collateralAmount;
                }
                ticks[tick].collateralAmount -= adjustedAmount;
            }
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
     * @notice Calculate real withdrawable collateral (only intact ticks)
     * @param tokenId The position NFT ID
     * @return The actual recoverable collateral amount
     */
    function getRealCollateral(uint256 tokenId) external view returns (uint256) {
        Position memory pos = positions[tokenId];
        if (pos.debtAmount == 0) return pos.collateralAmount;

        uint256 realCollateral = 0;
        for (int24 tick = pos.tickLower; tick <= pos.tickUpper; tick++) {
            if (ticks[tick].collateralAmount == 0) continue; // liquidated — collateral was sold

            uint256 snapshot = positionSwapSnapshots[tokenId][tick];
            uint256 effectiveRatio;
            if (snapshot == 0 || snapshot == ticks[tick].swapPriceRatio) {
                effectiveRatio = 1e18;
            } else {
                effectiveRatio = (ticks[tick].swapPriceRatio * 1e18) / snapshot;
            }
            realCollateral += (uint256(pos.collateralPerTick) * effectiveRatio) / 1e18;
        }
        if (realCollateral > pos.collateralAmount) {
            realCollateral = pos.collateralAmount;
        }
        return realCollateral;
    }

    /**
     * @notice Calculate real debt after accounting for liquidation proceeds
     * @dev Lost collateral (sold at ticks) offsets the debt at current oracle prices
     * @param tokenId The position NFT ID
     * @return The remaining debt after liquidation offset
     */
    function getRealDebt(uint256 tokenId) external view returns (uint256) {
        Position memory pos = positions[tokenId];
        if (pos.debtAmount == 0) return 0;

        uint256 totalValue = _getTotalPositionValue(tokenId);
        uint256 realCollateral = this.getRealCollateral(tokenId);

        // Lost collateral = total value - withdrawable (the part that was sold for debt tokens)
        uint256 lostCollateral = totalValue > realCollateral ? totalValue - realCollateral : 0;

        // Convert lost collateral to debt token terms at current oracle prices
        uint256 collateralPrice = oracle.getPrice(COLLATERAL_TOKEN);
        uint256 borrowPrice = oracle.getPrice(BORROW_TOKEN);
        uint256 debtOffset = (lostCollateral * collateralPrice) / borrowPrice;

        if (debtOffset >= pos.debtAmount) return 0;
        return pos.debtAmount - debtOffset;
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
