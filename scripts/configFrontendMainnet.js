// Point the frontend at the real Arbitrum mainnet deployment.
//
// Reads:  deployedPool-arbitrum.json (must already exist — produced by deployPool.js --network arbitrum)
// Writes: frontend/src/utils/deployedAddresses.json
//
// After running this, restart the Vite dev server (or rebuild) and switch MetaMask
// to Arbitrum One. The frontend will hit the real on-chain pool/oracle.
//
// Usage:  node scripts/configFrontendMainnet.js
// (No --network flag; this is a pure file-rewrite, no RPC needed.)

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.join(__dirname, "..");
const POOL_FILE = path.join(REPO_ROOT, "deployedPool-arbitrum.json");
const FRONTEND_FILE = path.join(REPO_ROOT, "frontend", "src", "utils", "deployedAddresses.json");

if (!fs.existsSync(POOL_FILE)) {
  console.error(`✘ ${POOL_FILE} not found. Run deployPool.js --network arbitrum first.`);
  process.exit(1);
}

const pool = JSON.parse(fs.readFileSync(POOL_FILE));
if (pool.chainId !== 42161) {
  console.error(`✘ ${POOL_FILE} is not an Arbitrum One deployment (chainId=${pool.chainId}). Aborting.`);
  process.exit(1);
}

// WBTC has 8 decimals, USDT has 6 — these are facts about the real tokens, hardcode for clarity.
const WBTC_DECIMALS = 8;
const USDT_DECIMALS = 6;

const addresses = {
  pool: pool.pool,
  positionNFT: pool.positionNFT,
  collateral: pool.collateral,
  debt: pool.debt,
  oracle: pool.oracle,
  aave: pool.aavePool,
  tickSpacing: pool.tickSpacing,
  collateralDecimals: WBTC_DECIMALS,
  debtDecimals: USDT_DECIMALS,
  // Real TWAP oracle — no setPrice — admin panel hides itself.
  oracleIsMock: false,
};

fs.writeFileSync(FRONTEND_FILE, JSON.stringify(addresses, null, 2) + "\n");

console.log("Frontend addresses updated to Arbitrum One mainnet:");
console.log(JSON.stringify(addresses, null, 2));
console.log(`\nWritten to ${path.relative(REPO_ROOT, FRONTEND_FILE)}`);
console.log("\nRestart Vite (Ctrl-C, npm run dev) and switch MetaMask to Arbitrum One (chainId 42161).");
