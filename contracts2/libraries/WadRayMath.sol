// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

library WadRayMath {
    uint256 internal constant RAY = 1e27;
    uint256 internal constant HALF_RAY = 0.5e27;

    function rayDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        require(b != 0, 'ZD');
        return (a * RAY + b / 2) / b;
    }

    function rayMul(uint256 a, uint256 b) internal pure returns (uint256) {
        if (a == 0 || b == 0) return 0;
        return (a * b + HALF_RAY) / RAY;
    }
}
