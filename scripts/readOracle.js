// Read the deployed UniswapV3TWAPOracle on Arbitrum.
//
// Usage:
//   npx hardhat run scripts/readOracle.js --network arbitrum
//
// Reads address + collateral/debt from deployedAddresses-arbitrum.json
// and prints both the sqrtPriceX96 and the human-readable USD prices.

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const cfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "deployedAddresses-arbitrum.json"))
  );

  const oracle = await ethers.getContractAt("UniswapV3TWAPOracle", cfg.oracle);

  console.log(`Oracle:    ${cfg.oracle}`);
  console.log(`Pool:      ${cfg.pool} (fee ${cfg.feeTier / 10000}%)`);
  console.log(`Numeraire: ${cfg.numeraire}\n`);

  const sqrtX96 = await oracle.getSqrtPriceX96();
  console.log(`sqrtPriceX96:        ${sqrtX96.toString()}`);

  const wbtcPrice = await oracle.getPrice(cfg.collateralCandidate);
  console.log(`getPrice(WBTC):      ${wbtcPrice.toString()}`);
  console.log(`                   ≈ $${(Number(wbtcPrice) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 2 })}`);

  const usdtPrice = await oracle.getPrice(cfg.numeraire);
  console.log(`getPrice(USDT):      ${usdtPrice.toString()}  (= 1e18 since USDT is numeraire)`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
