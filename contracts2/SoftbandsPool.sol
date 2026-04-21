// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.0;

import './libraries/Tick.sol';
import './libraries/TickBitmap.sol';
import './libraries/TickMath.sol';
import './libraries/SqrtPriceMath.sol';
import './libraries/SafeCast.sol';
import './libraries/LiquidityMath.sol';
import './libraries/FullMath.sol';
import './libraries/FixedPoint128.sol';
import './PositionNFT.sol';
import './interfaces/IAavePool.sol';

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IOracle {
    function getPrice(address token) external view returns (uint256);
}

interface IDEX {
    function swap(address tokenIn, address tokenOut, uint256 amountIn) external returns (uint256 amountOut);
}

/// @title Softbands Pool — tick-based lending with soft liquidations
/// @notice Adapted from Uniswap V3 Pool. Core change: fee accumulator → loss accumulator.
contract SoftbandsPool {
    using Tick for mapping(int24 => Tick.Info);
    using TickBitmap for mapping(int16 => uint256);
    using SafeCast for uint256;
    using SafeCast for int256;

    // ══════════════════════════════════════════
    // Structs
    // ══════════════════════════════════════════

    struct Slot0 {
        uint160 sqrtPriceX96;
        int24 tick;
        bool unlocked;
    }

    struct PositionInfo {
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 lossGrowthInsideLastX128;
        uint128 lossOwed;
    }

    // ══════════════════════════════════════════
    // State
    // ══════════════════════════════════════════

    Slot0 public slot0;
    uint256 public lossGrowthGlobalX128;
    uint128 public liquidity;

    mapping(int24 => Tick.Info) public ticks;
    mapping(int16 => uint256) public tickBitmap;
    mapping(uint256 => PositionInfo) public positions; // tokenId → position

    PositionNFT public positionNFT;

    address public immutable collateralToken;
    address public immutable debtToken;
    int24 public immutable tickSpacing;
    uint128 public immutable maxLiquidityPerTick;

    IOracle public oracle;
    IDEX public dex;
    IAavePool public aavePool;

    // ══════════════════════════════════════════
    // Events
    // ══════════════════════════════════════════

    event PositionOpened(uint256 indexed tokenId, address indexed owner, int24 tickLower, int24 tickUpper, uint128 liquidity);
    event PositionClosed(uint256 indexed tokenId, address indexed owner, uint128 lossRealized);
    event Rebalanced(int24 oldTick, int24 newTick, uint256 lossAccrued);
    event DebugStep(int24 currentTick, int24 nextTick, uint128 liq, uint256 idealCol, uint256 idealDebt, uint256 actualDebt);

    // ══════════════════════════════════════════
    // Modifiers
    // ══════════════════════════════════════════

    modifier lock() {
        require(slot0.unlocked, 'LOK');
        slot0.unlocked = false;
        _;
        slot0.unlocked = true;
    }

    // ══════════════════════════════════════════
    // Constructor
    // ══════════════════════════════════════════

    constructor(
        address _collateralToken,
        address _debtToken,
        int24 _tickSpacing,
        address _oracle,
        address _dex,
        address _aavePool
    ) {
        collateralToken = _collateralToken;
        debtToken = _debtToken;
        tickSpacing = _tickSpacing;
        oracle = IOracle(_oracle);
        dex = IDEX(_dex);
        aavePool = IAavePool(_aavePool);
        maxLiquidityPerTick = Tick.tickSpacingToMaxLiquidityPerTick(_tickSpacing);
        positionNFT = new PositionNFT(address(this));
    }

    // ══════════════════════════════════════════
    // Initialize
    // ══════════════════════════════════════════

    function initialize(uint160 sqrtPriceX96) external {
        require(slot0.sqrtPriceX96 == 0, 'AI');
        int24 tick = TickMath.getTickAtSqrtRatio(sqrtPriceX96);
        slot0 = Slot0({sqrtPriceX96: sqrtPriceX96, tick: tick, unlocked: true});
    }

    // ══════════════════════════════════════════
    // Position Management
    // ══════════════════════════════════════════

    function openPosition(
        int24 tickLower,
        int24 tickUpper,
        uint128 amount
    ) external lock returns (uint256 tokenId, uint256 collateralRequired) {
        require(amount > 0, 'IL');
        require(tickLower < tickUpper, 'TLU');
        require(tickLower % tickSpacing == 0 && tickUpper % tickSpacing == 0, 'TS');
        require(tickLower >= TickMath.MIN_TICK && tickUpper <= TickMath.MAX_TICK, 'TLM');

        tokenId = positionNFT.mint(msg.sender);

        Slot0 memory _slot0 = slot0;
        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            tickLower, tickUpper, _slot0.tick, lossGrowthGlobalX128
        );

        positions[tokenId] = PositionInfo({
            tickLower: tickLower,
            tickUpper: tickUpper,
            liquidity: amount,
            lossGrowthInsideLastX128: lossGrowthInsideX128,
            lossOwed: 0
        });

        _updateTicks(tickLower, tickUpper, int128(amount), _slot0);

        collateralRequired = _computeCollateralAmount(
            tickLower, tickUpper, amount, _slot0.sqrtPriceX96, _slot0.tick
        );

        if (collateralRequired > 0) {
            require(IERC20(collateralToken).transferFrom(msg.sender, address(this), collateralRequired), 'TF');
            // supply collateral to Aave (earns yield)
            IERC20(collateralToken).approve(address(aavePool), collateralRequired);
            aavePool.supply(collateralToken, collateralRequired, address(this), 0);
        }

        emit PositionOpened(tokenId, msg.sender, tickLower, tickUpper, amount);
    }

    function closePosition(uint256 tokenId) external lock returns (uint256 collateralReturned, uint128 lossRealized) {
        require(positionNFT.ownerOf(tokenId) == msg.sender, 'NO');

        PositionInfo storage pos = positions[tokenId];
        require(pos.liquidity > 0, 'NE');

        Slot0 memory _slot0 = slot0;
        uint128 amount = pos.liquidity;

        // accrue loss
        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            pos.tickLower, pos.tickUpper, _slot0.tick, lossGrowthGlobalX128
        );
        pos.lossOwed += uint128(FullMath.mulDiv(
            lossGrowthInsideX128 - pos.lossGrowthInsideLastX128,
            amount,
            FixedPoint128.Q128
        ));
        pos.lossGrowthInsideLastX128 = lossGrowthInsideX128;

        lossRealized = pos.lossOwed;

        // remove liquidity from ticks
        _updateTicks(pos.tickLower, pos.tickUpper, -int128(amount), _slot0);

        // compute collateral to return
        uint256 fullCollateral = _computeCollateralAmount(
            pos.tickLower, pos.tickUpper, amount, _slot0.sqrtPriceX96, _slot0.tick
        );
        // convert loss from debt terms to collateral terms
        uint256 colPrice = oracle.getPrice(collateralToken);
        uint256 debtPrice = oracle.getPrice(debtToken);
        uint256 lossInCollateral = FullMath.mulDiv(lossRealized, debtPrice, colPrice);
        collateralReturned = fullCollateral > lossInCollateral ? fullCollateral - lossInCollateral : 0;

        // cleanup
        delete positions[tokenId];
        positionNFT.burn(tokenId);

        if (collateralReturned > 0) {
            // withdraw collateral from Aave, send to user
            aavePool.withdraw(collateralToken, collateralReturned, msg.sender);
        }

        emit PositionClosed(tokenId, msg.sender, lossRealized);
    }

    function _updateTicks(int24 tickLower, int24 tickUpper, int128 liquidityDelta, Slot0 memory _slot0) internal {
        bool flippedLower = ticks.update(
            tickLower, _slot0.tick, liquidityDelta,
            lossGrowthGlobalX128, false, maxLiquidityPerTick
        );
        bool flippedUpper = ticks.update(
            tickUpper, _slot0.tick, liquidityDelta,
            lossGrowthGlobalX128, true, maxLiquidityPerTick
        );

        if (flippedLower) tickBitmap.flipTick(tickLower, tickSpacing);
        if (flippedUpper) tickBitmap.flipTick(tickUpper, tickSpacing);

        if (_slot0.tick >= tickLower && _slot0.tick < tickUpper) {
            liquidity = LiquidityMath.addDelta(liquidity, liquidityDelta);
        }
    }

    // ══════════════════════════════════════════
    // Rebalance
    // ══════════════════════════════════════════

    function rebalance() external lock {
        Slot0 memory _slot0 = slot0;

        uint256 colPrice = oracle.getPrice(collateralToken);
        uint256 debtPrice = oracle.getPrice(debtToken);
        uint160 targetSqrtPriceX96 = _priceToSqrtPriceX96(colPrice, debtPrice);
        int24 targetTick = TickMath.getTickAtSqrtRatio(targetSqrtPriceX96);

        if (targetTick == _slot0.tick) return;

        bool movingDown = targetTick < _slot0.tick;
        int24 currentTick = _slot0.tick;
        uint128 currentLiquidity = liquidity;
        uint256 totalLoss = 0;

        while (movingDown ? currentTick > targetTick : currentTick < targetTick) {
            (int24 nextTick, bool initialized) = tickBitmap.nextInitializedTickWithinOneWord(
                currentTick, tickSpacing, movingDown
            );

            // clamp to target
            if (movingDown) {
                if (nextTick < targetTick) nextTick = targetTick;
            } else {
                if (nextTick > targetTick) nextTick = targetTick;
            }

            if (currentLiquidity > 0) {
                uint160 sqrtPriceCurrentX96 = TickMath.getSqrtRatioAtTick(currentTick);
                uint160 sqrtPriceNextX96 = TickMath.getSqrtRatioAtTick(nextTick);

                // collateral = token0 (amount0), debt = token1 (amount1)
                uint256 idealCollateral = SqrtPriceMath.getAmount0Delta(
                    sqrtPriceCurrentX96, sqrtPriceNextX96, currentLiquidity, false
                );
                // idealDebt from the curve: what we should receive for selling idealCollateral
                // at the tick's theoretical price
                uint256 idealDebt = SqrtPriceMath.getAmount1Delta(
                    sqrtPriceCurrentX96, sqrtPriceNextX96, currentLiquidity, false
                );

                if (movingDown && idealCollateral > 0) {
                    // SELL: withdraw collateral from Aave, sell via DEX, repay debt
                    aavePool.withdraw(collateralToken, idealCollateral, address(this));
                    IERC20(collateralToken).approve(address(dex), idealCollateral);
                    uint256 actualDebt = dex.swap(collateralToken, debtToken, idealCollateral);
                    IERC20(debtToken).approve(address(aavePool), actualDebt);
                    aavePool.repay(debtToken, actualDebt, 2, address(this));

                    if (idealDebt > actualDebt) {
                        uint256 loss = idealDebt - actualDebt;
                        lossGrowthGlobalX128 += FullMath.mulDiv(loss, FixedPoint128.Q128, currentLiquidity);
                        totalLoss += loss;
                    }
                } else if (!movingDown && idealDebt > 0) {
                    // BUYBACK: borrow debt from Aave, buy collateral via DEX, supply collateral
                    aavePool.borrow(debtToken, idealDebt, 2, 0, address(this));
                    IERC20(debtToken).approve(address(dex), idealDebt);
                    uint256 actualCollateral = dex.swap(debtToken, collateralToken, idealDebt);
                    IERC20(collateralToken).approve(address(aavePool), actualCollateral);
                    aavePool.supply(collateralToken, actualCollateral, address(this), 0);

                    if (idealCollateral > actualCollateral) {
                        uint256 loss = idealCollateral - actualCollateral;
                        // convert collateral loss to debt terms for accumulator
                        uint256 lossInDebt = FullMath.mulDiv(loss, idealDebt, idealCollateral);
                        lossGrowthGlobalX128 += FullMath.mulDiv(lossInDebt, FixedPoint128.Q128, currentLiquidity);
                        totalLoss += lossInDebt;
                    }
                }
            }

            if (initialized && nextTick != targetTick) {
                int128 liquidityNet = ticks.cross(nextTick, lossGrowthGlobalX128);
                if (movingDown) liquidityNet = -liquidityNet;
                currentLiquidity = LiquidityMath.addDelta(currentLiquidity, liquidityNet);
            }

            currentTick = movingDown ? nextTick - 1 : nextTick;
        }

        slot0.sqrtPriceX96 = targetSqrtPriceX96;
        slot0.tick = targetTick;
        liquidity = currentLiquidity;

        emit Rebalanced(_slot0.tick, targetTick, totalLoss);
    }

    // ══════════════════════════════════════════
    // View Functions
    // ══════════════════════════════════════════

    function getPositionLoss(uint256 tokenId) external view returns (uint128 totalLoss) {
        PositionInfo storage pos = positions[tokenId];
        if (pos.liquidity == 0) return 0;

        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            pos.tickLower, pos.tickUpper, slot0.tick, lossGrowthGlobalX128
        );
        uint128 lossAccrued = uint128(FullMath.mulDiv(
            lossGrowthInsideX128 - pos.lossGrowthInsideLastX128,
            pos.liquidity,
            FixedPoint128.Q128
        ));
        totalLoss = pos.lossOwed + lossAccrued;
    }

    function getPosition(uint256 tokenId) external view returns (PositionInfo memory) {
        return positions[tokenId];
    }

    // ══════════════════════════════════════════
    // Internal Helpers
    // ══════════════════════════════════════════

    /// @dev collateral = token0, debt = token1
    ///   price = token1/token0 = colPriceUSD/debtPriceUSD (large number, e.g. 2000 for ETH/USDC)
    ///   when collateral price drops, price DECREASES, cursor moves DOWN
    ///   position is below cursor → 100% collateral; cursor passes through → sells collateral
    function _computeCollateralAmount(
        int24 tickLower, int24 tickUpper, uint128 liq,
        uint160 sqrtPriceX96, int24 tick
    ) internal pure returns (uint256) {
        uint160 sqrtRatioAX96 = TickMath.getSqrtRatioAtTick(tickLower);
        uint160 sqrtRatioBX96 = TickMath.getSqrtRatioAtTick(tickUpper);

        if (tick >= tickUpper) {
            // cursor above position → 100% collateral (not yet liquidated)
            return SqrtPriceMath.getAmount0Delta(sqrtRatioAX96, sqrtRatioBX96, liq, true);
        } else if (tick >= tickLower) {
            // cursor inside position → partial collateral remaining
            return SqrtPriceMath.getAmount0Delta(sqrtRatioAX96, sqrtPriceX96, liq, true);
        } else {
            // cursor below position → 0% collateral (fully liquidated)
            return 0;
        }
    }

    /// @dev sqrtPriceX96 = sqrt(token1/token0) * 2^96 = sqrt(colPrice/debtPrice) * 2^96
    ///   token0 = collateral, token1 = debt
    ///   price = token1/token0 = how many debt tokens per 1 collateral = colPriceUSD/debtPriceUSD
    function _priceToSqrtPriceX96(uint256 colPrice, uint256 debtPrice) internal pure returns (uint160) {
        uint256 priceX192 = FullMath.mulDiv(colPrice, uint256(1) << 192, debtPrice);
        return uint160(_sqrt(priceX192));
    }

    function _sqrt(uint256 x) internal pure returns (uint256 z) {
        unchecked {
            if (x == 0) return 0;
            z = x;
            uint256 y = x / 2 + 1;
            while (y < z) {
                z = y;
                y = (x / y + y) / 2;
            }
        }
    }
}
