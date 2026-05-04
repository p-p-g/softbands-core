// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.0;

import './libraries/TickMath.sol';
import './libraries/FullMath.sol';
import './interfaces/IUniswapV3PoolMinimal.sol';

interface IERC20Metadata {
    function decimals() external view returns (uint8);
}

/// @title Uniswap V3 TWAP Oracle
/// @notice Reads a Uniswap V3 pool's `observe()` cumulative ticks over a 10-minute window
///   and exposes both:
///     - getSqrtPriceX96(): Q64.96 sqrt price (raw V3 format)
///     - getPrice(token):   IOracle-compatible USD price (1e18 scale, numeraire = $1)
contract UniswapV3TWAPOracle {
    uint32 public constant TWAP_WINDOW = 600; // 10 minutes

    IUniswapV3PoolMinimal public immutable pool;
    address public immutable numeraire;
    address public immutable token0;
    address public immutable token1;
    uint8 public immutable decimals0;
    uint8 public immutable decimals1;

    constructor(address _pool, address _numeraire) {
        pool = IUniswapV3PoolMinimal(_pool);
        token0 = IUniswapV3PoolMinimal(_pool).token0();
        token1 = IUniswapV3PoolMinimal(_pool).token1();
        require(_numeraire == token0 || _numeraire == token1, 'BadNumeraire');
        numeraire = _numeraire;
        decimals0 = IERC20Metadata(token0).decimals();
        decimals1 = IERC20Metadata(token1).decimals();
    }

    /// @notice Time-averaged sqrtPriceX96 over TWAP_WINDOW. Same Q64.96 format as Uniswap V3 slot0.
    function getSqrtPriceX96() public view returns (uint160) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        secondsAgos[1] = 0;
        (int56[] memory tickCumulatives, ) = pool.observe(secondsAgos);
        int56 tickDiff = tickCumulatives[1] - tickCumulatives[0];
        int56 secondsAgo = int56(uint56(TWAP_WINDOW));
        int24 avgTick = int24(tickDiff / secondsAgo);
        // Solidity truncates toward zero; Uniswap rounds toward -inf (matches OracleLibrary.consult).
        if (tickDiff < 0 && (tickDiff % secondsAgo != 0)) avgTick--;
        return TickMath.getSqrtRatioAtTick(avgTick);
    }

    /// @notice IOracle-compatible USD price (1e18 scale). Numeraire = $1; other token derived from TWAP.
    function getPrice(address token) external view returns (uint256) {
        if (token == numeraire) return 1e18;
        require(token == token0 || token == token1, 'UnknownToken');

        uint160 sqrtX96 = getSqrtPriceX96();
        uint256 priceX192 = uint256(sqrtX96) * uint256(sqrtX96);
        uint256 Q192 = uint256(1) << 192;

        if (token == token1 && numeraire == token0) {
            // price of 1 whole token1 in token0 (=$1) units, scaled to 1e18:
            //   = (token0_raw / token1_raw) × (10^d1 / 10^d0) × 1e18
            //   = (Q192 / priceX192) × (10^d1 / 10^d0) × 1e18
            return FullMath.mulDiv(Q192, 1e18 * (10 ** decimals1), priceX192 * (10 ** decimals0));
        } else {
            // token == token0, numeraire == token1
            // price of 1 whole token0 in token1 (=$1), scaled to 1e18:
            //   = (token1_raw / token0_raw) × (10^d0 / 10^d1) × 1e18
            //   = (priceX192 / Q192) × (10^d0 / 10^d1) × 1e18
            return FullMath.mulDiv(priceX192, 1e18 * (10 ** decimals0), Q192 * (10 ** decimals1));
        }
    }
}
