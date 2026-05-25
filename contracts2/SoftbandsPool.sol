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
import './libraries/WadRayMath.sol';
import './PositionNFT.sol';
import './interfaces/IAavePool.sol';

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);
}

interface IOracle {
    function getPrice(address token) external view returns (uint256);
}

/// @title Softbands Pool — tick-based lending with soft liquidations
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
        // Aave-style index snapshots (RAY-scaled, 1e27); ratio of now/open scales obligations on close
        uint128 borrowIndexAtOpen;
        uint128 liquidityIndexAtOpen;
        // Aave scaledBalance snapshots at open: scaledX = rayDiv(actualX, currentIndex).
        // At close we use rayMul(scaledX, currentIndex) — bit-exact what Aave computes internally.
        uint256 scaledDebtAtOpen;
        uint256 scaledColAtOpen;
    }

    // ══════════════════════════════════════════
    // State
    // ══════════════════════════════════════════

    Slot0 public slot0;
    uint256 public lossGrowthGlobalX128;
    uint128 public liquidity;

    mapping(int24 => Tick.Info) public ticks;
    mapping(int16 => uint256) public tickBitmap;
    mapping(uint256 => PositionInfo) public positions; // tokenId -> position

    PositionNFT public positionNFT;

    address public immutable collateralToken;
    address public immutable debtToken;
    uint8 public immutable collateralDecimals;
    uint8 public immutable debtDecimals;
    int24 public immutable tickSpacing;
    uint128 public immutable maxLiquidityPerTick;

    IOracle public oracle;
    IAavePool public aavePool;

    // ══════════════════════════════════════════
    // Auction params
    // ══════════════════════════════════════════

    uint256 public gapThreshold; // ~5e15 (0.5%)
    uint256 public convexityK;   // quadratic coefficient
    uint256 public discountMax;  // cap (e.g. 5e16 = 5%)
    uint256 public immutable liquidationThresholdX18; // hard-liquidation health-factor threshold (1e18 scale)
    /// @notice Headroom kept under Aave's per-asset LTV cap (basis points).
    ///   E.g. buffer=300 -> stay 3% under Aave's cap. lockedLtvBps = aaveLtv − buffer (snapshot at deploy).
    uint16 public immutable safeLtvBufferBps;
    /// @notice Snapshot of Aave's per-asset LTV cap minus our buffer, captured at construction.
    ///   At open, collateralRequired = V3 col / lockedLtv so the position sits at lockedLtv USD-LTV
    ///   on Aave (or lower for tick ranges deeper below the cursor). The auction itself is LTV-agnostic.
    uint16 public immutable lockedLtvBps;
    /// @notice (10000 / lockedLtvBps) × 2^96. Used to inflate V3-natural col by 1/lockedLtv at open.
    ///   For lockedLtvBps == 10000 this is exactly 2^96 -> scaling is identity.
    uint160 public immutable invLtvX96;

    // ══════════════════════════════════════════
    // Events
    // ══════════════════════════════════════════

    event PositionOpened(uint256 indexed tokenId, address indexed owner, int24 tickLower, int24 tickUpper, uint128 liquidity);
    event PositionClosed(uint256 indexed tokenId, address indexed owner, uint128 lossRealized);
    event Filled(address indexed solver, int24 oldTick, int24 newTick, uint256 collateralOut, uint256 debtIn, uint256 lossAccrued);
    event FilledUp(address indexed solver, int24 oldTick, int24 newTick, uint256 debtOut, uint256 collateralIn, uint256 lossAccrued);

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
        address _aavePool,
        uint256 _gapThreshold,
        uint256 _convexityK,
        uint256 _discountMax,
        uint256 _liquidationThresholdX18,
        uint16 _safeLtvBufferBps
    ) {
        require(_safeLtvBufferBps <= 10000, 'BUF');
        collateralToken = _collateralToken;
        debtToken = _debtToken;
        collateralDecimals = IERC20(_collateralToken).decimals();
        debtDecimals = IERC20(_debtToken).decimals();
        tickSpacing = _tickSpacing;
        oracle = IOracle(_oracle);
        aavePool = IAavePool(_aavePool);
        gapThreshold = _gapThreshold;
        convexityK = _convexityK;
        discountMax = _discountMax;
        liquidationThresholdX18 = _liquidationThresholdX18;
        safeLtvBufferBps = _safeLtvBufferBps;
        // Snapshot Aave's LTV cap for the collateral asset; lock the protocol's effective cap.
        uint256 aaveLtv = IAavePool(_aavePool).getConfiguration(_collateralToken) & 0xFFFF;
        require(aaveLtv > _safeLtvBufferBps, 'LTV');
        lockedLtvBps = uint16(aaveLtv - _safeLtvBufferBps);
        invLtvX96 = uint160(FullMath.mulDiv(10000, uint256(1) << 96, lockedLtvBps));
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
    ) external lock returns (uint256 tokenId, uint256 collateralRequired, uint256 debtBorrowed) {
        require(amount > 0, 'IL');
        require(tickLower < tickUpper, 'TLU');
        require(tickLower % tickSpacing == 0 && tickUpper % tickSpacing == 0, 'TS');
        require(tickLower >= TickMath.MIN_TICK && tickUpper <= TickMath.MAX_TICK, 'TLM');

        Slot0 memory _slot0 = slot0;
        require(_slot0.tick >= tickUpper, 'TUC');

        // V3 amounts at requested liquidity (read-only). Cursor is above tickUpper, so col is full-range.
        uint160 sqrtA = TickMath.getSqrtRatioAtTick(tickLower);
        uint160 sqrtB = TickMath.getSqrtRatioAtTick(tickUpper);
        uint256 v3Col = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, amount, true);
        debtBorrowed = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, amount, true);
        // Borrower deposits the inflated amount so the pool's Aave USD-LTV stays at lockedLtv.
        collateralRequired = _scaleCol(v3Col);

        tokenId = positionNFT.mint(msg.sender);

        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            tickLower, tickUpper, _slot0.tick, lossGrowthGlobalX128
        );

        _updateTicks(tickLower, tickUpper, int128(amount), _slot0);

        uint256 currentBorrowIdx_ = aavePool.getReserveNormalizedVariableDebt(debtToken);
        uint256 currentLiqIdx_    = aavePool.getReserveNormalizedIncome(collateralToken);
        positions[tokenId] = PositionInfo({
            tickLower: tickLower,
            tickUpper: tickUpper,
            liquidity: amount,
            lossGrowthInsideLastX128: lossGrowthInsideX128,
            borrowIndexAtOpen: SafeCast.toUint128(aavePool.getReserveNormalizedVariableDebt(debtToken)),
            liquidityIndexAtOpen: SafeCast.toUint128(aavePool.getReserveNormalizedIncome(collateralToken)),
            scaledDebtAtOpen: WadRayMath.rayDiv(debtBorrowed,        currentBorrowIdx_),
            scaledColAtOpen:  WadRayMath.rayDiv(collateralRequired,  currentLiqIdx_)
        });

        if (collateralRequired > 0) {
            require(IERC20(collateralToken).transferFrom(msg.sender, address(this), collateralRequired), 'TF');
            IERC20(collateralToken).approve(address(aavePool), collateralRequired);
            aavePool.supply(collateralToken, collateralRequired, address(this), 0);
        }

        if (debtBorrowed > 0) {
            aavePool.borrow(debtToken, debtBorrowed, 2, 0, address(this));
            require(IERC20(debtToken).transfer(msg.sender, debtBorrowed), 'TF');
        }

        emit PositionOpened(tokenId, msg.sender, tickLower, tickUpper, amount);
    }

    function closePosition(uint256 tokenId) external lock returns (uint256 collateralReturned, uint128 lossRealized) {
        require(positionNFT.ownerOf(tokenId) == msg.sender, 'NO');
        (collateralReturned, lossRealized, ) = _close(tokenId, msg.sender, true);
    }

    /// @dev Shared close path. Used by `closePosition` (deductLoss=true) and `liquidate` (deductLoss=false).
    ///   `counterparty` is who pays the debt and receives the collateral.
    function _close(uint256 tokenId, address counterparty, bool deductLoss)
        internal
        returns (uint256 collateralReturned, uint128 lossRealized, uint256 debtToRepay)
    {
        PositionInfo storage pos = positions[tokenId];
        require(pos.liquidity > 0, 'NE');

        Slot0 memory _slot0 = slot0;
        uint128 amount = pos.liquidity;

        // accrue loss
        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            pos.tickLower, pos.tickUpper, _slot0.tick, lossGrowthGlobalX128
        );
        lossRealized = SafeCast.toUint128(FullMath.mulDiv(
            lossGrowthInsideX128 - pos.lossGrowthInsideLastX128,
            amount,
            FixedPoint128.Q128
        ));

        // Aave-aligned debt: full claim = rayMul(scaledDebtAtOpen, currentIdx), then V3-fraction remaining.
        uint256 nominalDebt = _computeRemainingDebt(
            pos.tickLower, pos.tickUpper, amount, _slot0.sqrtPriceX96, _slot0.tick
        );
        uint160 sqrtA = TickMath.getSqrtRatioAtTick(pos.tickLower);
        uint160 sqrtB = TickMath.getSqrtRatioAtTick(pos.tickUpper);
        uint256 v3DebtAtOpen = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, amount, true);
        uint256 fullDebt = WadRayMath.rayMul(
            pos.scaledDebtAtOpen,
            aavePool.getReserveNormalizedVariableDebt(debtToken)
        );
        debtToRepay = v3DebtAtOpen == 0
            ? 0
            : FullMath.mulDiv(fullDebt, nominalDebt, v3DebtAtOpen);

        _updateTicks(pos.tickLower, pos.tickUpper, -int128(amount), _slot0);

        uint256 v3ColAtOpen = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, amount, true);
        uint256 v3ColRemaining = _computeCollateralAmount(
            pos.tickLower, pos.tickUpper, amount, _slot0.sqrtPriceX96, _slot0.tick
        );
        uint256 nominalCol = _scaleCol(v3ColAtOpen) - v3ColAtOpen + v3ColRemaining;
        uint256 fullColClaim = WadRayMath.rayMul(
            pos.scaledColAtOpen,
            aavePool.getReserveNormalizedIncome(collateralToken)
        );
        uint256 scaledColDenom = _scaleCol(v3ColAtOpen);
        uint256 fullCollateral = scaledColDenom == 0
            ? 0
            : FullMath.mulDiv(fullColClaim, nominalCol, scaledColDenom);
        if (deductLoss) {
            uint256 colPrice = oracle.getPrice(collateralToken);
            uint256 debtPrice = oracle.getPrice(debtToken);
            uint256 lossInCollateral = _debtToCol(lossRealized, colPrice, debtPrice);
            collateralReturned = fullCollateral > lossInCollateral ? fullCollateral - lossInCollateral : 0;
        } else {
            collateralReturned = fullCollateral;
        }

        // cleanup
        delete positions[tokenId];
        positionNFT.burn(tokenId);

        // counterparty must repay remaining debt before receiving collateral
        if (debtToRepay > 0) {
            require(IERC20(debtToken).transferFrom(counterparty, address(this), debtToRepay), 'TF');
            IERC20(debtToken).approve(address(aavePool), debtToRepay);
            aavePool.repay(debtToken, debtToRepay, 2, address(this));
        }

        if (collateralReturned > 0) {
            aavePool.withdraw(collateralToken, collateralReturned, counterparty);
        }

        if (deductLoss) emit PositionClosed(tokenId, counterparty, lossRealized);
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
    // Auction
    // ══════════════════════════════════════════

    /// @param maxCollateralOut Cap on collateral received, in actual ERC-20 units
    ///   (= V3 amount0 / lockedLtv). Returned `collateralOut` is in the same units.
    function fill(uint256 maxCollateralOut, uint160 maxSqrtPriceX96)
        external lock returns (uint256 collateralOut, uint256 debtIn)
    {
        return _fill(true, maxCollateralOut, maxSqrtPriceX96);
    }

    /// @param maxDebtOut Cap on debt received, in V3-natural units (= actual; debt isn't scaled).
    ///   Returned `collateralIn` is in actual ERC-20 col units (scaled).
    function fillUp(uint256 maxDebtOut, uint160 minSqrtPriceX96)
        external lock returns (uint256 debtOut, uint256 collateralIn)
    {
        return _fill(false, maxDebtOut, minSqrtPriceX96);
    }

    /// @dev Unified auction loop. `down=true`: cursor moves down, solver buys collateral.
    ///   `down=false`: cursor moves up, solver buys debt.
    ///   Returns (amountOut, amountIn) where:
    ///     down=true:  amountOut = collateral sold, amountIn = debt received
    ///     down=false: amountOut = debt sold,       amountIn = collateral received
    function _fill(bool down, uint256 maxAmount, uint160 solverLimit)
        internal returns (uint256 amountOut, uint256 amountIn)
    {
        Slot0 memory _slot0 = slot0;
        uint256 colPrice = oracle.getPrice(collateralToken);
        uint256 debtPrice = oracle.getPrice(debtToken);
        uint160 oracleSqrt = _priceToSqrtPriceX96(colPrice, debtPrice);

        uint256 gap = down
            ? _computeGap(oracleSqrt, _slot0.sqrtPriceX96)
            : _computeGap(_slot0.sqrtPriceX96, oracleSqrt);
        require(gap > gapThreshold, 'GapTooSmall');

        uint160 limit = down
            ? (oracleSqrt > solverLimit ? oracleSqrt : solverLimit)
            : (oracleSqrt < solverLimit ? oracleSqrt : solverLimit);
        require(down ? limit <  _slot0.sqrtPriceX96 : limit > _slot0.sqrtPriceX96, 'NoGap');

        uint256 fillFactor = 1e18 - _computeDiscount(gap);

        int24 currentTick = _slot0.tick;
        uint160 currentSqrt = _slot0.sqrtPriceX96;
        uint128 currentLiquidity = liquidity;
        uint256 totalLoss;

        while (
            (down ? currentSqrt > limit : currentSqrt < limit) && amountOut < maxAmount
        ) {
            (int24 nextTick, bool initialized) = tickBitmap.nextInitializedTickWithinOneWord(
                currentTick, tickSpacing, down
            );
            uint160 nextSqrt = TickMath.getSqrtRatioAtTick(nextTick);
            nextSqrt = down
                ? (nextSqrt < limit ? limit : nextSqrt)
                : (nextSqrt > limit ? limit : nextSqrt);

            if (currentLiquidity > 0) {
                (uint256 stepOut, uint256 stepIdealIn, uint160 newNextSqrt, bool isPartial) =
                    _computeStep(currentSqrt, nextSqrt, currentLiquidity, down, maxAmount - amountOut);

                uint256 stepActualIn = FullMath.mulDiv(stepIdealIn, fillFactor, 1e18);

                if (stepOut > 0 && stepActualIn > 0) {
                    if (down) _settleDown(stepOut, stepActualIn);
                    else      _settleUp(stepActualIn, stepOut);
                }

                amountOut += stepOut;
                amountIn += stepActualIn;

                uint256 diff = stepIdealIn - stepActualIn;
                if (diff > 0) {
                    uint256 lossInDebt = down
                        ? diff
                        : _colToDebt(diff, colPrice, debtPrice);
                    lossGrowthGlobalX128 += FullMath.mulDiv(lossInDebt, FixedPoint128.Q128, currentLiquidity);
                    totalLoss += lossInDebt;
                }

                if (isPartial) {
                    nextSqrt = newNextSqrt;
                    initialized = false;
                }
            }

            uint160 boundarySqrt = TickMath.getSqrtRatioAtTick(nextTick);
            if (initialized && nextSqrt == boundarySqrt) {
                int128 liquidityNet = ticks.cross(nextTick, lossGrowthGlobalX128);
                currentLiquidity = LiquidityMath.addDelta(
                    currentLiquidity, down ? -liquidityNet : liquidityNet
                );
            }

            currentSqrt = nextSqrt;
            currentTick = (nextSqrt == boundarySqrt)
                ? (down ? nextTick - 1 : nextTick)
                : TickMath.getTickAtSqrtRatio(nextSqrt);
        }

        slot0.sqrtPriceX96 = currentSqrt;
        slot0.tick = currentTick;
        liquidity = currentLiquidity;

        if (down) emit Filled(msg.sender, _slot0.tick, currentTick, amountOut, amountIn, totalLoss);
        else      emit FilledUp(msg.sender, _slot0.tick, currentTick, amountOut, amountIn, totalLoss);
    }

    /// @dev Returns (stepOut, stepIdealIn, newNextSqrt, isPartial).
    ///   For down: out=collateral(amount0), in=debt(amount1).
    ///   For up:   out=debt(amount1),       in=collateral(amount0).
    function _computeStep(
        uint160 currentSqrt, uint160 nextSqrt, uint128 liq, bool down, uint256 budget
    ) internal pure returns (uint256 stepOut, uint256 stepIdealIn, uint160 newNextSqrt, bool isPartial) {
        // stepOut: round DOWN; stepIdealIn: round UP — protocol-favoring.
        stepOut = down
            ? SqrtPriceMath.getAmount0Delta(currentSqrt, nextSqrt, liq, false)
            : SqrtPriceMath.getAmount1Delta(currentSqrt, nextSqrt, liq, false);
        stepIdealIn = down
            ? SqrtPriceMath.getAmount1Delta(currentSqrt, nextSqrt, liq, true)
            : SqrtPriceMath.getAmount0Delta(currentSqrt, nextSqrt, liq, true);

        if (stepOut > budget) {
            stepIdealIn = FullMath.mulDiv(stepIdealIn, budget, stepOut);
            stepOut = budget;
            newNextSqrt = SqrtPriceMath.getNextSqrtPriceFromInput(
                currentSqrt, liq, stepOut, down
            );
            isPartial = true;
        }
    }

    /// @dev fill (down): solver pays debt -> pool repays Aave -> pool withdraws collateral -> solver
    function _settleDown(uint256 colOut, uint256 debtIn) internal {
        IERC20(debtToken).transferFrom(msg.sender, address(this), debtIn);
        IERC20(debtToken).approve(address(aavePool), debtIn);
        aavePool.repay(debtToken, debtIn, 2, address(this));
        aavePool.withdraw(collateralToken, colOut, msg.sender);
    }

    /// @dev fillUp (up): solver pays collateral -> pool supplies -> pool borrows debt -> solver
    function _settleUp(uint256 colIn, uint256 debtOut) internal {
        IERC20(collateralToken).transferFrom(msg.sender, address(this), colIn);
        IERC20(collateralToken).approve(address(aavePool), colIn);
        aavePool.supply(collateralToken, colIn, address(this), 0);
        // borrow on pool's behalf; real Aave sends funds to msg.sender (pool), then forward to solver
        aavePool.borrow(debtToken, debtOut, 2, 0, address(this));
        require(IERC20(debtToken).transfer(msg.sender, debtOut), 'TF');
    }

    /// @dev gap = max(0, 1 - lower²/upper²) ≈ 1 - oraclePrice/cursorPrice in 1e18 scale
    function _computeGap(uint160 lowerSqrtX96, uint160 upperSqrtX96) internal pure returns (uint256) {
        if (lowerSqrtX96 >= upperSqrtX96) return 0;
        uint256 ratio = FullMath.mulDiv(uint256(lowerSqrtX96), 1e18, uint256(upperSqrtX96));
        ratio = FullMath.mulDiv(ratio, ratio, 1e18);
        return ratio < 1e18 ? 1e18 - ratio : 0;
    }

    /// @dev discount(g) = min(discountMax, g + k * max(0, g - threshold)²)
    ///   All quantities are 1e18 fixed-point
    function _computeDiscount(uint256 gap) internal view returns (uint256) {
        uint256 d = gap;
        if (gap > gapThreshold) {
            uint256 excess = gap - gapThreshold;
            // excess² in 1e18 scale, then × k / 1e18 — keeps the result in 1e18.
            uint256 excessSq = FullMath.mulDiv(excess, excess, 1e18);
            d += FullMath.mulDiv(convexityK, excessSq, 1e18);
        }
        return d > discountMax ? discountMax : d;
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
        uint128 lossAccrued = SafeCast.toUint128(FullMath.mulDiv(
            lossGrowthInsideX128 - pos.lossGrowthInsideLastX128,
            pos.liquidity,
            FixedPoint128.Q128
        ));
        totalLoss = lossAccrued;
    }

    function getPosition(uint256 tokenId) external view returns (PositionInfo memory) {
        return positions[tokenId];
    }

    struct PositionState {
        uint256 collateral;          // nominal collateral principal at current cursor (raw token0)
        uint256 debt;                // nominal debt principal at current cursor (raw token1)
        uint256 accumulatedLoss;     // realized loss from auction, in raw debt units
        uint256 collateralInterest;  // accrued supply interest on `collateral`, in raw token0
        uint256 debtInterest;        // accrued borrow interest on `debt`, in raw token1
    }

    function getPositionState(uint256 tokenId) public view returns (PositionState memory state) {
        PositionInfo storage pos = positions[tokenId];
        if (pos.liquidity == 0) return state;

        Slot0 memory _slot0 = slot0;

        // What the borrower can claim back: pool's Aave aTokens for this position
        //   = inflated_at_open − cumulative V3-col taken via fills
        //   = (1/lockedLtv − 1) × v3ColAtOpen + v3ColRemaining
        uint160 sqrtA = TickMath.getSqrtRatioAtTick(pos.tickLower);
        uint160 sqrtB = TickMath.getSqrtRatioAtTick(pos.tickUpper);
        uint256 v3ColAtOpen = SqrtPriceMath.getAmount0Delta(sqrtA, sqrtB, pos.liquidity, true);
        uint256 v3ColRemaining = _computeCollateralAmount(
            pos.tickLower, pos.tickUpper, pos.liquidity, _slot0.sqrtPriceX96, _slot0.tick
        );
        state.collateral = _scaleCol(v3ColAtOpen) - v3ColAtOpen + v3ColRemaining;
        state.debt = _computeRemainingDebt(
            pos.tickLower, pos.tickUpper, pos.liquidity, _slot0.sqrtPriceX96, _slot0.tick
        );

        uint256 lossGrowthInsideX128 = ticks.getLossGrowthInside(
            pos.tickLower, pos.tickUpper, _slot0.tick, lossGrowthGlobalX128
        );
        uint256 lossAccrued = FullMath.mulDiv(
            lossGrowthInsideX128 - pos.lossGrowthInsideLastX128,
            pos.liquidity,
            FixedPoint128.Q128
        );
        state.accumulatedLoss = lossAccrued;

        uint256 v3DebtAtOpen = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, pos.liquidity, true);
        uint256 fullDebt = WadRayMath.rayMul(pos.scaledDebtAtOpen, aavePool.getReserveNormalizedVariableDebt(debtToken));
        uint256 fullCol  = WadRayMath.rayMul(pos.scaledColAtOpen,  aavePool.getReserveNormalizedIncome(collateralToken));
        uint256 debtWithInterest = v3DebtAtOpen == 0
            ? 0
            : FullMath.mulDiv(fullDebt, state.debt, v3DebtAtOpen);
        uint256 scaledColDenom = _scaleCol(v3ColAtOpen);
        uint256 colWithInterest = scaledColDenom == 0
            ? 0
            : FullMath.mulDiv(fullCol, state.collateral, scaledColDenom);
        state.debtInterest       = debtWithInterest > state.debt       ? debtWithInterest - state.debt       : 0;
        state.collateralInterest = colWithInterest  > state.collateral ? colWithInterest  - state.collateral : 0;
    }

    /// @notice Health factor = realCollateral_inDebt × 1e18 / realDebt_inDebt.
    ///   realCol  = collateral + collateralInterest − debtToCol(accumulatedLoss)
    ///   realDebt = debt + debtInterest
    function getHealthFactor(uint256 tokenId) public view returns (uint256 healthFactorX18) {
        PositionState memory s = getPositionState(tokenId);
        uint256 totalDebt = s.debt + s.debtInterest;
        if (totalDebt == 0) return type(uint256).max;

        uint256 colPrice = oracle.getPrice(collateralToken);
        uint256 debtPrice = oracle.getPrice(debtToken);
        uint256 lossInCol = _debtToCol(s.accumulatedLoss, colPrice, debtPrice);
        uint256 fullCol = s.collateral + s.collateralInterest;
        uint256 realCol = fullCol > lossInCol ? fullCol - lossInCol : 0;

        healthFactorX18 = FullMath.mulDiv(_colToDebt(realCol, colPrice, debtPrice), 1e18, totalDebt);
    }

    // ══════════════════════════════════════════
    // Hard Liquidation
    // ══════════════════════════════════════════

    event PositionLiquidated(
        uint256 indexed tokenId,
        address indexed owner,
        address indexed liquidator,
        uint256 collateralSeized,
        uint256 debtPaid,
        uint128 lossWiped,
        uint256 healthFactorX18
    );

    /// @notice Permissionlessly close an unhealthy position. Liquidator pays full debt,
    ///   receives full collateral (no loss deduction), profiting from the HF spread.
    function liquidate(uint256 tokenId)
        external lock
        returns (uint256 collateralSeized, uint128 lossWiped, uint256 debtPaid)
    {
        address owner = positionNFT.ownerOf(tokenId);
        uint256 hf = getHealthFactor(tokenId);
        require(hf < liquidationThresholdX18, 'Healthy');
        (collateralSeized, lossWiped, debtPaid) = _close(tokenId, msg.sender, false);
        emit PositionLiquidated(tokenId, owner, msg.sender, collateralSeized, debtPaid, lossWiped, hf);
    }

    // ══════════════════════════════════════════
    // Internal Helpers
    // ══════════════════════════════════════════

    /// @dev collateral = token0, debt = token1
    ///   price = token1/token0 = colPriceUSD/debtPriceUSD
    function _computeCollateralAmount(
        int24 tickLower, int24 tickUpper, uint128 liq,
        uint160 sqrtPriceX96, int24 tick
    ) internal pure returns (uint256) {
        uint160 sqrtRatioAX96 = TickMath.getSqrtRatioAtTick(tickLower);
        uint160 sqrtRatioBX96 = TickMath.getSqrtRatioAtTick(tickUpper);

        if (tick >= tickUpper) {
            // cursor above position -> 100% V3-curve collateral
            return SqrtPriceMath.getAmount0Delta(sqrtRatioAX96, sqrtRatioBX96, liq, true);
        } else if (tick >= tickLower) {
            // cursor inside position -> partial V3-curve collateral remaining
            return SqrtPriceMath.getAmount0Delta(sqrtRatioAX96, sqrtPriceX96, liq, true);
        } else {
            // cursor below position -> 0% (fully liquidated)
            return 0;
        }
    }

    /// @dev Debt remaining on Aave for this position (= what user must repay at close)
    ///   cursor above position: full debt remaining (auction hasn't repaid anything)
    ///   cursor inside: partial — auction repaid the upper portion already
    ///   cursor below: 0 — auction fully repaid
    function _computeRemainingDebt(
        int24 tickLower, int24 tickUpper, uint128 liq,
        uint160 sqrtPriceX96, int24 tick
    ) internal pure returns (uint256) {
        uint160 sqrtRatioAX96 = TickMath.getSqrtRatioAtTick(tickLower);
        uint160 sqrtRatioBX96 = TickMath.getSqrtRatioAtTick(tickUpper);

        // Round UP — debt the user owes back to the pool (favors protocol)
        if (tick >= tickUpper) {
            return SqrtPriceMath.getAmount1Delta(sqrtRatioAX96, sqrtRatioBX96, liq, true);
        } else if (tick >= tickLower) {
            return SqrtPriceMath.getAmount1Delta(sqrtRatioAX96, sqrtPriceX96, liq, true);
        } else {
            return 0;
        }
    }

    /// @dev sqrtPriceX96 = sqrt(token1_raw / token0_raw) * 2^96 with raw token units.
    ///   ratio = (1/debtPrice * 10^debtDec) / (1/colPrice * 10^colDec)
    ///         = (colPrice * 10^debtDec) / (debtPrice * 10^colDec)
    ///   Assumes colPrice and debtPrice share the same scale (e.g. both 1e18).
    function _priceToSqrtPriceX96(uint256 colPrice, uint256 debtPrice) internal view returns (uint160) {
        uint256 num = colPrice * (10 ** debtDecimals);
        uint256 den = debtPrice * (10 ** collateralDecimals);
        uint256 priceX192 = FullMath.mulDiv(num, uint256(1) << 192, den);
        return uint160(_sqrt(priceX192));
    }

    /// @dev Convert raw collateral -> equivalent raw debt at oracle prices (decimal-aware).
    ///   USD/rawCol = colPrice/10^colDec, USD/rawDebt = debtPrice/10^debtDec
    ///   debtRaw = colRaw * (colPrice * 10^debtDec) / (debtPrice * 10^colDec)
    function _colToDebt(uint256 colAmount, uint256 colPrice, uint256 debtPrice) internal view returns (uint256) {
        return FullMath.mulDiv(
            colAmount,
            colPrice * (10 ** debtDecimals),
            debtPrice * (10 ** collateralDecimals)
        );
    }

    function _debtToCol(uint256 debtAmount, uint256 colPrice, uint256 debtPrice) internal view returns (uint256) {
        return FullMath.mulDiv(
            debtAmount,
            debtPrice * (10 ** collateralDecimals),
            colPrice * (10 ** debtDecimals)
        );
    }

    function getEffectiveLtvCapBps() public view returns (uint256) {
        return lockedLtvBps;
    }

    function _scaleCol(uint256 v3Amount) internal view returns (uint256) {
        return FullMath.mulDiv(v3Amount, invLtvX96, uint256(1) << 96);
    }


    // TODO: Remove when oracle also return in sqrt price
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
