const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SoftbandsPool", function () {
  let pool, collateral, debt, oracle, dex, aave;
  let user1, user2;

  const toWei = (n) => ethers.parseEther(n.toString());
  const TICK_SPACING = 50; // 0.5% per tick boundary (from doc)

  function sqrtPriceAtTick(tick) {
    return Math.sqrt(1.0001 ** tick);
  }

  function idealCollateral(L, tickLower, tickUpper) {
    return Number(L) * (1 / sqrtPriceAtTick(tickLower) - 1 / sqrtPriceAtTick(tickUpper));
  }

  function idealDebt(L, tickLower, tickUpper) {
    return Number(L) * (sqrtPriceAtTick(tickUpper) - sqrtPriceAtTick(tickLower));
  }

  beforeEach(async function () {
    [, user1, user2] = await ethers.getSigners();

    const MockERC20 = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
    collateral = await MockERC20.deploy("Collateral", "COL");
    debt = await MockERC20.deploy("Debt", "DEBT");

    const MockOracle = await ethers.getContractFactory("MockOracle");
    oracle = await MockOracle.deploy();

    const MockDEX = await ethers.getContractFactory("MockDEX");
    dex = await MockDEX.deploy(await oracle.getAddress());

    const MockAavePool = await ethers.getContractFactory("MockAavePool");
    aave = await MockAavePool.deploy();

    const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
    pool = await SoftbandsPool.deploy(
      await collateral.getAddress(),
      await debt.getAddress(),
      TICK_SPACING,
      await oracle.getAddress(),
      await dex.getAddress(),
      await aave.getAddress()
    );

    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await oracle.setPrice(await debt.getAddress(), toWei(1));

    // sqrtPriceX96 = sqrt(token1/token0) = sqrt(colPrice/debtPrice) = sqrt(2000)
    // tick ≈ 76012
    const sqrtPriceX96 = 3543191142285914205922034323968n;
    await pool.initialize(sqrtPriceX96);

    await collateral.mint(user1.address, toWei(1000));
    await collateral.connect(user1).approve(await pool.getAddress(), toWei(1000));
  });

  it("Should calculate loss when price drops through one tick", async function () {
    const slot0 = await pool.slot0();
    const currentTick = Number(slot0.tick);

    // Position 1 tick below cursor — holds 100% collateral
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 1000000000000000000n; // 1e18

    const tx = await pool.connect(user1).openPosition(tickLower, tickUpper, L);
    const receipt = await tx.wait();
    const tokenId = receipt.logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    expect(await pool.getPositionLoss(tokenId)).to.equal(0); // no loss yet

    // Drop collateral price from $2000 to $1900 — cursor moves down through position
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const loss = await pool.getPositionLoss(tokenId);

    // loss = idealDebt - actualDebt
    // actualDebt = idealCollateral * oraclePrice / debtPrice
    const col = idealCollateral(L, tickLower, tickUpper);
    const ideal = idealDebt(L, tickLower, tickUpper);
    const actual = col * 1900 / 1; // DEX at $1900
    const expectedLoss = ideal - actual;

    const tolerance = BigInt(Math.round(expectedLoss * 0.03));
    expect(loss).to.be.closeTo(BigInt(Math.round(expectedLoss)), tolerance);
  });

  it("Should handle round-trip: rebalance down, rebalance up, close position", async function () {
    const slot0 = await pool.slot0();
    const currentTick = Number(slot0.tick);

    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 1000000000000000000n;

    const tx = await pool.connect(user1).openPosition(tickLower, tickUpper, L);
    const receipt = await tx.wait();
    const tokenId = receipt.logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    const colBefore = await collateral.balanceOf(user1.address);

    // Step 1: price drops $2000 → $1900, cursor moves DOWN through position
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const lossAfterDown = await pool.getPositionLoss(tokenId);
    expect(lossAfterDown).to.be.gt(0); // loss from selling at worse price

    // Step 2: price recovers $1900 → $2000, cursor moves UP back through position
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const lossAfterUp = await pool.getPositionLoss(tokenId);
    expect(lossAfterUp).to.be.gte(lossAfterDown); // loss can only grow (round-trip cost)

    // Step 3: close position
    const closeTx = await pool.connect(user1).closePosition(tokenId);
    const closeReceipt = await closeTx.wait();
    const closeEvent = closeReceipt.logs.find(l => l.fragment?.name === "PositionClosed");

    const colAfter = await collateral.balanceOf(user1.address);
    const pos = await pool.getPosition(tokenId);

    expect(pos.liquidity).to.equal(0); // position cleared

    // User lost some collateral due to round-trip price lag
    // lossRealized is in debt terms, convert to collateral: loss / $2000
    const lossInCol = Number(closeEvent.args.lossRealized) / 2000;
    expect(lossInCol).to.be.gt(0); // some loss occurred

    // collateralReturned = fullCollateral - lossInCollateral
    // user balance change should reflect the loss
    // collateralReturned = fullCollateral - lossInCollateral
    const deposited = colBefore - colAfter;
    // deposited can be slightly negative due to rounding in buyback
    expect(deposited).to.be.closeTo(0n, toWei(0.001)); // net loss is tiny for 1-tick round-trip
  });

  it("Should return exact collateral when closing without rebalance", async function () {
    const currentTick = Number((await pool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 1000000000000000000n;

    const colBefore = await collateral.balanceOf(user1.address);
    const tx = await pool.connect(user1).openPosition(tickLower, tickUpper, L);
    const tokenId = (await tx.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    expect(await pool.getPositionLoss(tokenId)).to.equal(0);

    await pool.connect(user1).closePosition(tokenId);
    const colAfter = await collateral.balanceOf(user1.address);

    expect(colAfter).to.equal(colBefore); // no rebalance → no loss → exact return
  });

  it("Should isolate losses between two positions with different snapshots", async function () {
    const currentTick = Number((await pool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 1000000000000000000n;

    // P1 opens before any rebalance
    await collateral.mint(user2.address, toWei(1000));
    await collateral.connect(user2).approve(await pool.getAddress(), toWei(1000));

    const tx1 = await pool.connect(user1).openPosition(tickLower, tickUpper, L);
    const tokenId1 = (await tx1.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    // Rebalance #1: price drops
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const loss1after1 = await pool.getPositionLoss(tokenId1);
    expect(loss1after1).to.be.gt(0); // P1 suffered

    // Price recovers, rebalance back
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await pool.rebalance({ gasLimit: 30_000_000 });

    // P2 opens AFTER rebalance #1 round-trip
    const tx2 = await pool.connect(user2).openPosition(tickLower, tickUpper, L);
    const tokenId2 = (await tx2.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    expect(await pool.getPositionLoss(tokenId2)).to.equal(0); // P2 starts clean

    // Rebalance #2: another price drop
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const loss1final = await pool.getPositionLoss(tokenId1);
    const loss2final = await pool.getPositionLoss(tokenId2);

    expect(loss1final).to.be.gt(loss2final); // P1 has losses from both rebalances
    expect(loss2final).to.be.gt(0);          // P2 has loss only from rebalance #2
  });

  it("Should allow reopening position after partial liquidation", async function () {
    const currentTick = Number((await pool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 1000000000000000000n;

    // Open position
    const tx1 = await pool.connect(user1).openPosition(tickLower, tickUpper, L);
    const tokenId1 = (await tx1.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;
    // Partial liquidation: price drops
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.rebalance({ gasLimit: 30_000_000 });

    const loss = await pool.getPositionLoss(tokenId1);
    expect(loss).to.be.gt(0);

    // Close damaged position
    await pool.connect(user1).closePosition(tokenId1);

    // Price recovers
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));

    // Reopen with MORE liquidity — user adds extra collateral to "revive"
    const L2 = L * 2n;
    const tx2 = await pool.connect(user1).openPosition(tickLower, tickUpper, L2);
    const tokenId2 = (await tx2.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;

    const pos2 = await pool.getPosition(tokenId2);
    expect(pos2.liquidity).to.equal(L2);                  // double liquidity
    expect(await pool.getPositionLoss(tokenId2)).to.equal(0); // fresh start, no inherited loss
  });
});
