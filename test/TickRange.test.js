const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Tick Range Lending Protocol", function () {
  let oracle, lending;
  let tokenA, tokenB;
  let owner, user1;

  const toWei = (amount) => ethers.parseEther(amount.toString());
  const fromWei = (amount) => ethers.formatEther(amount);

  beforeEach(async function () {
    [owner, user1] = await ethers.getSigners();

    // Deploy Mock Tokens
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    tokenA = await MockERC20.deploy("Token A", "TKA", toWei(10000000));
    await tokenA.waitForDeployment();
    
    tokenB = await MockERC20.deploy("Token B", "TKB", toWei(10000000));
    await tokenB.waitForDeployment();

    // Deploy Oracle
    const SimpleOracle = await ethers.getContractFactory("SimpleOracle");
    oracle = await SimpleOracle.deploy();
    await oracle.waitForDeployment();

    // Deploy DEX
    const SimpleDEX = await ethers.getContractFactory("SimpleDEX");
    const dex = await SimpleDEX.deploy(await oracle.getAddress());
    await dex.waitForDeployment();

    // Deploy Lending Protocol
    const TickLendingProtocol = await ethers.getContractFactory("TickLendingProtocol");
    lending = await TickLendingProtocol.deploy(
      await oracle.getAddress(),
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      await dex.getAddress()
    );
    await lending.waitForDeployment();

    // Setup prices: Token A = $1000 (ETH-like), Token B = $1 (USDC-like)
    await oracle.setPrice(await tokenA.getAddress(), toWei(1000));
    await oracle.setPrice(await tokenB.getAddress(), toWei(1));

    // Setup protocol liquidity
    await tokenB.approve(await lending.getAddress(), toWei(10000000));
    // await lending.addProtocolLiquidity(await tokenB.getAddress(), toWei(1000000));

    // Distribute tokens to user
    await tokenA.transfer(user1.address, toWei(100));
    await tokenB.transfer(user1.address, toWei(100000));
  });

  describe("📊 Tick Range Calculations", function () {
    it("Should calculate correct tick range", async function () {
      const [tickLower, tickUpper] = await lending.getTickRange();
      
      console.log("\n   ========================================");
      console.log("   TICK RANGE SYSTEM");
      console.log("   ========================================");
      console.log("   Tick Lower (FULL_COLLATERAL_THRESHOLD):", tickLower);
      console.log("   Tick Upper (SOFT_LIQUIDATION_THRESHOLD):", tickUpper);
      console.log("   Number of Ticks in Range:", tickUpper - tickLower);
      console.log("   ========================================\n");
      
      expect(tickLower).to.equal(0); // At 100% health, ratio = 1.0, tick = 0
      expect(tickUpper).to.be.gt(0); // At 70% health, tick should be positive
    });

    it("Should store tick range in position when borrowing", async function () {
      // Setup
      const depositAmount = toWei(10); // 10 Token A = $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      await lending.connect(user1).deposit(await tokenA.getAddress(), depositAmount);
      
      // Borrow
      const borrowAmount = toWei(5000); // $5,000
      await lending.connect(user1).borrow(await tokenB.getAddress(), borrowAmount);
      
      const position = await lending.getPosition(user1.address);
      
      console.log("\n   Position Created:");
      console.log("   Collateral:", fromWei(position.collateralAmount), "Token A");
      console.log("   Debt:", fromWei(position.debtAmount), "Token B");
      console.log("   Tick Lower:", position.tickLower);
      console.log("   Tick Upper:", position.tickUpper);
      
      expect(position.tickLower).to.equal(0);
      expect(position.tickUpper).to.be.gt(0);
    });

    it("Should update tick liquidity correctly", async function () {
      // Setup
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      await lending.connect(user1).deposit(await tokenA.getAddress(), depositAmount);
      
      const [tickLower, tickUpper] = await lending.getTickRange();
      
      // Borrow to activate tick range
      await lending.connect(user1).borrow(await tokenB.getAddress(), toWei(5000));
      
      // Check tick liquidity at boundaries
      const lowerTickInfo = await lending.getTickInfo(tickLower);
      const upperTickInfo = await lending.getTickInfo(tickUpper);
      
      console.log("\n   Tick Liquidity Distribution:");
      console.log("   Lower Tick (", tickLower, "):");
      console.log("     Gross Liquidity:", fromWei(lowerTickInfo.liquidityGross));
      console.log("     Net Liquidity:", lowerTickInfo.liquidityNet.toString());
      console.log("   Upper Tick (", tickUpper, "):");
      console.log("     Gross Liquidity:", fromWei(upperTickInfo.liquidityGross));
      console.log("     Net Liquidity:", upperTickInfo.liquidityNet.toString());
      
      expect(lowerTickInfo.liquidityGross).to.equal(depositAmount);
      expect(upperTickInfo.liquidityGross).to.equal(depositAmount);
    });
  });

  describe("🎯 Current Tick Tracking", function () {
    it("Should calculate current tick based on position", async function () {
      const depositAmount = toWei(10); // $10,000 collateral
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      await lending.connect(user1).deposit(await tokenA.getAddress(), depositAmount);
      
      console.log("\n   ========================================");
      console.log("   POSITION TICK TRACKING");
      console.log("   ========================================");
      
      // Scenario 1: Borrow 50% of collateral value
      await lending.connect(user1).borrow(await tokenB.getAddress(), toWei(5000));
      let currentTick = await lending.getCurrentTick(user1.address);
      let healthFactor = await lending.getHealthFactor(user1.address);
      
      console.log("\n   Scenario 1: Borrow $5,000 (50%)");
      console.log("   Current Tick:", currentTick);
      console.log("   Health Factor:", (Number(healthFactor) / 100).toFixed(2) + "%");
      
      // Current tick should be negative (healthy position, ratio < 1.0)
      expect(currentTick).to.be.lt(0);
      
      // Scenario 2: Borrow more (60% total)
      await lending.connect(user1).borrow(await tokenB.getAddress(), toWei(1000));
      currentTick = await lending.getCurrentTick(user1.address);
      healthFactor = await lending.getHealthFactor(user1.address);
      
      console.log("\n   Scenario 2: Borrow $6,000 total (60%)");
      console.log("   Current Tick:", currentTick);
      console.log("   Health Factor:", (Number(healthFactor) / 100).toFixed(2) + "%");
      
      console.log("   ========================================\n");
    });

    it("Should show position approaching tick range", async function () {
      const depositAmount = toWei(10); // $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      await lending.connect(user1).deposit(await tokenA.getAddress(), depositAmount);
      
      const [tickLower, tickUpper] = await lending.getTickRange();
      
      console.log("\n   Tick Range: [", tickLower, "to", tickUpper, "]");
      console.log("   (Collateral distributed across this range)\n");
      
      // Borrow 50% - should be far from tick range
      await lending.connect(user1).borrow(await tokenB.getAddress(), toWei(5000));
      let currentTick = await lending.getCurrentTick(user1.address);
      console.log("   At 50% utilization:");
      console.log("   Current Tick:", currentTick, "< tickLower (", tickLower, ")");
      expect(currentTick).to.be.lt(tickLower);
      
      // Borrow more to approach 75% limit
      await lending.connect(user1).borrow(await tokenB.getAddress(), toWei(2000));
      currentTick = await lending.getCurrentTick(user1.address);
      let health = await lending.getHealthFactor(user1.address);
      console.log("\n   At 70% utilization:");
      console.log("   Current Tick:", currentTick);
      console.log("   Health:", (Number(health) / 100).toFixed(2) + "%");
      console.log("   Position approaching tick range!\n");
    });
  });

  describe("✅ Complete Cycle with Tick Ranges", function () {
    it("Should handle full borrow and repay cycle with tick tracking", async function () {
      console.log("\n   ========================================");
      console.log("   COMPLETE CYCLE WITH TICK RANGES");
      console.log("   ========================================\n");
      
      // 1. Deposit
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      await lending.connect(user1).deposit(await tokenA.getAddress(), depositAmount);
      console.log("   1. Deposited:", fromWei(depositAmount), "Token A ($10,000)");
      
      const [tickLower, tickUpper] = await lending.getTickRange();
      console.log("   2. Tick Range: [", tickLower, ",", tickUpper, "]");
      
      // 2. Borrow
      const borrowAmount = toWei(6000);
      await lending.connect(user1).borrow(await tokenB.getAddress(), borrowAmount);
      
      let position = await lending.getPosition(user1.address);
      let currentTick = await lending.getCurrentTick(user1.address);
      let health = await lending.getHealthFactor(user1.address);
      
      console.log("\n   3. Borrowed:", fromWei(borrowAmount), "Token B ($6,000)");
      console.log("      Position Tick Range: [", position.tickLower, ",", position.tickUpper, "]");
      console.log("      Current Tick:", currentTick);
      console.log("      Health Factor:", (Number(health) / 100).toFixed(2) + "%");
      
      // 3. Check tick liquidity
      const lowerTickInfo = await lending.getTickInfo(position.tickLower);
      const upperTickInfo = await lending.getTickInfo(position.tickUpper);
      
      console.log("\n   4. Tick Liquidity:");
      console.log("      Lower Tick Gross:", fromWei(lowerTickInfo.liquidityGross));
      console.log("      Upper Tick Gross:", fromWei(upperTickInfo.liquidityGross));
      
      // 4. Repay
      await tokenB.connect(user1).approve(await lending.getAddress(), borrowAmount);
      await lending.connect(user1).repay(await tokenB.getAddress(), borrowAmount);
      
      position = await lending.getPosition(user1.address);
      console.log("\n   5. Repaid all debt");
      console.log("      Tick range cleared");
      console.log("      tickLower:", position.tickLower);
      console.log("      tickUpper:", position.tickUpper);
      
      expect(position.tickLower).to.equal(0);
      expect(position.tickUpper).to.equal(0);
      
      console.log("\n   ✅ Complete cycle successful!");
      console.log("   ========================================\n");
    });
  });
});
