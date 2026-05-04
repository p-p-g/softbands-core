// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import '../interfaces/IUniswapV3PoolMinimal.sol';

/// @notice Mock Uniswap V3 pool exposing just enough surface for the TWAP oracle.
///   Tests set the average tick directly via setAvgTick(); observe() generates
///   cumulatives such that (cum[end] - cum[start]) / window == avgTick.
contract MockUniswapV3Pool is IUniswapV3PoolMinimal {
    address public override token0;
    address public override token1;
    int56 public avgTickStored;

    // Raw-cumulative override: when useRawCumulatives is true, observe() returns
    // [rawCumOld, rawCumNow] verbatim instead of generating from avgTickStored.
    // Used to test specific tickDiff values (e.g. negative, non-divisible) for rounding bugs.
    bool public useRawCumulatives;
    int56 public rawCumOld;
    int56 public rawCumNow;

    constructor(address _token0, address _token1) {
        token0 = _token0;
        token1 = _token1;
    }

    function setAvgTick(int24 tick) external {
        avgTickStored = int56(tick);
        useRawCumulatives = false;
    }

    function setRawCumulatives(int56 _cumOld, int56 _cumNow) external {
        rawCumOld = _cumOld;
        rawCumNow = _cumNow;
        useRawCumulatives = true;
    }

    function observe(uint32[] calldata secondsAgos)
        external view override
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        tickCumulatives = new int56[](secondsAgos.length);
        secondsPerLiquidityCumulativeX128s = new uint160[](secondsAgos.length);
        if (useRawCumulatives) {
            // assumes secondsAgos = [window, 0] — exactly what the oracle queries
            tickCumulatives[0] = rawCumOld;
            tickCumulatives[1] = rawCumNow;
            return (tickCumulatives, secondsPerLiquidityCumulativeX128s);
        }
        // For [window, 0]: tc[0] = 0, tc[1] = avgTick × window
        //   ⇒ (tc[1] - tc[0]) / window = avgTick
        // Generalize: tc[i] = avgTick × (window - secondsAgos[i])
        uint32 window = secondsAgos[0];
        for (uint256 i = 0; i < secondsAgos.length; i++) {
            tickCumulatives[i] = avgTickStored * int56(uint56(window - secondsAgos[i]));
        }
    }
}
