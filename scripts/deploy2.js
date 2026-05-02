const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await ethers.getSigners();
  const toWei = (n) => ethers.parseEther(n.toString());

  console.log("Deploying SoftbandsPool with account:", deployer.address);

  // ============ Tokens ============
  const MockERC20 = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
  const collateral = await MockERC20.deploy("Collateral", "COL", 18);
  await collateral.waitForDeployment();
  console.log("Collateral:", await collateral.getAddress());

  const debt = await MockERC20.deploy("Debt", "DEBT", 18);
  await debt.waitForDeployment();
  console.log("Debt:", await debt.getAddress());

  // ============ Oracle ============
  const MockOracle = await ethers.getContractFactory("MockOracle");
  const oracle = await MockOracle.deploy();
  await oracle.waitForDeployment();
  console.log("Oracle:", await oracle.getAddress());

  // ============ Aave ============
  const MockAavePool = await ethers.getContractFactory("MockAavePool");
  const aave = await MockAavePool.deploy();
  await aave.waitForDeployment();
  console.log("AavePool:", await aave.getAddress());

  // Pre-fund Aave with collateral so it can cover loss-deduction withdraws
  await collateral.mint(await aave.getAddress(), toWei(10000));

  // ============ Pool ============
  const TICK_SPACING = 50;
  const GAP_THRESHOLD = toWei(0.005);
  const CONVEXITY_K = toWei(10);
  const DISCOUNT_MAX = toWei(0.05);
  const LIQ_THRESHOLD = toWei(1.05);

  const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
  const pool = await SoftbandsPool.deploy(
    await collateral.getAddress(),
    await debt.getAddress(),
    TICK_SPACING,
    await oracle.getAddress(),
    await aave.getAddress(),
    GAP_THRESHOLD,
    CONVEXITY_K,
    DISCOUNT_MAX,
    LIQ_THRESHOLD
  );
  await pool.waitForDeployment();
  console.log("Pool:", await pool.getAddress());

  const positionNFT = await pool.positionNFT();
  console.log("PositionNFT:", positionNFT);

  // ============ Initial Prices ============
  await oracle.setPrice(await collateral.getAddress(), toWei(2000));
  await oracle.setPrice(await debt.getAddress(), toWei(1));
  console.log("Prices: Collateral = $2000, Debt = $1");

  // ============ Initialize pool ============
  // sqrt(2000) * 2^96 — pre-computed for $2000 collateral / $1 debt with 18/18 decimals
  const sqrtPriceX96 = 3543191142285914205922034323968n;
  await pool.initialize(sqrtPriceX96);
  console.log("Pool initialized at sqrtPriceX96:", sqrtPriceX96.toString());

  // ============ Distribute test tokens ============
  const signers = await ethers.getSigners();
  for (let i = 0; i < Math.min(signers.length, 5); i++) {
    await collateral.mint(signers[i].address, toWei(1000));
    await debt.mint(signers[i].address, toWei(1000000));
  }
  console.log("Test tokens distributed to first 5 accounts");

  // ============ Save addresses ============
  const addresses = {
    pool: await pool.getAddress(),
    positionNFT,
    collateral: await collateral.getAddress(),
    debt: await debt.getAddress(),
    oracle: await oracle.getAddress(),
    aave: await aave.getAddress(),
    tickSpacing: TICK_SPACING,
  };

  const outputPath = path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json");
  fs.writeFileSync(outputPath, JSON.stringify(addresses, null, 2));
  console.log("\nAddresses saved to:", outputPath);
  console.log(JSON.stringify(addresses, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
