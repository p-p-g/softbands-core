// Deploy SoftbandsPool wired to:
//   - Real WBTC (collateral) + USDT (debt) on Arbitrum
//   - Real Aave V3 Pool
//   - The deployed UniswapV3TWAPOracle (address read from deployedAddresses-arbitrum.json)
//
// Network-agnostic — same script for fork and mainnet:
//   Fork dry-run:    npx hardhat run scripts/deployPool.js --network localhost
//   Real Arbitrum:   npx hardhat run scripts/deployPool.js --network arbitrum
//
// ⚠ Real Arbitrum costs ~$15-30 in gas (~6.6M gas including the inner PositionNFT CREATE).
//   Make sure your .env's PRIVATE_KEY wallet has Arbitrum ETH before running with --network arbitrum.

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

// ── Arbitrum mainnet addresses ──────────────────────────────
const ARB = {
  WBTC: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",        // 8 decimals
  USDT: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",        // 6 decimals
  AAVE_POOL: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",   // Aave V3 Pool
};

// ── Protocol params ─────────────────────────────────────────
const TICK_SPACING = 5;
const GAP_THRESHOLD = 0n;                           // any non-zero gap triggers a fill
const CONVEXITY_K = ethers.parseEther("10");         // quadratic multiplier
const DISCOUNT_MAX = ethers.parseEther("0.05");      // 5% cap
const LIQ_THRESHOLD = ethers.parseEther("1.05");     // 1.05× hard-liquidation HF threshold
// Pool reads Aave's per-asset LTV cap at runtime; buffer is headroom we keep under it.
// 300 bps = 3% margin (e.g. WBTC's 73% → effective 70%). Auto-adjusts if Aave changes the cap.
const SAFE_LTV_BUFFER_BPS = 300;

async function main() {
  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);
  console.log(`ChainId: ${chainId}${chainId === 42161 ? " (Arbitrum One — REAL MONEY)" : " (local fork)"}`);

  const [deployer] = await ethers.getSigners();
  console.log(`Deployer: ${deployer.address}`);
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Balance:  ${ethers.formatEther(balance)} ETH`);

  if (chainId === 42161 && balance < ethers.parseEther("0.0001")) {
    throw new Error(
      `Deployer has only ${ethers.formatEther(balance)} ETH on Arbitrum — need at least 0.0001 ETH.`
    );
  }

  // 1. Read the deployed oracle address
  const oracleCfgPath = path.join(__dirname, "..", "deployedAddresses-arbitrum.json");
  const oracleCfg = JSON.parse(fs.readFileSync(oracleCfgPath));
  const oracleAddr = oracleCfg.oracle;
  console.log(`\nOracle address: ${oracleAddr}`);

  // 2. Sanity-check oracle is reachable
  const code = await ethers.provider.getCode(oracleAddr);
  if (code === "0x") {
    throw new Error(
      `No bytecode at ${oracleAddr}. ` +
      `On a fork: restart anvil to fork from a more recent block (the oracle deploy may post-date the current fork block).`
    );
  }
  const oracle = await ethers.getContractAt("UniswapV3TWAPOracle", oracleAddr);
  const wbtcPrice = await oracle.getPrice(ARB.WBTC);
  const sqrtX96 = await oracle.getSqrtPriceX96();
  console.log(`✓ Oracle live: WBTC ≈ $${(Number(wbtcPrice) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 2 })}`);

  // 3. Deploy SoftbandsPool
  console.log("\nDeploying SoftbandsPool...");
  const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
  const pool = await SoftbandsPool.deploy(
    ARB.WBTC,
    ARB.USDT,
    TICK_SPACING,
    oracleAddr,
    ARB.AAVE_POOL,
    GAP_THRESHOLD,
    CONVEXITY_K,
    DISCOUNT_MAX,
    LIQ_THRESHOLD,
    SAFE_LTV_BUFFER_BPS,
  );
  await pool.waitForDeployment();
  const poolAddr = await pool.getAddress();
  console.log(`Pool: ${poolAddr}`);

  const positionNFT = await pool.positionNFT();
  console.log(`PositionNFT (auto-created in pool's ctor): ${positionNFT}`);

  // 4. Initialize with the oracle's TWAP sqrtPrice
  console.log(`\nInitializing pool with sqrtPriceX96 from oracle...`);
  const initTx = await pool.initialize(sqrtX96);
  await initTx.wait();
  const slot0 = await pool.slot0();
  console.log(`✓ Initialized — initial tick = ${slot0.tick}`);

  // 5. Persist deployment metadata
  const filename = chainId === 42161
    ? "deployedPool-arbitrum.json"
    : `deployedPool-${chainId}.json`;
  const outPath = path.join(__dirname, "..", filename);
  const deployTx = pool.deploymentTransaction();
  fs.writeFileSync(outPath, JSON.stringify({
    network: chainId === 42161 ? "arbitrum-one" : `chain-${chainId}`,
    chainId,
    pool: poolAddr,
    positionNFT,
    oracle: oracleAddr,
    aavePool: ARB.AAVE_POOL,
    collateral: ARB.WBTC,
    debt: ARB.USDT,
    tickSpacing: TICK_SPACING,
    auction: {
      gapThreshold: GAP_THRESHOLD.toString(),
      convexityK: CONVEXITY_K.toString(),
      discountMax: DISCOUNT_MAX.toString(),
    },
    liquidationThresholdX18: LIQ_THRESHOLD.toString(),
    safeLtvBufferBps: SAFE_LTV_BUFFER_BPS,
    initialSqrtPriceX96: sqrtX96.toString(),
    initialTick: Number(slot0.tick),
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    txHash: deployTx ? deployTx.hash : null,
  }, null, 2));
  console.log(`\nMetadata written to ${filename}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
