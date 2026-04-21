const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("NFT-Based Tick Lending Protocol", function () {
  let oracle, lending, positionNFT;
  let tokenA, tokenB;
  let owner, user1, user2;

  const toWei = (amount) => ethers.parseEther(amount.toString());
  const fromWei = (amount) => ethers.formatEther(amount);
  const GAS = { gasLimit: 200_000_000 };

  beforeEach(async function () {
    [owner, user1, user2] = await ethers.getSigners();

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

    // Deploy Liquidity Provider
    const MockLP = await ethers.getContractFactory("MockLiquidityProvider");
    const liquidityProvider = await MockLP.deploy(await oracle.getAddress());
    await liquidityProvider.waitForDeployment();

    // Deploy Lending Protocol with fixed collateral (tokenA) and borrow (tokenB) tokens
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
    
    // Get PositionNFT address
    const nftAddress = await lending.positionNFT();
    positionNFT = await ethers.getContractAt("PositionNFT", nftAddress);

    console.log("✅ Contracts deployed");
    console.log("   Lending Protocol:", await lending.getAddress());
    console.log("   Position NFT:", nftAddress);
    console.log("   Fixed Collateral Token:", await tokenA.getAddress());
    console.log("   Fixed Borrow Token:", await tokenB.getAddress());

    // Setup prices
    await oracle.setPrice(await tokenA.getAddress(), toWei(1000)); // $1000
    await oracle.setPrice(await tokenB.getAddress(), toWei(1));    // $1

    // Setup protocol liquidity
    await tokenB.approve(await lending.getAddress(), toWei(10000000));
    // await lending.supply(toWei(1000000));

    // Distribute tokens to users
    await tokenA.transfer(user1.address, toWei(100));
    await tokenB.transfer(user1.address, toWei(100000));
    await tokenA.transfer(user2.address, toWei(100));
    await tokenB.transfer(user2.address, toWei(100000));
    
    console.log("✅ Setup complete\n");
  });

  describe("🎨 NFT Position Creation", function () {
    it("Should mint NFT when creating position", async function () {
      const depositAmount = toWei(10);
      await tokenA.connect(user1).approve(await lending.getAddress(), depositAmount);
      
      const tx = await lending.connect(user1).mint(depositAmount);
      const receipt = await tx.wait();
      
      // Check NFT was minted
      const balance = await positionNFT.balanceOf(user1.address);
      expect(balance).to.equal(1n);
      
      // Check NFT owner
      const tokenId = 1n;
      const nftOwner = await positionNFT.ownerOf(tokenId);
      expect(nftOwner).to.equal(user1.address);
      
      console.log("   ✅ NFT minted! Token ID:", tokenId);
      console.log("   NFT Owner:", nftOwner);
      console.log("   User NFT balance:", balance.toString());
    });

    it("Should allow multiple positions per user", async function () {
      console.log("\n   Creating multiple positions for same user...\n");
      
      // Position 1
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10));
      
      // Position 2
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(5));
      await lending.connect(user1).mint(toWei(5));
      
      // Position 3
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(15));
      await lending.connect(user1).mint(toWei(15));
      
      const balance = await positionNFT.balanceOf(user1.address);
      expect(balance).to.equal(3n);
      
      // Check each position
      const pos1 = await lending.getPosition(1);
      const pos2 = await lending.getPosition(2);
      const pos3 = await lending.getPosition(3);
      
      console.log("   Position 1 (NFT #1):", fromWei(pos1.collateralAmount), "Token A");
      console.log("   Position 2 (NFT #2):", fromWei(pos2.collateralAmount), "Token A");
      console.log("   Position 3 (NFT #3):", fromWei(pos3.collateralAmount), "Token A");
      console.log("\n   User has", balance.toString(), "position NFTs! ✅\n");
    });
  });

  describe("🔄 NFT Transferability", function () {
    it("Should allow transferring position NFT", async function () {
      // User1 creates position
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10));
      
      const tokenId = 1n;
      
      console.log("\n   Initial owner:", await positionNFT.ownerOf(tokenId));
      
      // Transfer NFT to user2
      await positionNFT.connect(user1).transferFrom(user1.address, user2.address, tokenId);
      
      const newOwner = await positionNFT.ownerOf(tokenId);
      expect(newOwner).to.equal(user2.address);
      
      console.log("   After transfer:", newOwner);
      console.log("   ✅ NFT successfully transferred!\n");
    });

    it("Should allow new owner to manage transferred position", async function () {
      // User1 creates position and borrows
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      await lending.connect(user1).mint(toWei(10));
      
      const tokenId = 1n;
      await lending.connect(user1).borrow(tokenId, toWei(5000), GAS);

      console.log("\n   Original owner (user1) borrowed: 5000 Token B");

      // Transfer NFT to user2
      await positionNFT.connect(user1).transferFrom(user1.address, user2.address, tokenId);
      console.log("   NFT transferred to user2");

      // User2 can now repay (new owner)
      await tokenB.connect(user2).approve(await lending.getAddress(), toWei(2500));
      await lending.connect(user2).repay(tokenId, toWei(2500), GAS);
      
      const position = await lending.getPosition(tokenId);
      expect(position.debtAmount).to.equal(toWei(2500));
      
      console.log("   New owner (user2) repaid: 2500 Token B");
      console.log("   Remaining debt:", fromWei(position.debtAmount));
      console.log("   ✅ New owner can manage position!\n");
    });
  });

  describe("🎯 Complete NFT Position Lifecycle", function () {
    it("Should handle full lifecycle with NFT", async function () {
      console.log("\n   ========================================");
      console.log("   COMPLETE NFT POSITION LIFECYCLE");
      console.log("   ========================================\n");
      
      // 1. Create position (mints NFT)
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(10));
      const tx = await lending.connect(user1).mint(toWei(10));
      
      const tokenId = 1n;
      console.log("   1. Position created - NFT #", tokenId, "minted");
      
      // 2. Borrow against position
      await lending.connect(user1).borrow(tokenId, toWei(6000), GAS);
      let position = await lending.getPosition(tokenId);
      let health = await lending.getHealthFactor(tokenId);
      let currentTick = await lending.getCurrentTick(tokenId);
      
      console.log("\n   2. Borrowed: 6000 Token B");
      console.log("      Tick Range: [", position.tickLower, ",", position.tickUpper, "]");
      console.log("      Current Tick:", currentTick);
      console.log("      Health:", (Number(health) / 100).toFixed(2) + "%");
      
      // 3. Repay debt
      await tokenB.connect(user1).approve(await lending.getAddress(), toWei(6000));
      await lending.connect(user1).repay(tokenId, toWei(6000), GAS);

      position = await lending.getPosition(tokenId);
      console.log("\n   3. Repaid all debt");
      console.log("      Remaining debt:", fromWei(position.debtAmount));

      // 4. Withdraw collateral
      await lending.connect(user1).redeem(tokenId, toWei(10), GAS);

      position = await lending.getPosition(tokenId);
      console.log("\n   4. Withdrew all collateral");
      console.log("      Remaining collateral:", fromWei(position.collateralAmount));

      // 5. Close position (burn NFT)
      await lending.connect(user1).burn(tokenId, GAS);
      
      // NFT should be burned
      const balance = await positionNFT.balanceOf(user1.address);
      expect(balance).to.equal(0n);
      
      console.log("\n   5. Position closed - NFT burned");
      console.log("      User NFT balance:", balance.toString());
      
      console.log("\n   ✅ Complete lifecycle successful!");
      console.log("   ========================================\n");
    });
  });

  describe("👥 Multiple Users with NFTs", function () {
    it("Should handle multiple users with multiple positions", async function () {
      console.log("\n   Multiple users creating positions...\n");
      
      // User1 creates 2 positions
      await tokenA.connect(user1).approve(await lending.getAddress(), toWei(20));
      await lending.connect(user1).mint(toWei(10));
      await lending.connect(user1).mint(toWei(10));
      
      // User2 creates 2 positions
      await tokenA.connect(user2).approve(await lending.getAddress(), toWei(20));
      await lending.connect(user2).mint(toWei(8));
      await lending.connect(user2).mint(toWei(12));
      
      const user1Balance = await positionNFT.balanceOf(user1.address);
      const user2Balance = await positionNFT.balanceOf(user2.address);
      
      console.log("   User1 NFT balance:", user1Balance.toString());
      console.log("   User2 NFT balance:", user2Balance.toString());
      
      // Check ownership
      expect(await positionNFT.ownerOf(1)).to.equal(user1.address);
      expect(await positionNFT.ownerOf(2)).to.equal(user1.address);
      expect(await positionNFT.ownerOf(3)).to.equal(user2.address);
      expect(await positionNFT.ownerOf(4)).to.equal(user2.address);
      
      console.log("\n   NFT #1 owner:", await positionNFT.ownerOf(1));
      console.log("   NFT #2 owner:", await positionNFT.ownerOf(2));
      console.log("   NFT #3 owner:", await positionNFT.ownerOf(3));
      console.log("   NFT #4 owner:", await positionNFT.ownerOf(4));
      
      console.log("\n   ✅ Multiple users with multiple positions!");
    });
  });
});
