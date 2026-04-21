// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.0;

import './FullMath.sol';
import './FixedPoint128.sol';

/// @title Position management for Softbands protocol
/// @notice Simplified from Uniswap V3 Position.sol:
///   - Single lossGrowthInsideLast instead of two feeGrowthInsideLast
///   - lossOwed instead of tokensOwed0/tokensOwed1
library Position {
    struct Info {
        uint128 liquidity;
        uint256 lossGrowthInsideLastX128;
        uint128 lossOwed;
    }

    function get(
        mapping(bytes32 => Info) storage self,
        address owner,
        int24 tickLower,
        int24 tickUpper
    ) internal view returns (Position.Info storage position) {
        position = self[keccak256(abi.encodePacked(owner, tickLower, tickUpper))];
    }

    function update(
        Info storage self,
        int128 liquidityDelta,
        uint256 lossGrowthInsideX128
    ) internal {
        Info memory _self = self;

        if (_self.liquidity > 0) {
            uint128 lossAccrued = uint128(
                FullMath.mulDiv(
                    lossGrowthInsideX128 - _self.lossGrowthInsideLastX128,
                    _self.liquidity,
                    FixedPoint128.Q128
                )
            );
            self.lossOwed += lossAccrued;
        }

        if (liquidityDelta != 0) {
            self.liquidity = liquidityDelta > 0
                ? _self.liquidity + uint128(liquidityDelta)
                : _self.liquidity - uint128(-liquidityDelta);
        }

        self.lossGrowthInsideLastX128 = lossGrowthInsideX128;
    }
}
