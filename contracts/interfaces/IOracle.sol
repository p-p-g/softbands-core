// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

interface IOracle {
    function getPrice(address token) external view returns (uint256);
    function hasPriceSet(address token) external view returns (bool);
}
