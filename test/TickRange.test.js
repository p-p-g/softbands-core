const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Tick Range Lending Protocol", function () {
  let oracle, lending;
  let tokenA, tokenB;
  let owner, user1;

  const toWei = (amount) => ethers.parseEther(amount.toString());
  const fromWei = (amount) => ethers.formatEther(amount);
  const GAS = { gasLimit: 200_000_000 };

  beforeEach(async function () {
    [owner, user1] = await ethers.getSigners();

    const MockERC20 = await ethers.getContractFactory("MockERC20");
    tokenA = await MockERC20.deploy("Token A", "TKA", toWei(10000000));
    await tokenA.waitForDeployment();

    tokenB = await MockERC20.deploy("Token B", "TKB", toWei(10000000));
    await tokenB.waitForDeployment();

    const SimpleOracle = await ethers.getContractFactory("SimpleOracle");
    oracle = await SimpleOracle.deploy();
    await oracle.waitForDeployment();

    const SimpleDEX = await ethers.getContractFactory("SimpleDEX");
    const dex = await SimpleDEX.deploy(await oracle.getAddress());
    await dex.waitForDeployment();

    const MockLP = await ethers.getContractFactory("MockLiquidityProvider");
    const liquidityProvider = await MockLP.deploy(await oracle.getAddress());
    await liquidityProvider.waitForDeployment();

    const TickLendingProtocol = await ethers.getContractFactory("TickLendingProtocol");
    lending = await TickLendingProtocol.deploy(
      await oracle.getAddress(),
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      await dex.getAddress(),
      await liquidityProvider.getAddress(),
      7000
    );
    await lending.waitForDeployment();

    // Setup prices: Token A = $1000, Token B = $1
    await oracle.setPrice(await tokenA.getAddress(), toWei(1000));
    await oracle.setPrice(await tokenB.getAddress(), toWei(1));

    // Fund DEX
    await tokenA.transfer(await dex.getAddress(), toWei(100000));
    await tokenB.transfer(await dex.getAddress(), toWei(1000000));

    // Fund liquidity provider
    await tokenB.transfer(await liquidityProvider.getAddress(), toWei(1000000));

    // Distribute tokens to user
    await tokenA.transfer(user1.address, toWei(100));
    await tokenB.transfer(user1.address, toWei(100000));
  });

  describe("📊 Tick Range Calculations", function () {
    it("Should calculate correct tick range", async function () {
      // Mint position and borrow to get a tick range
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;

      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      const [tickLower, tickUpper] = await lending.getTickRange(tokenId);

      console.log("\n   ========================================");
      console.log("   TICK RANGE SYSTEM");
      console.log("   ========================================");
      console.log("   Tick Lower (FULL_COLLATERAL_THRESHOLD):", tickLower);
      console.log("   Tick Upper (SOFT_LIQUIDATION_THRESHOLD):", tickUpper);
      console.log("   Number of Ticks in Range:", Number(tickUpper) - Number(tickLower));
      console.log("   ========================================\n");

      // tickLower < tickUpper, both derived from health thresholds
      expect(tickLower).to.be.lt(tickUpper);
    });

    it("Should store tick range in position when borrowing", async function () {
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;

      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      const position = await lending.getPosition(tokenId);

      console.log("\n   Position Created:");
      console.log("   Collateral:", fromWei(position.collateralAmount), "Token A");
      console.log("   Debt:", fromWei(position.debtAmount), "Token B");
      console.log("   Tick Lower:", position.tickLower);
      console.log("   Tick Upper:", position.tickUpper);

      expect(position.tickLower).to.be.lt(position.tickUpper);
    });

    it("Should update tick liquidity correctly", async function () {
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;

      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      const [tickLower, tickUpper] = await lending.getTickRange(tokenId);

      const lowerTickInfo = await lending.getTickInfo(tickLower);
      const upperTickInfo = await lending.getTickInfo(tickUpper);

      console.log("\n   Tick Liquidity Distribution:");
      console.log("   Lower Tick (", tickLower, "):");
      console.log("     Collateral:", fromWei(lowerTickInfo.collateralAmount));
      console.log("     Debt:", fromWei(lowerTickInfo.debtAmount));
      console.log("   Upper Tick (", tickUpper, "):");
      console.log("     Collateral:", fromWei(upperTickInfo.collateralAmount));
      console.log("     Debt:", fromWei(upperTickInfo.debtAmount));

      // Ticks within range should have collateral
      expect(lowerTickInfo.collateralAmount).to.be.gt(0);
    });
  });

  describe("🎯 Current Tick Tracking", function () {
    it("Should calculate current tick based on position", async function () {
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;

      // Borrow 50% of collateral value
      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);
      let currentTick = await lending.getCurrentTick(tokenId);
      let healthFactor = await lending.getHealthFactor(tokenId);

      console.log("\n   ========================================");
      console.log("   POSITION TICK TRACKING");
      console.log("   ========================================");
      console.log("\n   Scenario 1: Borrow $5,000 (50%)");
      console.log("   Current Tick:", currentTick);
      console.log("   Health Factor:", (Number(healthFactor) / 100).toFixed(2) + "%");
      console.log("   ========================================\n");

      // Health should be around 200% (collateral=$10k, debt=$5k)
      expect(healthFactor).to.be.gt(10000);
    });

    it("Should show position approaching tick range", async function () {
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;

      // Borrow to get tick range
      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);
      const [tickLower, tickUpper] = await lending.getTickRange(tokenId);

      let currentTick = await lending.getCurrentTick(tokenId);
      console.log("\n   Tick Range: [", tickLower, "to", tickUpper, "]");
      console.log("   At 50% utilization:");
      console.log("   Current Tick:", currentTick);

      let health = await lending.getHealthFactor(tokenId);
      console.log("   Health:", (Number(health) / 100).toFixed(2) + "%\n");
    });
  });

  describe("✅ Complete Cycle with Tick Ranges", function () {
    it("Should handle full borrow and repay cycle with tick tracking", async function () {
      console.log("\n   ========================================");
      console.log("   COMPLETE CYCLE WITH TICK RANGES");
      console.log("   ========================================\n");

      // 1. Mint position
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10), GAS);
      const tokenId = 1;
      console.log("   1. Minted position with 10 Token A ($10,000)");

      // 2. Borrow
      await lending.connect(user1).borrow(tokenId, toWei(6000), GAS);

      let position = await lending.getPosition(tokenId);
      let currentTick = await lending.getCurrentTick(tokenId);
      let health = await lending.getHealthFactor(tokenId);

      console.log("\n   2. Borrowed: 6000 Token B ($6,000)");
      console.log("      Position Tick Range: [", position.tickLower, ",", position.tickUpper, "]");
      console.log("      Current Tick:", currentTick);
      console.log("      Health Factor:", (Number(health) / 100).toFixed(2) + "%");

      // 3. Repay
      await tokenB.connect(user1).approve(await lending.getAddress(), toWei(6000));
      await lending.connect(user1).repay(tokenId, toWei(6000), GAS);

      position = await lending.getPosition(tokenId);
      console.log("\n   3. Repaid all debt");
      console.log("      Remaining debt:", fromWei(position.debtAmount));

      // 4. Redeem
      await lending.connect(user1).redeem(tokenId, toWei(10), GAS);
      position = await lending.getPosition(tokenId);
      console.log("\n   4. Redeemed all collateral");

      // 5. Burn
      await lending.connect(user1).burn(tokenId, GAS);
      console.log("   5. Position burned");

      console.log("\n   ✅ Complete cycle successful!");
      console.log("   ========================================\n");
    });
  });
});
