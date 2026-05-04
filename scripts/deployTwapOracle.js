// Deploy UniswapV3TWAPOracle.
// Fork dry-run:    npx hardhat run scripts/deployTwapOracle.js --network localhost2
// Real Arbitrum:   npx hardhat run scripts/deployTwapOracle.js --network arbitrum
// (Real run requires PRIVATE_KEY and ARBITRUM_RPC_URL in .env)

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

// ── Arbitrum mainnet addresses ──────────────────────────────
const ARB = {
  WBTC: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",        // 8 decimals
  USDT: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",        // 6 decimals
  UNIV3_FACTORY: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
};

const FACTORY_ABI = ["function getPool(address,address,uint24) view returns (address)"];
const POOL_ABI = [
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
];

// We always use the 0.05% fee tier — most liquid WBTC/USDT pool on Arbitrum.
const TARGET_FEE = 500;

async function findPool() {
  const factory = new ethers.Contract(ARB.UNIV3_FACTORY, FACTORY_ABI, ethers.provider);
  const addr = await factory.getPool(ARB.WBTC, ARB.USDT, TARGET_FEE);
  if (addr === ethers.ZeroAddress) {
    throw new Error(`No WBTC/USDT pool at fee tier ${TARGET_FEE} on this network`);
  }
  const pool = new ethers.Contract(addr, POOL_ABI, ethers.provider);
  const slot0 = await pool.slot0();
  const card = Number(slot0.observationCardinality);
  console.log(`  fee=${TARGET_FEE}  pool=${addr}  cardinality=${card}`);
  if (card < 2) {
    throw new Error(`Pool cardinality ${card} too low to serve a TWAP window`);
  }
  return { addr, fee: TARGET_FEE, card };
}

async function main() {
  const net = await ethers.provider.getNetwork();
  console.log("ChainId:", net.chainId.toString(), "(expect 31337 on local fork)");

  const [deployer] = await ethers.getSigners();
  console.log("Deployer:", deployer.address);

  // 1. Find the WBTC/USDT 0.05% pool
  console.log("\nLooking up Uniswap V3 WBTC/USDT 0.05% pool...");
  const { addr: poolAddr, fee } = await findPool();
  console.log(`Selected pool: ${poolAddr} (fee tier ${(fee / 10000).toFixed(2)}%)`);

  // 2. Sanity-check the pool's token order matches what we expect
  const pool = new ethers.Contract(poolAddr, POOL_ABI, ethers.provider);
  const t0 = (await pool.token0()).toLowerCase();
  const t1 = (await pool.token1()).toLowerCase();
  const wbtcLower = ARB.WBTC.toLowerCase();
  const usdtLower = ARB.USDT.toLowerCase();
  if (![t0, t1].includes(wbtcLower) || ![t0, t1].includes(usdtLower)) {
    throw new Error(`Pool tokens [${t0}, ${t1}] don't match WBTC/USDT`);
  }
  console.log(`token0 = ${t0 === wbtcLower ? "WBTC" : "USDT"}, token1 = ${t1 === wbtcLower ? "WBTC" : "USDT"}`);

  // 3. Deploy the oracle
  console.log("\nDeploying UniswapV3TWAPOracle...");
  const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
  const oracle = await Oracle.deploy(poolAddr, ARB.USDT);
  await oracle.waitForDeployment();
  const oracleAddr = await oracle.getAddress();
  console.log(`Oracle: ${oracleAddr}`);

  // 4. Smoke test both views
  console.log("\n── Smoke test ──");
  const sqrtX96 = await oracle.getSqrtPriceX96();
  console.log(`getSqrtPriceX96(): ${sqrtX96.toString()}`);

  const wbtcPrice = await oracle.getPrice(ARB.WBTC);
  const wbtcUsd = Number(wbtcPrice) / 1e18;
  console.log(`getPrice(WBTC):    ${wbtcPrice.toString()}  (raw 1e18)`);
  console.log(`                   ≈ $${wbtcUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}`);

  const usdtPrice = await oracle.getPrice(ARB.USDT);
  console.log(`getPrice(USDT):    ${usdtPrice.toString()}  (should be exactly 1e18)`);

  // 5. Quick sanity assertions
  console.log("\n── Sanity checks ──");
  if (usdtPrice !== ethers.parseEther("1")) {
    console.error(`✘ USDT price is not 1e18: got ${usdtPrice.toString()}`);
    process.exit(1);
  }
  console.log("✓ USDT price = 1e18");

  if (wbtcUsd < 10_000 || wbtcUsd > 200_000) {
    console.error(`✘ WBTC price ${wbtcUsd} is outside expected $10K-$200K band`);
    process.exit(1);
  }
  console.log(`✓ WBTC price ${wbtcUsd.toFixed(2)} is in expected range`);

  // 6. Persist deploy metadata
  const chainId = Number(net.chainId);
  const filename = chainId === 42161
    ? "deployedAddresses-arbitrum.json"
    : `deployedAddresses-${chainId}.json`;
  const outPath = path.join(__dirname, "..", filename);
  const deployTx = oracle.deploymentTransaction();
  fs.writeFileSync(outPath, JSON.stringify({
    network: chainId === 42161 ? "arbitrum-one" : `chain-${chainId}`,
    chainId,
    oracle: oracleAddr,
    pool: poolAddr,
    feeTier: fee,
    numeraire: ARB.USDT,
    collateralCandidate: ARB.WBTC,
    twapWindowSec: 600,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    txHash: deployTx ? deployTx.hash : null,
  }, null, 2));
  console.log(`\nDeployment metadata written to ${filename}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
