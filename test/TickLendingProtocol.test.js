const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Tick-Based Lending Protocol", function () {
  let oracle, dex, lending, liquidityProvider;
  let tokenA, tokenB;
  let owner, user1, user2;

  const toWei = (amount) => ethers.parseEther(amount.toString());
  const fromWei = (amount) => ethers.formatEther(amount);
  const GAS = { gasLimit: 200_000_000 };

  // Compare two BigInts at a given precision: expect(a / precision == b / precision)
  function expectApprox(a, b, precision) {
    expect(BigInt(a) / BigInt(precision)).to.equal(BigInt(b) / BigInt(precision));
  }

  // Extract tokenId from PositionCreated event in mint transaction receipt
  async function getTokenIdFromMint(tx) {
    const receipt = await tx.wait();
    const event = receipt.logs.find(
      (log) => log.fragment && log.fragment.name === "PositionCreated"
    );
    return event.args.tokenId;
  }

  beforeEach(async function () {
    [owner, user1, user2] = await ethers.getSigners();

    // ============ Deploy Mock Tokens ============
    const MockERC20 = await ethers.getContractFactory("MockERC20");

    tokenA = await MockERC20.deploy("Token A", "TKA", toWei(10000000));
    await tokenA.waitForDeployment();

    tokenB = await MockERC20.deploy("Token B", "TKB", toWei(10000000));
    await tokenB.waitForDeployment();

    console.log("✅ Tokens deployed");
    console.log("   Token A:", await tokenA.getAddress());
    console.log("   Token B:", await tokenB.getAddress());

    // ============ Deploy Oracle ============
    const SimpleOracle = await ethers.getContractFactory("SimpleOracle");
    oracle = await SimpleOracle.deploy();
    await oracle.waitForDeployment();

    console.log("✅ Oracle deployed:", await oracle.getAddress());

    // ============ Deploy DEX ============
    const SimpleDEX = await ethers.getContractFactory("SimpleDEX");
    dex = await SimpleDEX.deploy(await oracle.getAddress());
    await dex.waitForDeployment();

    console.log("✅ DEX deployed:", await dex.getAddress());

    // ============ Deploy Liquidity Provider ============
    const MockLiquidityProvider = await ethers.getContractFactory("MockLiquidityProvider");
    liquidityProvider = await MockLiquidityProvider.deploy(await oracle.getAddress());
    await liquidityProvider.waitForDeployment();

    console.log("✅ Liquidity Provider deployed:", await liquidityProvider.getAddress());

    // ============ Deploy Lending Protocol ============
    const TickLendingProtocol = await ethers.getContractFactory("TickLendingProtocol");
    lending = await TickLendingProtocol.deploy(
      await oracle.getAddress(),
      await tokenA.getAddress(),
      await tokenB.getAddress(),
      await dex.getAddress(),
      await liquidityProvider.getAddress(),
      7000 // SOFT_LIQUIDATION_THRESHOLD (70%)
    );
    await lending.waitForDeployment();

    console.log("✅ Lending Protocol deployed:", await lending.getAddress());

    // ============ Setup Prices ============
    // Token A = $1000 (like ETH) - collateral
    // Token B = $1 (like USDC) - borrow
    await oracle.setPrice(await tokenA.getAddress(), toWei(1000));
    await oracle.setPrice(await tokenB.getAddress(), toWei(1));

    console.log("✅ Oracle prices set");
    console.log("   Token A: $1000");
    console.log("   Token B: $1");

    // ============ Distribute Tokens (after setting up liquidity) ============
    await tokenA.transfer(user1.address, toWei(100));
    await tokenB.transfer(user1.address, toWei(100000));

    await tokenA.transfer(user2.address, toWei(100));
    await tokenB.transfer(user2.address, toWei(100000));

    console.log("✅ Tokens distributed to users");
    console.log();
  });

  // describe("📊 Oracle Tests", function () {
  //   it("Should set and get prices correctly", async function () {
  //     const priceA = await oracle.getPrice(await tokenA.getAddress());
  //     expect(priceA).to.equal(toWei(1000));

  //     console.log("   Token A price:", fromWei(priceA), "USD");
  //   });

  //   it("Should update prices", async function () {
  //     await oracle.setPrice(await tokenA.getAddress(), toWei(1500));
  //     const newPrice = await oracle.getPrice(await tokenA.getAddress());
  //     expect(newPrice).to.equal(toWei(1500));

  //     console.log("   Updated Token A price to:", fromWei(newPrice), "USD");
  //   });
  // });

  // describe("💱 DEX Tests", function () {
  //   it("Should swap tokens correctly", async function () {
  //     const swapAmount = toWei(1); // 1 Token A

  //     await tokenA.connect(user1).approve(await dex.getAddress(), swapAmount);

  //     const balanceBefore = await tokenB.balanceOf(user1.address);
  //     await dex.connect(user1).swap(
  //       await tokenA.getAddress(),
  //       await tokenB.getAddress(),
  //       swapAmount
  //     );
  //     const balanceAfter = await tokenB.balanceOf(user1.address);

  //     // Should receive ~1000 Token B (1 Token A * $1000 / $1)
  //     const received = balanceAfter - balanceBefore;
  //     expect(received).to.equal(toWei(1000));

  //     console.log("   Swapped 1 Token A for", fromWei(received), "Token B");
  //   });

  //   it("Should calculate swap output correctly", async function () {
  //     const output = await dex.getSwapOutput(
  //       await tokenA.getAddress(),
  //       await tokenB.getAddress(),
  //       toWei(2)
  //     );

  //     expect(output).to.equal(toWei(2000)); // 2 Token A = $2000 = 2000 Token B
  //     console.log("   2 Token A would swap for", fromWei(output), "Token B");
  //   });
  // });

  describe("🏦 Lending Protocol - Basic Operations", function () {
    it("Should allow minting a position with collateral", async function () {
      const depositAmount = toWei(10); // 10 Token A = $10,000

      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);
      const position = await lending.getPosition(tokenId);
      expect(position.collateralAmount).to.equal(depositAmount);

      console.log("   Minted position NFT #" + tokenId);
      console.log("   Deposited:", fromWei(depositAmount), "Token A");
      console.log("   Collateral value: $10,000");
    });

    it("Should allow depositing more collateral to existing position", async function () {
      const mintAmount = toWei(5);
      const depositAmount = toWei(5);

      await tokenA.connect(user1).approve(await lending.getAddress(), mintAmount + depositAmount);
      const tx = await lending.connect(user1).mint(mintAmount);
      const tokenId = await getTokenIdFromMint(tx);
      await lending.connect(user1).deposit(tokenId, depositAmount, GAS);

      const position = await lending.getPosition(tokenId);
      expect(position.collateralAmount).to.equal(mintAmount + depositAmount);

      console.log("   Total collateral:", fromWei(position.collateralAmount), "Token A");
    });

    it("Should allow borrowing against collateral", async function () {
      // Mint position with 10 Token A ($10,000)
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      // Borrow 5000 Token B ($5,000) - 50% of collateral, well below 75% limit
      const borrowAmount = toWei(5000);
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      const position = await lending.getPosition(tokenId);
      expect(position.debtAmount).to.equal(borrowAmount);

      console.log("   Borrowed:", fromWei(borrowAmount), "Token B ($5,000)");
      console.log("   Utilization: 50% of collateral");
      console.log("   Tick range: [", position.tickLower.toString(), ",", position.tickUpper.toString(), "]");
    });

    it("Should track position tick range correctly", async function () {
      const depositAmount = toWei(10); // $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      // Borrow 50%
      const borrowAmount = toWei(5000);
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      let position = await lending.getPosition(tokenId);
      console.log("   Tick range (50% debt): [", position.tickLower.toString(), ",", position.tickUpper.toString(), "]");

      // tickLower should be less than tickUpper
      expect(position.tickLower).to.be.lessThan(position.tickUpper);
      // collateralPerTick should be set
      expect(position.collateralPerTick).to.be.greaterThan(0);
    });

    it("Should prevent borrowing above collateral factor", async function () {
      const depositAmount = toWei(10); // $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      // Try to borrow $7,600 (76% - above 75% limit)
      const borrowAmount = toWei(7600);
      await expect(
        lending.connect(user1).borrow(tokenId, borrowAmount, GAS)
      ).to.be.revertedWith("Exceeds collateral factor");

      console.log("   ✅ Correctly prevented over-borrowing (76% > 75% limit)");
    });

    it("Should allow repayment of debt", async function () {
      // Setup: mint and borrow
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      const borrowAmount = toWei(5000);
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      // Repay half
      const repayAmount = toWei(2500);
      await tokenB.connect(user1).approve(await lending.getAddress(), repayAmount);
      await lending.connect(user1).repay(tokenId, repayAmount, GAS);

      const position = await lending.getPosition(tokenId);
      expect(position.debtAmount).to.equal(toWei(2500));

      console.log("   Repaid:", fromWei(repayAmount), "Token B");
      console.log("   Remaining debt:", fromWei(position.debtAmount), "Token B");
      console.log("   Tick range: [", position.tickLower.toString(), ",", position.tickUpper.toString(), "]");
    });

    it("Should allow full repayment and withdrawal", async function () {
      // Setup: mint and borrow
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      const borrowAmount = toWei(5000);
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      // Full repayment
      await tokenB.connect(user1).approve(await lending.getAddress(), borrowAmount);
      await lending.connect(user1).repay(tokenId, borrowAmount, GAS);

      let position = await lending.getPosition(tokenId);
      expect(position.debtAmount).to.equal(0);

      console.log("   ✅ Debt fully repaid");

      // Now redeem collateral
      await lending.connect(user1).redeem(tokenId, depositAmount, GAS);

      position = await lending.getPosition(tokenId);
      expect(position.collateralAmount).to.equal(0);

      console.log("   ✅ Collateral fully redeemed");

      // Burn the position NFT
      await lending.connect(user1).burn(tokenId);
      console.log("   ✅ Position NFT burned");
    });
  });

  describe("📈 Advanced Features", function () {
    it("Should calculate health factor correctly", async function () {
      const depositAmount = toWei(10); // $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      const borrowAmount = toWei(5000); // $5,000
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      const healthFactor = await lending.getHealthFactor(tokenId);
      // Health factor = collateral value / debt value = 10000 / 5000 = 2.0 (20000 in basis points)
      expect(healthFactor).to.equal(20000n);

      console.log("   Health Factor:", (Number(healthFactor) / 10000).toFixed(2));
      console.log("   (2.0 = healthy, below 1.0 = underwater)");
    });

    it("Should show available borrowing capacity", async function () {
      const depositAmount = toWei(10); // $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);

      // Max borrow = $10,000 * 75% = $7,500 worth of Token B
      const available = await lending.getAvailableToBorrow(tokenId);

      expect(available).to.equal(toWei(7500));
      console.log("   Max borrowable:", fromWei(available), "Token B ($7,500)");

      // After borrowing $5,000
      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      const availableAfter = await lending.getAvailableToBorrow(tokenId);

      expect(availableAfter).to.equal(toWei(2500));
      console.log("   Remaining capacity:", fromWei(availableAfter), "Token B ($2,500)");
    });

    it("Should track tick info correctly", async function () {
      // User 1: mint and borrow
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      const tx1 = await lending.connect(user1).mint(toWei(10));
      const tokenId1 = await getTokenIdFromMint(tx1);
      await lending.connect(user1).borrow(tokenId1, toWei(5000), GAS);

      let position1 = await lending.getPosition(tokenId1);
      console.log("   Position 1 tick range: [", position1.tickLower.toString(), ",", position1.tickUpper.toString(), "]");
      console.log("   Position 1 collateralPerTick:", position1.collateralPerTick.toString());

      // Check tick info at tickLower
      let tickInfo = await lending.getTickInfo(position1.tickLower);
      expect(tickInfo.collateralAmount).to.be.greaterThan(0);
      console.log("   Tick", position1.tickLower.toString(), "collateral:", tickInfo.collateralAmount.toString());

      // User 2: mint and borrow same amounts (same tick range)
      await tokenA.connect(user2).approve(await lending.getAddress(), toWei(10));
      const tx2 = await lending.connect(user2).mint(toWei(10));
      const tokenId2 = await getTokenIdFromMint(tx2);
      await lending.connect(user2).borrow(tokenId2, toWei(5000), GAS);

      // Tick info should have doubled collateral
      let tickInfoAfter = await lending.getTickInfo(position1.tickLower);
      expect(tickInfoAfter.collateralAmount).to.equal(tickInfo.collateralAmount * 2n);
      console.log("   Tick", position1.tickLower.toString(), "collateral (2 users):", tickInfoAfter.collateralAmount.toString());
    });
  });

  describe("🎯 Complete User Journey", function () {
    it("Should handle a complete lending cycle", async function () {
      console.log("\n   === Complete Lending Cycle ===");

      // 1. User mints position with collateral
      console.log("\n   1️⃣ Minting position with collateral...");
      const depositAmount = toWei(10); // 10 Token A = $10,000
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const tx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(tx);
      console.log("      Minted position NFT #" + tokenId);
      console.log("      Deposited: 10 Token A ($10,000)");

      let position = await lending.getPosition(tokenId);
      console.log("      Collateral:", fromWei(position.collateralAmount), "Token A");

      // 2. User borrows
      console.log("\n   2️⃣ Borrowing...");
      const borrowAmount = toWei(6000); // $6,000 (60% utilization)
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);
      console.log("      Borrowed: 6000 Token B ($6,000)");

      position = await lending.getPosition(tokenId);
      console.log("      Debt:", fromWei(position.debtAmount), "Token B");
      console.log("      Tick range: [", position.tickLower.toString(), ",", position.tickUpper.toString(), "]");
      console.log("      Health Factor:", (Number(await lending.getHealthFactor(tokenId)) / 10000).toFixed(2));

      // 3. User uses borrowed funds (e.g., swap on DEX)
      console.log("\n   3️⃣ Using borrowed funds on DEX...");
      await tokenB.connect(user1).approve(await dex.getAddress(), toWei(1000));
      await dex.connect(user1).swap(
        await tokenB.getAddress(),
        await tokenA.getAddress(),
        toWei(1000)
      );
      console.log("      Swapped 1000 Token B for 1 Token A");

      // 4. Partial repayment
      console.log("\n   4️⃣ Partial repayment...");
      const repayAmount = toWei(3000);
      await tokenB.connect(user1).approve(await lending.getAddress(), repayAmount);
      await lending.connect(user1).repay(tokenId, repayAmount, GAS);
      console.log("      Repaid: 3000 Token B");

      position = await lending.getPosition(tokenId);
      console.log("      Remaining debt:", fromWei(position.debtAmount), "Token B");
      console.log("      Tick range: [", position.tickLower.toString(), ",", position.tickUpper.toString(), "]");
      console.log("      New Health Factor:", (Number(await lending.getHealthFactor(tokenId)) / 10000).toFixed(2));

      // 5. Final repayment
      console.log("\n   5️⃣ Final repayment...");
      await tokenB.connect(user1).approve(await lending.getAddress(), toWei(10000));
      await lending.connect(user1).repay(tokenId, toWei(10000), GAS);

      position = await lending.getPosition(tokenId);
      console.log("      Debt fully repaid!");
      console.log("      Remaining debt:", fromWei(position.debtAmount));

      // 6. Redeem collateral
      console.log("\n   6️⃣ Redeeming collateral...");
      await lending.connect(user1).redeem(tokenId, depositAmount, GAS);

      position = await lending.getPosition(tokenId);
      console.log("      Collateral redeemed!");
      console.log("      Remaining collateral:", fromWei(position.collateralAmount));

      // 7. Burn position NFT
      console.log("\n   7️⃣ Burning position NFT...");
      await lending.connect(user1).burn(tokenId);
      console.log("      Position NFT burned!");

      console.log("\n   ✅ Complete cycle successful!");
    });
  });

  describe("🔄 Soft Liquidation Round-Trip (Price Lag)", function () {
    it("Should lose collateral after sell-cheap/buy-expensive rebalance cycle", async function () {
      /**
       * Demonstrates the price-lag problem with non-continuous rebalancing:
       *
       * Each tick represents a specific price level. But rebalance() is called
       * at arbitrary times, so collateral at tick B gets sold at the CURRENT
       * oracle price (lagged), not at tick B's theoretical price.
       *
       * Flow:
       * 1. currentTick at C (0). User deposits collateral → distributed at B ticks.
       * 2. Move tick to A (below position). Harmless — just moves pointer.
       * 3. Move tick UP through B → C. Sells collateral CHEAP (at low oracle price).
       * 4. Move tick DOWN through B → A. Buys back collateral EXPENSIVE (at high oracle price).
       *    → Ticks now hold LESS collateral than before.
       * 5. Move tick UP through B → C again. Sells reduced collateral.
       * 6. User tries to repay + redeem all original collateral.
       *    → FAILS: ticks have less collateral than position bookkeeping expects.
       */

      console.log("\n   === Price Lag Round-Trip Test ===");

      // Step 1: User creates position (currentTick = 0, right of position ticks)
      const depositAmount = toWei(10); // 10 Token A = $10,000
      const borrowAmount = toWei(5000); // $5,000 (50%)

      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const mintTx = await lending.connect(user1).mint(depositAmount);
      const tokenId = await getTokenIdFromMint(mintTx);
      await lending.connect(user1).borrow(tokenId, borrowAmount, GAS);

      const pos = await lending.getPosition(tokenId);
      const tickLower = pos.tickLower;
      const tickUpper = pos.tickUpper;
      const midTick = tickLower + (tickUpper - tickLower) / 2n;

      console.log("   Position ticks: [", tickLower.toString(), ",", tickUpper.toString(), "]");
      console.log("   Collateral:", fromWei(pos.collateralAmount), "Token A");

      // Record original collateral at mid tick
      const originalTickCollateral = (await lending.getTickInfo(midTick)).collateralAmount;
      console.log("   Tick", midTick.toString(), "original collateral:", originalTickCollateral.toString());

      // Step 2: Move tick to A (below position ticks)
      // Raise Token A → ratio shrinks → tick goes more negative
      console.log("\n   Step 2: Moving tick to A (below position)...");
      await oracle.setPrice(await tokenA.getAddress(), toWei(800));
      await lending.rebalance();
      let st = await lending.state();
      console.log("   currentTick at A:", st.currentTick.toString());

      // Step 3: Move tick UP through position (sell collateral CHEAP at $300-$450)
      console.log("\n   Step 3: Selling collateral CHEAP (Token A at $300-$450)...");
      await oracle.setPrice(await tokenA.getAddress(), toWei(450));
      await lending.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(350));
      await lending.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(300));
      await lending.rebalance();
      st = await lending.state();
      console.log("   currentTick at C:", st.currentTick.toString());

      // Verify: collateral sold, debt tokens at ticks
      let tickInfo = await lending.getTickInfo(midTick);
      console.log("   Tick", midTick.toString(), "collateral: 0, debt:", tickInfo.debtAmount.toString());
      expect(tickInfo.collateralAmount).to.equal(0);

      // Step 4: Move tick DOWN back to A (buy back collateral EXPENSIVE at $800)
      console.log("\n   Step 4: Buying back collateral EXPENSIVE (Token A at $800)...");
      await oracle.setPrice(await tokenA.getAddress(), toWei(800));
      await lending.rebalance();
      st = await lending.state();
      console.log("   currentTick at A:", st.currentTick.toString());

      // Check: ticks should have LESS collateral than original (sold cheap, bought expensive)
      tickInfo = await lending.getTickInfo(midTick);
      console.log("   Tick", midTick.toString(), "collateral after buyback:", tickInfo.collateralAmount.toString());
      console.log("   Original was:", originalTickCollateral.toString());
      console.log("   Loss per tick:", (originalTickCollateral - tickInfo.collateralAmount).toString());

      // Step 5: Move tick UP past position again so user can interact
      console.log("\n   Step 5: Moving tick back to C (above position)...");
      await oracle.setPrice(await tokenA.getAddress(), toWei(450));
      await lending.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(350));
      await lending.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(300));
      await lending.rebalance();
      st = await lending.state();
      console.log("   currentTick:", st.currentTick.toString());
      expect(st.currentTick).to.be.greaterThan(tickUpper);

      // Step 6: Check real collateral via getRealCollateral()
      console.log("\n   Step 6: Measuring price-lag loss via getRealCollateral()...");
      await oracle.setPrice(await tokenA.getAddress(), toWei(1000));

      const realCollateral = await lending.getRealCollateral(tokenId);
      const bookCollateral = pos.collateralAmount;

      console.log("   Book collateral (position thinks):", fromWei(bookCollateral), "Token A");
      console.log("   Real collateral (accounting for price lag):", fromWei(realCollateral), "Token A");
      console.log("   Loss:", fromWei(bookCollateral - realCollateral), "Token A");
      console.log("   Retained:", ((Number(realCollateral) / Number(bookCollateral)) * 100).toFixed(2) + "%");

      // Real collateral should be LESS than book collateral — proving the price-lag loss
      expect(realCollateral).to.be.lessThan(bookCollateral);

      // Check individual tick coefficient
      tickInfo = await lending.getTickInfo(midTick);
      console.log("   Tick", midTick.toString(), "swapPriceRatio:", tickInfo.swapPriceRatio.toString());
      console.log("   (1e18 = no loss, lower = more loss)");

      // Now repay + redeem should WORK (using swapPriceRatio-adjusted removal)
      console.log("\n   Step 7: User repays debt and redeems real collateral...");
      await tokenB.connect(user1).approve(await lending.getAddress(), borrowAmount);
      await lending.connect(user1).repay(tokenId, borrowAmount, GAS);

      const posAfterRepay = await lending.getPosition(tokenId);
      console.log("   Debt after repay:", fromWei(posAfterRepay.debtAmount));

      // Redeem only the REAL collateral (not the book value)
      const userBalanceBefore = await tokenA.balanceOf(user1.address);
      await lending.connect(user1).redeem(tokenId, realCollateral, GAS);
      const userBalanceAfter = await tokenA.balanceOf(user1.address);
      const recovered = userBalanceAfter - userBalanceBefore;

      console.log("   Original deposit:", fromWei(bookCollateral), "Token A");
      console.log("   Recovered:", fromWei(recovered), "Token A");
      console.log("   Loss (price lag):", fromWei(bookCollateral - recovered), "Token A");

      // Trying to redeem the FULL book amount should fail
      // (only real collateral is available)
      expect(recovered).to.be.lessThan(bookCollateral);

      console.log("\n   ✅ Position correctly settled — user bears the price-lag loss");
    });
  });

  describe("🔀 Two Positions Sharing Ticks (Snapshot Isolation)", function () {
    it("Position created after rebalance should not inherit prior losses", async function () {
      /**
       * Simple scenario:
       * 1. Position A created, borrows → collateral at ticks
       * 2. One rebalance DOWN (past ticks, harmless)
       * 3. One rebalance UP (through ticks, sells collateral — damages swapPriceRatio)
       * 4. Position B created at same ticks (snapshot captures degraded ratio)
       * 5. No further rebalance → B's effective ratio = current/snapshot = exactly 1.0
       * 6. A's effective ratio = current/1e18 < 1.0 (loss)
       */

      console.log("\n   === Shared Ticks Snapshot Isolation Test ===");

      // Step 1: User1 creates Position A
      const depositAmount = toWei(10);
      const borrowAmount = toWei(5000);

      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      const txA = await lending.connect(user1).mint(depositAmount);
      const tokenIdA = await getTokenIdFromMint(txA);
      await lending.connect(user1).borrow(tokenIdA, borrowAmount, GAS);

      const posA = await lending.getPosition(tokenIdA);
      console.log("   Position A ticks: [", posA.tickLower.toString(), ",", posA.tickUpper.toString(), "]");

      // Step 2: One rebalance DOWN (move tick below position — harmless)
      await oracle.setPrice(await tokenA.getAddress(), toWei(800));
      await lending.rebalance();
      console.log("   Tick moved below position (harmless)");

      // Step 3: One rebalance UP (move tick above position — sells collateral cheap)
      await oracle.setPrice(await tokenA.getAddress(), toWei(300));
      await lending.rebalance(GAS);
      console.log("   Tick moved UP through position (sold collateral at $300)");

      // Read swapPriceRatio and compute exact expected realA
      // A's snapshot was 1e18 (created on clean ticks), so effectiveRatio = swapPriceRatio / 1e18
      // expectedRealA = sum of (collateralPerTick * swapPriceRatio[tick] / 1e18) for each tick
      let expectedRealA = 0n;
      for (let tick = posA.tickLower; tick <= posA.tickUpper; tick++) {
        const ti = await lending.getTickInfo(tick);
        expectedRealA += (BigInt(posA.collateralPerTick) * ti.swapPriceRatio) / BigInt(1e18);
      }

      const realA = await lending.getRealCollateral(tokenIdA);
      console.log("   Expected realA (computed from tick ratios):", fromWei(expectedRealA));
      console.log("   Actual realA (getRealCollateral):", fromWei(realA));
      expect(realA).to.equal(expectedRealA);

      // Step 4: User2 creates Position B at the same ticks
      await oracle.setPrice(await tokenA.getAddress(), toWei(1000));

      await tokenA.connect(user2).approve(await lending.getAddress(), depositAmount);
      const txB = await lending.connect(user2).mint(depositAmount);
      const tokenIdB = await getTokenIdFromMint(txB);
      await lending.connect(user2).borrow(tokenIdB, borrowAmount, GAS);

      const posB = await lending.getPosition(tokenIdB);
      console.log("   Position B ticks: [", posB.tickLower.toString(), ",", posB.tickUpper.toString(), "]");

      // Step 5: B's snapshot == current ratio → effectiveRatio = exactly 1.0 → no loss
      const realB = await lending.getRealCollateral(tokenIdB);
      expect(realB).to.equal(posB.collateralAmount); // capped at book value, 0 loss

      console.log("\n   Position A: real =", fromWei(realA), "Token A (lost", fromWei(posA.collateralAmount - realA), ")");
      console.log("   Position B: real =", fromWei(realB), "Token A (lost exactly 0)");
    });
  });

  describe("🎯 Single-Tick Hardcoded Test", function () {
    it("Should produce exact expected values with 1-tick range", async function () {
      // Deploy a separate lending instance with very tight threshold → ~1 tick range
      const TickLendingProtocol = await ethers.getContractFactory("TickLendingProtocol");
      const MockLiquidityProvider = await ethers.getContractFactory("MockLiquidityProvider");

      const lp = await MockLiquidityProvider.deploy(await oracle.getAddress());
      await lp.waitForDeployment();

      const lend = await TickLendingProtocol.deploy(
        await oracle.getAddress(),
        await tokenA.getAddress(),
        await tokenB.getAddress(),
        await dex.getAddress(),
        await lp.getAddress(),
        9970 // Very tight threshold → ~2 tick range
      );
      await lend.waitForDeployment();

      // Position A: deposit 10 Token A, borrow 5000 Token B (prices from beforeEach: A=$1000, B=$1)
      const depositAmount = toWei(10);
      const borrowAmount = toWei(5000);
      await tokenA.connect(user1).approve(await lend.getAddress(), depositAmount);
      const txA = await lend.connect(user1).mint(depositAmount);
      const receiptA = await txA.wait();
      const tokenIdA = receiptA.logs.find(l => l.fragment && l.fragment.name === "PositionCreated").args.tokenId;
      await lend.connect(user1).borrow(tokenIdA, borrowAmount, GAS);

      const posA = await lend.getPosition(tokenIdA);
      expect(posA.tickLower).to.equal(-4147);
      expect(posA.tickUpper).to.equal(-4145); // 2-tick range
      expect(posA.collateralPerTick).to.equal(toWei(5)); // 10e18 / 2 ticks

      // Rebalance: DOWN (harmless), then UP through position at $300 (sells collateral cheap)
      await oracle.setPrice(await tokenA.getAddress(), toWei(800));
      await lend.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(300));
      await lend.rebalance(GAS);

      // swapPriceRatio ~0.6 at each tick (sold at $300 vs ~$500 theoretical)
      const tickInfoLower = await lend.getTickInfo(posA.tickLower);
      const tickInfoUpper = await lend.getTickInfo(posA.tickUpper);
      expectApprox(tickInfoLower.swapPriceRatio, toWei(0.599), 1e15);
      expectApprox(tickInfoUpper.swapPriceRatio, toWei(0.601), 1e15);

      const realA = await lend.getRealCollateral(tokenIdA);
      expectApprox(realA, toWei(9.0), 1e16); // lost ~1.0 Token A from price lag

      // Position B: same params, created AFTER rebalance damage
      await oracle.setPrice(await tokenA.getAddress(), toWei(1000));
      await tokenA.connect(user2).approve(await lend.getAddress(), depositAmount);
      const txB = await lend.connect(user2).mint(depositAmount);
      const receiptB = await txB.wait();
      const tokenIdB = receiptB.logs.find(l => l.fragment && l.fragment.name === "PositionCreated").args.tokenId;
      await lend.connect(user2).borrow(tokenIdB, borrowAmount, GAS);

      const realB = await lend.getRealCollateral(tokenIdB);
      const posBB = await lend.getPosition(tokenIdB);
      expect(realB).to.equal(posBB.collateralAmount); // capped at book value, 0 loss
    });
  });

  describe("✅ Deposit on Half-Liquidated Position", function () {
    it("Should allow deposit and use real collateral for reconstruction", async function () {
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(100));
      const tx = await lending.connect(user1).mint(toWei(10));
      const tokenId = await getTokenIdFromMint(tx);
      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      const pos = await lending.getPosition(tokenId);
      const realBefore = await lending.getRealCollateral(tokenId);

      // Rebalance to MIDDLE of position range — half-liquidation
      await oracle.setPrice(await tokenA.getAddress(), toWei(800));
      await lending.rebalance();
      await oracle.setPrice(await tokenA.getAddress(), toWei(450));
      await lending.rebalance(GAS);

      const st = await lending.state();
      expect(st.currentTick).to.be.greaterThan(pos.tickLower); // inside range
      expect(st.currentTick).to.be.lessThan(pos.tickUpper);

      // Real collateral is now less than book value (some ticks liquidated)
      const realAfterRebalance = await lending.getRealCollateral(tokenId);
      expect(realAfterRebalance).to.be.lessThan(realBefore);

      // Deposit 5 more Token A at current price ($450)
      // Don't change oracle price — currentTick must stay where it is
      // The new tick range (computed from realCollateral+5 at $450 prices) should fit below currentTick
      await lending.connect(user1).deposit(tokenId, toWei(5), GAS);

      const posAfter = await lending.getPosition(tokenId);
      const realAfterDeposit = await lending.getRealCollateral(tokenId);

      // Book collateral should be realCollateral + 5 (not old book + 5)
      expectApprox(posAfter.collateralAmount, realAfterRebalance + toWei(5), 1e15);

      // Real collateral after deposit should also reflect the new amount
      expectApprox(realAfterDeposit, realAfterRebalance + toWei(5), 1e15);
    });
  });
});
