const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await ethers.getSigners();
  const toWei = (amount) => ethers.parseEther(amount.toString());

  console.log("Deploying with account:", deployer.address);

  // ============ Deploy Mock Tokens ============
  const MockERC20 = await ethers.getContractFactory("MockERC20");

  const tokenA = await MockERC20.deploy("Token A", "TKA", toWei(10000000));
  await tokenA.waitForDeployment();
  console.log("Token A (Collateral):", await tokenA.getAddress());

  const tokenB = await MockERC20.deploy("Token B", "TKB", toWei(10000000));
  await tokenB.waitForDeployment();
  console.log("Token B (Borrow):", await tokenB.getAddress());

  // ============ Deploy Oracle ============
  const SimpleOracle = await ethers.getContractFactory("SimpleOracle");
  const oracle = await SimpleOracle.deploy();
  await oracle.waitForDeployment();
  console.log("Oracle:", await oracle.getAddress());

  // ============ Deploy DEX ============
  const SimpleDEX = await ethers.getContractFactory("SimpleDEX");
  const dex = await SimpleDEX.deploy(await oracle.getAddress());
  await dex.waitForDeployment();
  console.log("DEX:", await dex.getAddress());

  // ============ Deploy Liquidity Provider ============
  const MockLiquidityProvider = await ethers.getContractFactory("MockLiquidityProvider");
  const liquidityProvider = await MockLiquidityProvider.deploy(await oracle.getAddress());
  await liquidityProvider.waitForDeployment();
  console.log("Liquidity Provider:", await liquidityProvider.getAddress());

  // ============ Deploy Lending Protocol ============
  const TickLendingProtocol = await ethers.getContractFactory("TickLendingProtocol");
  const lending = await TickLendingProtocol.deploy(
    await oracle.getAddress(),
    await tokenA.getAddress(),
    await tokenB.getAddress(),
    await dex.getAddress(),
    await liquidityProvider.getAddress(),
    7000 // SOFT_LIQUIDATION_THRESHOLD (70%)
  );
  await lending.waitForDeployment();
  console.log("Lending Protocol:", await lending.getAddress());

  // ============ Setup Prices ============
  await oracle.setPrice(await tokenA.getAddress(), toWei(1000));
  await oracle.setPrice(await tokenB.getAddress(), toWei(1));
  console.log("Oracle prices set: Token A = $1000, Token B = $1");

  // ============ Fund DEX with liquidity ============
  await tokenA.mint(await dex.getAddress(), toWei(100000));
  await tokenB.mint(await dex.getAddress(), toWei(100000000));
  console.log("DEX funded with liquidity");

  // ============ Fund Liquidity Provider ============
  await tokenB.mint(await liquidityProvider.getAddress(), toWei(1000000));
  console.log("Liquidity Provider funded");

  // ============ Distribute test tokens to all signers ============
  const signers = await ethers.getSigners();
  for (let i = 0; i < Math.min(signers.length, 5); i++) {
    await tokenA.mint(signers[i].address, toWei(1000));
    await tokenB.mint(signers[i].address, toWei(1000000));
  }
  console.log("Test tokens distributed to first 5 accounts");

  // ============ Save addresses ============
  const addresses = {
    protocol: await lending.getAddress(),
    tokenA: await tokenA.getAddress(),
    tokenB: await tokenB.getAddress(),
    oracle: await oracle.getAddress(),
    dex: await dex.getAddress(),
    liquidityProvider: await liquidityProvider.getAddress(),
  };

  const outputPath = path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json");
  fs.writeFileSync(outputPath, JSON.stringify(addresses, null, 2));
  console.log("\nAddresses saved to:", outputPath);
  console.log(JSON.stringify(addresses, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
