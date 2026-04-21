// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.0;

import './LiquidityMath.sol';

/// @title Tick management for Softbands protocol
/// @notice Simplified from Uniswap V3 Tick.sol:
///   - Single lossGrowthOutside instead of two feeGrowthOutside
///   - No oracle-related fields (tickCumulative, secondsPerLiquidity, seconds)
library Tick {
    struct Info {
        uint128 liquidityGross;
        int128 liquidityNet;
        uint256 lossGrowthOutsideX128;
        bool initialized;
    }

    function tickSpacingToMaxLiquidityPerTick(int24 tickSpacing) internal pure returns (uint128) {
        unchecked {
            int24 minTick = (-887272 / tickSpacing) * tickSpacing;
            int24 maxTick = -minTick;
            uint24 numTicks = uint24((maxTick - minTick) / tickSpacing) + 1;
            return type(uint128).max / numTicks;
        }
    }

    function update(
        mapping(int24 => Tick.Info) storage self,
        int24 tick,
        int24 tickCurrent,
        int128 liquidityDelta,
        uint256 lossGrowthGlobalX128,
        bool upper,
        uint128 maxLiquidity
    ) internal returns (bool flipped) {
        Tick.Info storage info = self[tick];

        uint128 liquidityGrossBefore = info.liquidityGross;
        uint128 liquidityGrossAfter = LiquidityMath.addDelta(liquidityGrossBefore, liquidityDelta);

        require(liquidityGrossAfter <= maxLiquidity, 'LO');

        flipped = (liquidityGrossAfter == 0) != (liquidityGrossBefore == 0);

        if (liquidityGrossBefore == 0) {
            // initialize tick
            if (tick <= tickCurrent) {
                info.lossGrowthOutsideX128 = lossGrowthGlobalX128;
            }
            info.initialized = true;
        }

        info.liquidityGross = liquidityGrossAfter;
        info.liquidityNet = upper
            ? int128(int256(info.liquidityNet) - liquidityDelta)
            : int128(int256(info.liquidityNet) + liquidityDelta);
    }

    function cross(
        mapping(int24 => Tick.Info) storage self,
        int24 tick,
        uint256 lossGrowthGlobalX128
    ) internal returns (int128 liquidityNet) {
        unchecked {
            Tick.Info storage info = self[tick];
            info.lossGrowthOutsideX128 = lossGrowthGlobalX128 - info.lossGrowthOutsideX128;
            liquidityNet = info.liquidityNet;
        }
    }

    function getLossGrowthInside(
        mapping(int24 => Tick.Info) storage self,
        int24 tickLower,
        int24 tickUpper,
        int24 tickCurrent,
        uint256 lossGrowthGlobalX128
    ) internal view returns (uint256 lossGrowthInsideX128) {
        unchecked {
            Info storage lower = self[tickLower];
            Info storage upper = self[tickUpper];

            uint256 lossGrowthBelowX128 = tickCurrent >= tickLower
                ? lower.lossGrowthOutsideX128
                : lossGrowthGlobalX128 - lower.lossGrowthOutsideX128;

            uint256 lossGrowthAboveX128 = tickCurrent < tickUpper
                ? upper.lossGrowthOutsideX128
                : lossGrowthGlobalX128 - upper.lossGrowthOutsideX128;

            lossGrowthInsideX128 = lossGrowthGlobalX128 - lossGrowthBelowX128 - lossGrowthAboveX128;
        }
    }
}
