const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("SoftbandsPool", function () {
  let pool, collateral, debt, oracle, aave;
  let user1, user2, solver;

  const toWei = (n) => ethers.parseEther(n.toString());
  const TICK_SPACING = 50;

  // Auction params
  const GAP_THRESHOLD = toWei(0.005); // 0.5%
  const CONVEXITY_K = toWei(10);       // quadratic multiplier
  const DISCOUNT_MAX = toWei(0.05);    // 5% cap

  // Solver buys aggressively: max collateral, lowest possible sqrt price (MIN_SQRT_RATIO + 1)
  const MIN_SQRT = 4295128739n;
  const MAX_SQRT = 1461446703485210103287273052203988822378723970342n;

  beforeEach(async function () {
    [, user1, user2, solver] = await ethers.getSigners();

    const MockERC20 = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
    collateral = await MockERC20.deploy("Collateral", "COL");
    debt = await MockERC20.deploy("Debt", "DEBT");

    const MockOracle = await ethers.getContractFactory("MockOracle");
    oracle = await MockOracle.deploy();

    const MockAavePool = await ethers.getContractFactory("MockAavePool");
    aave = await MockAavePool.deploy();
    // Pre-fund Aave with extra collateral for testing (covers losses from fills)
    await collateral.mint(await aave.getAddress(), toWei(100));

    const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
    pool = await SoftbandsPool.deploy(
      await collateral.getAddress(),
      await debt.getAddress(),
      TICK_SPACING,
      await oracle.getAddress(),
      await aave.getAddress(),
      GAP_THRESHOLD,
      CONVEXITY_K,
      DISCOUNT_MAX
    );

    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await oracle.setPrice(await debt.getAddress(), toWei(1));

    // sqrt(2000) * 2^96
    const sqrtPriceX96 = 3543191142285914205922034323968n;
    await pool.initialize(sqrtPriceX96);

    // Users
    await collateral.mint(user1.address, toWei(1000));
    await collateral.connect(user1).approve(await pool.getAddress(), toWei(1000));
    await collateral.mint(user2.address, toWei(1000));
    await collateral.connect(user2).approve(await pool.getAddress(), toWei(1000));

    // Solver — has lots of debt tokens to spend
    await debt.mint(solver.address, toWei(1000000));
    await debt.connect(solver).approve(await pool.getAddress(), toWei(1000000));
    await collateral.mint(solver.address, toWei(1000));
    await collateral.connect(solver).approve(await pool.getAddress(), toWei(1000));
  });

  async function openPos(user, L) {
    const currentTick = Number((await pool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const tx = await pool.connect(user).openPosition(tickLower, tickUpper, L);
    const tokenId = (await tx.wait()).logs.find(l => l.fragment?.name === "PositionOpened").args.tokenId;
    return { tokenId, tickLower, tickUpper };
  }

  it("Solver fills when oracle price drops, position takes loss", async function () {
    const L = 1000000000000000000n;

    // Lender model: opening a position should borrow debt tokens to the user
    const userDebtBefore = await debt.balanceOf(user1.address);
    const { tokenId } = await openPos(user1, L);
    const userDebtAfter = await debt.balanceOf(user1.address);
    expect(userDebtAfter - userDebtBefore).to.be.gt(0); // user received debt tokens against their collateral

    expect(await pool.getPositionLoss(tokenId)).to.equal(0);

    await oracle.setPrice(await collateral.getAddress(), toWei(1900));

    const debtBefore = await debt.balanceOf(solver.address);
    const colBefore = await collateral.balanceOf(solver.address);
    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const debtPaid = debtBefore - (await debt.balanceOf(solver.address));
    const colReceived = (await collateral.balanceOf(solver.address)) - colBefore;

    expect(colReceived).to.be.gt(0);
    expect(debtPaid).to.be.gt(0);
    expect(await pool.getPositionLoss(tokenId)).to.be.gt(0);
  });

  it("fill reverts when gap is below threshold (anti-fluctuation)", async function () {
    const L = 1000000000000000000n;
    await openPos(user1, L);

    // Drop price by 0.25% — below 0.5% threshold
    await oracle.setPrice(await collateral.getAddress(), toWei(1995));

    await expect(
      pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 })
    ).to.be.revertedWith("GapTooSmall");
  });

  it("Partial fill: solver budget limits collateral taken", async function () {
    const L = 1000000000000000000n;
    await openPos(user1, L);

    await oracle.setPrice(await collateral.getAddress(), toWei(1900));

    // Solver wants only tiny amount
    const tinyBudget = toWei(0.0001);
    const colBefore = await collateral.balanceOf(solver.address);
    await pool.connect(solver).fill(tinyBudget, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const colReceived = (await collateral.balanceOf(solver.address)) - colBefore;

    expect(colReceived).to.be.gt(0);
    expect(colReceived).to.be.lte(tinyBudget); // didn't exceed budget
  });

  it("Round-trip: fill down, fillUp, close position", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);
    const colBefore = await collateral.balanceOf(user1.address);

    // Drop → fill down
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    expect(await pool.getPositionLoss(tokenId)).to.be.gt(0);

    // Recover → fillUp
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await pool.connect(solver).fillUp(toWei(100), MAX_SQRT - 1n, { gasLimit: 30_000_000 });

    // Approve debt repayment for close
    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000000));

    // Close
    await pool.connect(user1).closePosition(tokenId);
    const colAfter = await collateral.balanceOf(user1.address);

    const lost = colBefore - colAfter;
    expect(lost).to.be.closeTo(0n, toWei(0.01)); // small loss from round-trip
  });

  it("Loss isolation: P1 before fill, P2 after fill", async function () {
    const L = 1000000000000000000n;

    const { tokenId: id1 } = await openPos(user1, L);

    // Fill #1: drops, then recovers
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const loss1mid = await pool.getPositionLoss(id1);
    expect(loss1mid).to.be.gt(0);

    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await pool.connect(solver).fillUp(toWei(100), MAX_SQRT - 1n, { gasLimit: 30_000_000 });

    // P2 opens AFTER first fill round-trip
    const { tokenId: id2 } = await openPos(user2, L);
    expect(await pool.getPositionLoss(id2)).to.equal(0);

    // Fill #2
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    const loss1Final = await pool.getPositionLoss(id1);
    const loss2Final = await pool.getPositionLoss(id2);

    expect(loss1Final).to.be.gt(loss2Final);
    expect(loss2Final).to.be.gt(0);
  });

  it("closePosition reverts if user has not approved debt repayment", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // user got debt tokens but never approves the pool to pull them back
    await expect(
      pool.connect(user1).closePosition(tokenId)
    ).to.be.revertedWith("Allowance");
  });

  it("closePosition reverts if user spent the debt and has insufficient balance", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // user transfers all debt away (e.g., spent it elsewhere)
    const userDebt = await debt.balanceOf(user1.address);
    await debt.connect(user1).transfer(solver.address, userDebt);

    // approve, but balance is 0
    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000000));

    await expect(
      pool.connect(user1).closePosition(tokenId)
    ).to.be.revertedWith("Insufficient");
  });

  it("Loss matches predicted formula when discount is capped at discountMax", async function () {
    const L = toWei(1);
    const { tokenId, tickLower, tickUpper } = await openPos(user1, L);

    // Drop collateral price 5% → gap ≈ 0.05 → discount caps at discountMax (5%)
    const oraclePrice = 1900;
    await oracle.setPrice(await collateral.getAddress(), toWei(oraclePrice));

    // Option 1 pricing: solver pays oracle*fillFactor per collateral, not curve price.
    //   idealDebt    = L * (√P_high - √P_low)        (V3 curve)
    //   idealCol     = L * (1/√P_low - 1/√P_high)    (V3 curve)
    //   actualDebt   = idealCol * oraclePrice * fillFactor
    //   loss = idealDebt - actualDebt
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const Lf = Number(L);
    const idealDebtF = Lf * (sqrtHigh - sqrtLow);
    const idealColF = Lf * (1 / sqrtLow - 1 / sqrtHigh);
    const fillFactor = 0.95; // 1 - discountMax
    const actualDebtF = idealColF * oraclePrice * fillFactor;
    const expectedLoss = BigInt(Math.round(idealDebtF - actualDebtF));

    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const actualLoss = await pool.getPositionLoss(tokenId);

    // 0.5% tolerance — only error source is JS Math.sqrt precision
    const tolerance = expectedLoss / 200n;
    expect(actualLoss).to.be.closeTo(expectedLoss, tolerance);
  });
});
