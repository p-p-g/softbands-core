import { expect } from "chai";
import { ethers } from "hardhat";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import {
  SoftbandsPool,
  MockERC20,
  MockOracle,
  MockAavePool,
} from "../typechain-types";

describe("SoftbandsPool", function () {
  let pool: SoftbandsPool;
  let collateral: MockERC20;
  let debt: MockERC20;
  let oracle: MockOracle;
  let aave: MockAavePool;
  let user1: HardhatEthersSigner;
  let user2: HardhatEthersSigner;
  let solver: HardhatEthersSigner;

  const toWei = (n: number | string): bigint => ethers.parseEther(n.toString());
  const TICK_SPACING = 50;

  // Auction params
  const GAP_THRESHOLD = toWei(0.005); // 0.5%
  const CONVEXITY_K = toWei(10);       // quadratic multiplier
  const DISCOUNT_MAX = toWei(0.05);    // 5% cap
  const LIQ_THRESHOLD = toWei(1.05);   // hard-liquidation health-factor threshold
  const SAFE_LTV_BUFFER_BPS = 0;       // existing tests run with 0 buffer; mock LTV is set to 100%
                                       //   in beforeEach so the LTV check is a no-op. The two new
                                       //   LTV tests below use a tighter buffer + mock to exercise
                                       //   the dynamic-from-Aave path.

  // Solver buys aggressively: max collateral, lowest possible sqrt price (MIN_SQRT_RATIO + 1)
  const MIN_SQRT = 4295128739n;
  const MAX_SQRT = 1461446703485210103287273052203988822378723970342n;

  const RAY = 10n ** 27n;

  beforeEach(async function () {
    [, user1, user2, solver] = await ethers.getSigners();

    const MockERC20Factory = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
    collateral = (await MockERC20Factory.deploy("Collateral", "COL", 18)) as unknown as MockERC20;
    debt = (await MockERC20Factory.deploy("Debt", "DEBT", 18)) as unknown as MockERC20;

    const MockOracleFactory = await ethers.getContractFactory("MockOracle");
    oracle = (await MockOracleFactory.deploy()) as unknown as MockOracle;

    const MockAavePoolFactory = await ethers.getContractFactory("MockAavePool");
    aave = (await MockAavePoolFactory.deploy()) as unknown as MockAavePool;
    // Pre-fund Aave with extra collateral for testing (covers losses from fills)
    await collateral.mint(await aave.getAddress(), toWei(100));
    // Set collateral LTV cap to 100% — combined with SAFE_LTV_BUFFER_BPS=0 the LTV check is a no-op.
    //   The two LTV-specific tests below override this with realistic values.
    await aave.setLtv(await collateral.getAddress(), 10000);

    const SoftbandsPoolFactory = await ethers.getContractFactory("SoftbandsPool");
    pool = (await SoftbandsPoolFactory.deploy(
      await collateral.getAddress(),
      await debt.getAddress(),
      TICK_SPACING,
      await oracle.getAddress(),
      await aave.getAddress(),
      GAP_THRESHOLD,
      CONVEXITY_K,
      DISCOUNT_MAX,
      LIQ_THRESHOLD,
      SAFE_LTV_BUFFER_BPS
    )) as unknown as SoftbandsPool;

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

  async function openPos(
    user: HardhatEthersSigner,
    L: bigint,
    targetPool: SoftbandsPool = pool
  ): Promise<{ tokenId: bigint; tickLower: number; tickUpper: number }> {
    const slot = await targetPool.slot0();
    const currentTick = Number(slot.tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const tx = await targetPool.connect(user).openPosition(tickLower, tickUpper, L);
    const receipt = await tx.wait();
    if (!receipt) throw new Error("no receipt");
    const event = receipt.logs.find(
      (l): l is typeof l & { fragment: { name: string }; args: { tokenId: bigint } } =>
        "fragment" in l && (l as { fragment?: { name: string } }).fragment?.name === "PositionOpened"
    );
    if (!event) throw new Error("PositionOpened event not found");
    return { tokenId: event.args.tokenId, tickLower, tickUpper };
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
    const { tokenId, tickLower, tickUpper } = await openPos(user1, L);
    const colBefore = await collateral.balanceOf(user1.address);

    // Drop → fill down
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    expect(await pool.getPositionLoss(tokenId)).to.be.gt(0);

    // Recover → fillUp. Verify solver pays collateral and receives debt.
    // Cursor traverses full position [tickLower, tickUpper] back upward.
    //   debtOut  = L * (√P_high - √P_low)             (V3 amount1)
    //   colIn    = debtOut * debtPrice/colPrice * fillFactor   (Option 1 oracle pricing)
    //   At oracle 2000, gap=5% → discount caps at discountMax (5%) → fillFactor = 0.95
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const expectedDebtReceived = BigInt(Math.round(Number(L) * (sqrtHigh - sqrtLow)));
    const expectedColPaid = BigInt(Math.round(Number(expectedDebtReceived) * 0.95 / 2000));

    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    const solverColBefore = await collateral.balanceOf(solver.address);
    const solverDebtBefore = await debt.balanceOf(solver.address);
    await pool.connect(solver).fillUp(toWei(100), MAX_SQRT - 1n, { gasLimit: 30_000_000 });
    const solverColPaid = solverColBefore - (await collateral.balanceOf(solver.address));
    const solverDebtReceived = (await debt.balanceOf(solver.address)) - solverDebtBefore;

    // 0.5% tolerance — JS Math.sqrt precision in (sqrtHigh - sqrtLow)
    expect(solverDebtReceived).to.be.closeTo(expectedDebtReceived, expectedDebtReceived / 200n);
    expect(solverColPaid).to.be.closeTo(expectedColPaid, expectedColPaid / 200n);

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

  it("dust position close after Aave index advance does not revert (rayMul match)", async function () {
    // Regression: with the old mulDiv(nominal, currentIdx, openIdx) math, the pool's withdraw
    // amount was 1 raw higher than Aave's scaled-balance allowed, causing
    // NotEnoughAvailableUserBalance on dust. Now we store scaledX = rayDiv(amount, idx) at open
    // and use rayMul(scaled, currentIdx) at close — bit-exact Aave math.
    const L = 10n ** 6n; // very small position
    const { tokenId } = await openPos(user1, L);

    // Bump both Aave indices by an odd factor so rayDiv/rayMul rounding can show up.
    await aave.setIndex(await debt.getAddress(),       true,  RAY + 12345n);
    await aave.setIndex(await collateral.getAddress(), false, RAY + 67890n);

    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000));
    await expect(pool.connect(user1).closePosition(tokenId)).to.not.be.reverted;
  });

  it("Loss matches predicted formula when discount is capped at discountMax", async function () {
    const L = toWei(1);
    const { tokenId, tickLower, tickUpper } = await openPos(user1, L);

    // Drop collateral price 5% → gap ≈ 0.05 → discount caps at discountMax (5%)
    const oraclePrice = 1900;
    await oracle.setPrice(await collateral.getAddress(), toWei(oraclePrice));

    // Per spec section 6.1: P_fill = P_hyp * (1 - discount(g))
    //   stepActualIn = stepIdealIn * fillFactor       (in debt units)
    //   loss          = stepIdealIn - stepActualIn = stepIdealIn * discount
    // For full traversal of one tick:
    //   idealDebt  = L * (√P_high - √P_low)            (V3 amount1)
    //   loss       = idealDebt * discountMax           (since discount is capped here)
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const Lf = Number(L);
    const idealDebtF = Lf * (sqrtHigh - sqrtLow);
    const discountMaxF = 0.05;
    const expectedLoss = BigInt(Math.round(idealDebtF * discountMaxF));

    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const actualLoss = await pool.getPositionLoss(tokenId);

    // 0.5% tolerance — only error source is JS Math.sqrt precision
    const tolerance = expectedLoss / 200n;
    expect(actualLoss).to.be.closeTo(expectedLoss, tolerance);
  });

  it("discount(g) — uncapped convex: small gap of 1% gives ~1.025%, NOT capped at discountMax (regression)", async function () {
    // Bug we're guarding against: `_computeDiscount` previously did
    //   d += FullMath.mulDiv(convexityK, excess * excess, 1e18)
    // which left the convex term in 1e36 scale → overflow → discount instantly caps at discountMax
    // for ANY gap > threshold. With the fix (excess² brought back to 1e18 first), small gaps yield
    // small discounts, exactly as the spec §6.1 says: discount(g) = g + k·max(0, g-threshold)².
    //
    // Setup: default pool (lockedLtv = 100%), boundary position. Drop oracle 1% so gap ≈ 1%
    // and predicted discount = 0.01 + 10 × (0.01 − 0.005)² = 0.01025 (= 1.025%, far below cap).
    const L = toWei(1);
    const { tokenId, tickLower, tickUpper } = await openPos(user1, L);

    await oracle.setPrice(await collateral.getAddress(), toWei(1980)); // 1% drop

    // Predicted: discount = gap + k·(gap-threshold)²
    const gap = 0.01;
    const threshold = 0.005;
    const k = 10;
    const expectedDiscount = gap + k * Math.max(0, gap - threshold) ** 2; // 0.01025

    // V3-natural debt for the boundary tick (full sweep — fill drains the 50-tick position).
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const Lf = Number(L);
    const idealDebtF = Lf * (sqrtHigh - sqrtLow);
    const expectedLoss = BigInt(Math.round(idealDebtF * expectedDiscount));

    await pool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const actualLoss = await pool.getPositionLoss(tokenId);

    // 0.5% tolerance for JS sqrt precision.
    const tolerance = expectedLoss / 200n;
    expect(actualLoss).to.be.closeTo(expectedLoss, tolerance);

    // Sanity guard: with the old bug, loss would have been ≈ stepIdealIn × 0.05 (= ~5×).
    // Make sure we're nowhere near that.
    const cappedLoss = BigInt(Math.round(idealDebtF * 0.05));
    expect(actualLoss).to.be.lt(cappedLoss / 2n);
  });

  it("Decimal-aware: 18-dec collateral / 6-dec debt produces correct cursor and accrues loss", async function () {
    // Fresh deployment with mixed decimals (ETH-like 18 / USDC-like 6)
    const MockERC20Factory = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
    const eth = (await MockERC20Factory.deploy("ETH", "ETH", 18)) as unknown as MockERC20;
    const usdc = (await MockERC20Factory.deploy("USDC", "USDC", 6)) as unknown as MockERC20;

    const MockOracleFactory = await ethers.getContractFactory("MockOracle");
    const oracle2 = (await MockOracleFactory.deploy()) as unknown as MockOracle;

    const MockAavePoolFactory = await ethers.getContractFactory("MockAavePool");
    const aave2 = (await MockAavePoolFactory.deploy()) as unknown as MockAavePool;
    // pre-fund Aave with both tokens so it can supply borrows / withdraws
    await eth.mint(await aave2.getAddress(), ethers.parseUnits("100", 18));
    await usdc.mint(await aave2.getAddress(), ethers.parseUnits("1000000", 6));
    // LTV check no-op: cap at 100% combined with buffer=0 lets V3-boundary positions through.
    await aave2.setLtv(await eth.getAddress(), 10000);

    const SoftbandsPoolFactory = await ethers.getContractFactory("SoftbandsPool");
    const pool2 = (await SoftbandsPoolFactory.deploy(
      await eth.getAddress(),
      await usdc.getAddress(),
      TICK_SPACING,
      await oracle2.getAddress(),
      await aave2.getAddress(),
      GAP_THRESHOLD,
      CONVEXITY_K,
      DISCOUNT_MAX,
      LIQ_THRESHOLD,
      SAFE_LTV_BUFFER_BPS
    )) as unknown as SoftbandsPool;

    // Oracle prices in 1e18 scale (decimal-agnostic)
    await oracle2.setPrice(await eth.getAddress(), toWei(2000));
    await oracle2.setPrice(await usdc.getAddress(), toWei(1));

    // Raw-units ratio = (colPrice * 10^debtDec) / (debtPrice * 10^colDec)
    //                 = (2000e18 * 1e6) / (1e18 * 1e18) = 2e-9
    // sqrtPriceX96 ≈ √(2e-9) · 2^96
    const ratio = (2000 * 1e6) / 1e18; // 2e-9
    const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(ratio) * 2 ** 96));
    await pool2.initialize(sqrtPriceX96);

    // Predicted tick: log(2e-9)/log(1.0001) ≈ -200312
    const expectedTick = Math.floor(Math.log(ratio) / Math.log(1.0001));
    const slot = await pool2.slot0();
    const actualTick = Number(slot.tick);
    expect(actualTick).to.be.closeTo(expectedTick, 5);

    // User funds + opens position
    await eth.mint(user1.address, ethers.parseUnits("10", 18));
    await eth.connect(user1).approve(await pool2.getAddress(), ethers.parseUnits("10", 18));

    const slot2 = await pool2.slot0();
    const currentTick = Number(slot2.tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const L = 10n ** 15n; // smaller L because raw amounts are skewed by decimals

    const userUsdcBefore = await usdc.balanceOf(user1.address);
    const tx = await pool2.connect(user1).openPosition(tickLower, tickUpper, L);
    const receipt = await tx.wait();
    if (!receipt) throw new Error("no receipt");
    const event = receipt.logs.find(
      (l): l is typeof l & { fragment: { name: string }; args: { tokenId: bigint } } =>
        "fragment" in l && (l as { fragment?: { name: string } }).fragment?.name === "PositionOpened"
    );
    if (!event) throw new Error("PositionOpened event not found");
    const tokenId = event.args.tokenId;
    const userUsdcAfter = await usdc.balanceOf(user1.address);
    expect(userUsdcAfter - userUsdcBefore).to.be.gt(0); // user received borrowed USDC

    expect(await pool2.getPositionLoss(tokenId)).to.equal(0);

    // Drop ETH price 5%, solver fills
    await oracle2.setPrice(await eth.getAddress(), toWei(1900));

    await usdc.mint(solver.address, ethers.parseUnits("1000000", 6));
    await usdc.connect(solver).approve(await pool2.getAddress(), ethers.parseUnits("1000000", 6));

    const solverUsdcBefore = await usdc.balanceOf(solver.address);
    const solverEthBefore = await eth.balanceOf(solver.address);
    // budget is in raw collateral (ETH, 18 dec) — large enough to consume full position
    await pool2.connect(solver).fill(ethers.parseUnits("1", 18), MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const solverUsdcPaid = solverUsdcBefore - (await usdc.balanceOf(solver.address));
    const solverEthReceived = (await eth.balanceOf(solver.address)) - solverEthBefore;

    expect(solverUsdcPaid).to.be.gt(0);
    expect(solverEthReceived).to.be.gt(0);
    expect(await pool2.getPositionLoss(tokenId)).to.be.gt(0);
  });

  it("Borrow interest: user repays more than borrowed when borrow index grows", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // No fill, no interest yet → debt = nominal, debtInterest = 0
    const stOpen = await pool.getPositionState(tokenId);
    expect(stOpen.debt).to.be.gt(0);
    expect(stOpen.debtInterest).to.equal(0);

    // Advance variableBorrowIndex by 5%
    await aave.setIndex(await debt.getAddress(), true, (RAY * 105n) / 100n);

    // State now reports debtInterest = 5% of nominal debt
    const stAccrued = await pool.getPositionState(tokenId);
    expect(stAccrued.debt).to.equal(stOpen.debt); // principal unchanged (no fill)
    const expectedInterest = stAccrued.debt / 20n; // 5%
    expect(stAccrued.debtInterest).to.be.closeTo(expectedInterest, expectedInterest / 100n);

    // Close: user pays principal + interest = exactly what state predicted
    await debt.mint(user1.address, toWei(1000));
    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000000));
    const userDebtBefore = await debt.balanceOf(user1.address);
    await pool.connect(user1).closePosition(tokenId);
    const debtPaid = userDebtBefore - (await debt.balanceOf(user1.address));

    expect(debtPaid).to.equal(stAccrued.debt + stAccrued.debtInterest);
  });

  it("Supply interest: user receives more collateral when liquidity index grows", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    const stOpen = await pool.getPositionState(tokenId);
    expect(stOpen.collateral).to.be.gt(0);
    expect(stOpen.collateralInterest).to.equal(0);
    expect(stOpen.accumulatedLoss).to.equal(0);

    // Advance liquidityIndex by 3%
    await aave.setIndex(await collateral.getAddress(), false, (RAY * 103n) / 100n);

    const stAccrued = await pool.getPositionState(tokenId);
    expect(stAccrued.collateral).to.equal(stOpen.collateral); // no fill, principal unchanged
    const expectedInterest = (stAccrued.collateral * 3n) / 100n;
    expect(stAccrued.collateralInterest).to.be.closeTo(expectedInterest, expectedInterest / 100n);

    // Close: user gets principal + interest (no loss)
    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000000));
    const colBefore = await collateral.balanceOf(user1.address);
    await pool.connect(user1).closePosition(tokenId);
    const colReceived = (await collateral.balanceOf(user1.address)) - colBefore;

    expect(colReceived).to.equal(stAccrued.collateral + stAccrued.collateralInterest);
  });

  it("getPositionState: itemized breakdown reflects principal, interest, and loss", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // Right after open: principal > 0, no interest, no loss
    let st = await pool.getPositionState(tokenId);
    expect(st.collateral).to.be.gt(0);
    expect(st.debt).to.be.gt(0);
    expect(st.accumulatedLoss).to.equal(0);
    expect(st.collateralInterest).to.equal(0);
    expect(st.debtInterest).to.equal(0);

    const debtAtOpen = st.debt;
    const colAtOpen = st.collateral;

    // Trigger a partial fill so loss accumulates and cursor moves into the position
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(25000000000000n, MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    st = await pool.getPositionState(tokenId);
    expect(st.accumulatedLoss).to.be.gt(0); // loss recorded by auction
    expect(st.collateral).to.be.lt(colAtOpen); // some collateral was sold
    expect(st.debt).to.be.lte(debtAtOpen); // some debt was repaid by auction (cursor inside)

    // Advance both indices
    await aave.setIndex(await debt.getAddress(), true, (RAY * 110n) / 100n);    // 10% borrow
    await aave.setIndex(await collateral.getAddress(), false, (RAY * 104n) / 100n); // 4% supply

    const stAfter = await pool.getPositionState(tokenId);
    // 10% growth on remaining nominal debt
    const expectedDebtInterest = stAfter.debt / 10n;
    expect(stAfter.debtInterest).to.be.closeTo(expectedDebtInterest, expectedDebtInterest / 100n);
    // 4% growth on remaining nominal collateral
    const expectedColInterest = (stAfter.collateral * 4n) / 100n;
    expect(stAfter.collateralInterest).to.be.closeTo(expectedColInterest, expectedColInterest / 100n);
    // Loss is unchanged by index growth
    expect(stAfter.accumulatedLoss).to.equal(st.accumulatedLoss);
  });

  it("Interest + fill: borrow growth applies to remaining principal after fill", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);
    const stOpen = await pool.getPositionState(tokenId);

    // Partial fill — cursor stops inside the position, leaving nominal debt > 0
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await pool.connect(solver).fill(25000000000000n, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));

    const stAfterFill = await pool.getPositionState(tokenId);
    expect(stAfterFill.debt).to.be.lt(stOpen.debt); // some debt was repaid by auction
    expect(stAfterFill.debt).to.be.gt(0); // partial — not fully consumed
    expect(stAfterFill.accumulatedLoss).to.be.gt(0);

    // Advance borrow index by 10%
    await aave.setIndex(await debt.getAddress(), true, (RAY * 110n) / 100n);

    const stAccrued = await pool.getPositionState(tokenId);
    // Principal at cursor unchanged by index growth
    expect(stAccrued.debt).to.equal(stAfterFill.debt);
    // Interest = 10% of remaining nominal debt
    const expectedInterest = stAccrued.debt / 10n;
    expect(stAccrued.debtInterest).to.be.closeTo(expectedInterest, expectedInterest / 100n);

    // Close pays exactly debt + debtInterest
    await debt.mint(user1.address, toWei(1000));
    await debt.connect(user1).approve(await pool.getAddress(), toWei(1000000));
    const userDebtBefore = await debt.balanceOf(user1.address);
    await pool.connect(user1).closePosition(tokenId);
    const debtPaid = userDebtBefore - (await debt.balanceOf(user1.address));

    expect(debtPaid).to.equal(stAccrued.debt + stAccrued.debtInterest);
  });

  it("liquidate reverts when position is healthy", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // Push oracle UP — collateral gets more valuable in debt terms.
    // At $2200, HF ≈ 1.10 > 1.05 threshold ⇒ healthy.
    await oracle.setPrice(await collateral.getAddress(), toWei(2200));

    expect(await pool.getHealthFactor(tokenId)).to.be.gt(toWei(1.05));
    await expect(pool.connect(solver).liquidate(tokenId)).to.be.revertedWith("Healthy");
  });

  it("Unhealthy position liquidates and liquidator profits", async function () {
    const L = 1000000000000000000n;
    const { tokenId } = await openPos(user1, L);

    // Drop oracle slightly — HF falls below 1.05 but stays above 1.0 (profit zone).
    // At $2050: HF ≈ 1.025.
    await oracle.setPrice(await collateral.getAddress(), toWei(2050));

    const hf = await pool.getHealthFactor(tokenId);
    expect(hf).to.be.gt(toWei(1.0));   // liquidator can profit
    expect(hf).to.be.lt(toWei(1.05));  // below threshold, liquidatable

    // Solver acts as liquidator (already pre-funded with debt+collateral in beforeEach)
    const liqDebtBefore = await debt.balanceOf(solver.address);
    const liqColBefore = await collateral.balanceOf(solver.address);

    const tx = await pool.connect(solver).liquidate(tokenId);
    const receipt = await tx.wait();
    if (!receipt) throw new Error("no receipt");
    const ev = receipt.logs.find(
      (l): l is typeof l & {
        fragment: { name: string };
        args: { debtPaid: bigint; collateralSeized: bigint; healthFactorX18: bigint };
      } =>
        "fragment" in l &&
        (l as { fragment?: { name: string } }).fragment?.name === "PositionLiquidated"
    );
    if (!ev) throw new Error("PositionLiquidated event not found");

    const debtPaid = liqDebtBefore - (await debt.balanceOf(solver.address));
    const colReceived = (await collateral.balanceOf(solver.address)) - liqColBefore;

    expect(debtPaid).to.equal(ev.args.debtPaid);
    expect(colReceived).to.equal(ev.args.collateralSeized);
    expect(ev.args.healthFactorX18).to.equal(hf);

    // Liquidator profit (USD): col × $2050 > debt × $1
    const colUsd = (colReceived * 2050n);
    const debtUsd = (debtPaid * 1n);
    expect(colUsd).to.be.gt(debtUsd);

    // Position is gone (HF on a wiped position returns max-uint)
    expect(await pool.getHealthFactor(tokenId)).to.equal(2n ** 256n - 1n);
  });

  it("Configurable threshold: position healthy at 1.05 but liquidatable at 1.10", async function () {
    const L = 1000000000000000000n;

    // Deploy a second pool with threshold 1.10 (reuses same tokens/oracle/aave)
    const SoftbandsPoolFactory = await ethers.getContractFactory("SoftbandsPool");
    const pool2 = (await SoftbandsPoolFactory.deploy(
      await collateral.getAddress(),
      await debt.getAddress(),
      TICK_SPACING,
      await oracle.getAddress(),
      await aave.getAddress(),
      GAP_THRESHOLD,
      CONVEXITY_K,
      DISCOUNT_MAX,
      toWei(1.10),
      SAFE_LTV_BUFFER_BPS
    )) as unknown as SoftbandsPool;

    // Initialize and approve for the new pool
    const sqrtPriceX96 = 3543191142285914205922034323968n;
    await pool2.initialize(sqrtPriceX96);
    await collateral.connect(user1).approve(await pool2.getAddress(), toWei(1000));
    await debt.connect(solver).approve(await pool2.getAddress(), toWei(1000000));

    // Open identical position in both pools
    const { tokenId: id1 } = await openPos(user1, L);
    const { tokenId: id2 } = await openPos(user1, L, pool2);

    // Push oracle to $2150 → HF ≈ 1.075. Between the two thresholds.
    await oracle.setPrice(await collateral.getAddress(), toWei(2150));

    expect(await pool.getHealthFactor(id1)).to.be.gt(toWei(1.05));   // pool1: healthy
    expect(await pool2.getHealthFactor(id2)).to.be.lt(toWei(1.10));  // pool2: liquidatable

    await expect(pool.connect(solver).liquidate(id1)).to.be.revertedWith("Healthy");
    await pool2.connect(solver).liquidate(id2); // succeeds
  });

  // Helper: deploy a fresh mock + pool with a configurable Aave LTV and pool buffer.
  //   Mirrors the WETH-on-Aave config (80%) with a tiny 0.1% buffer → effective cap = 79.9%.
  async function deployLtvPool(mockLtvBps: number, bufferBps: number) {
    const MockAavePoolFactory = await ethers.getContractFactory("MockAavePool");
    const mockAave = (await MockAavePoolFactory.deploy()) as unknown as MockAavePool;
    await collateral.mint(await mockAave.getAddress(), toWei(100));
    await mockAave.setLtv(await collateral.getAddress(), mockLtvBps);

    const SoftbandsPoolFactory = await ethers.getContractFactory("SoftbandsPool");
    const ltvPool = (await SoftbandsPoolFactory.deploy(
      await collateral.getAddress(),
      await debt.getAddress(),
      TICK_SPACING,
      await oracle.getAddress(),
      await mockAave.getAddress(),
      GAP_THRESHOLD,
      CONVEXITY_K,
      DISCOUNT_MAX,
      LIQ_THRESHOLD,
      bufferBps
    )) as unknown as SoftbandsPool;

    const sqrtPriceX96 = 3543191142285914205922034323968n;
    await ltvPool.initialize(sqrtPriceX96);
    await collateral.connect(user1).approve(await ltvPool.getAddress(), toWei(1000));
    return ltvPool;
  }

  // ──────────────────────────────────────────
  // LTV cap is enforced at open only; auction is LTV-agnostic.
  // ──────────────────────────────────────────

  it("LTV scaling at open: boundary position opens at exactly lockedLtv USD-LTV", async function () {
    // lockedLtv = 70%. Boundary V3 col → debt USD ratio is ≈ 100%. Borrower's deposit is inflated by
    // 1/lockedLtv so the position lands at lockedLtv on Aave's books.
    const ltvPool = await deployLtvPool(7000, 0);
    const requestedL = 1000000000000000000n;
    const currentTick = Number((await ltvPool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;

    const tx = await ltvPool.connect(user1).openPosition(tickLower, tickUpper, requestedL);
    const receipt = await tx.wait();
    const ev = receipt!.logs.find((l: any) => l.fragment?.name === "PositionOpened") as any;
    const tokenId = ev.args.tokenId;

    const state = await ltvPool.getPositionState(tokenId);
    const colPrice = await oracle.getPrice(await collateral.getAddress());
    const debtPrice = await oracle.getPrice(await debt.getAddress());
    const debtUsd = (state.debt * debtPrice) / 10n ** 18n;
    const colUsd = (state.collateral * colPrice) / 10n ** 18n;
    const ltvBps = (debtUsd * 10000n) / colUsd;
    // Expect ≈ lockedLtv with ±1% tolerance.
    expect(ltvBps).to.be.gte(6900n);
    expect(ltvBps).to.be.lte(7100n);
  });

  it("LTV cap: deep-below-cursor range satisfies the cap and opens", async function () {
    // lockedLtv = 70%. Tick range deep enough below cursor that V3-natural col USD ≥ 1.43× debt USD.
    const ltvPool = await deployLtvPool(7000, 0);
    const requestedL = 1000000000000000000n;
    const currentTick = Number((await ltvPool.slot0()).tick);
    // ~3500 ticks below cursor → geom_mean price ≈ 0.7× oracle → USD-LTV ≈ 70%.
    const tickUpper = Math.floor((currentTick - 4000) / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;

    const tx = await ltvPool.connect(user1).openPosition(tickLower, tickUpper, requestedL);
    const receipt = await tx.wait();
    const ev = receipt!.logs.find((l: any) => l.fragment?.name === "PositionOpened") as any;
    const tokenId = ev.args.tokenId;

    const state = await ltvPool.getPositionState(tokenId);
    const colPrice = await oracle.getPrice(await collateral.getAddress());
    const debtPrice = await oracle.getPrice(await debt.getAddress());
    const debtUsd = (state.debt * debtPrice) / 10n ** 18n;
    const colUsd = (state.collateral * colPrice) / 10n ** 18n;
    const ltvBps = (debtUsd * 10000n) / colUsd;
    expect(ltvBps).to.be.lte(7000n);
  });

  // The user's worked example, transcribed:
  //
  //   LTV = 70%, col=1, debt=0.7. Oracle drops 5% → col_USD=0.95, debt=0.7, LTV=73.7%.
  //   To restore LTV=70% retire 0.035 of debt at oracle × 0.95.
  //   No 1/lockedLtv multiplier in the fill function.
  //
  // We can't reproduce the exact 0.035-debt slice on-chain (the V3 cursor moves continuously through
  // ticks, not in arbitrary debt amounts), but we can verify the *invariant* the user is asserting:
  // the auction code path doesn't reference `lockedLtvBps` at all. We do that by comparing two pools
  // with different lockedLtvBps values, opening the SAME tick range and same L on each, and checking
  // that the solver receives identical col and pays identical debt on both pools for the same fill.
  it("LTV-agnostic fill: pools with lockedLtv=100% and lockedLtv=70% give identical fill outcomes for the same V3 position", async function () {
    const lowLtvPool = await deployLtvPool(7000, 0);
    await debt.connect(solver).approve(await lowLtvPool.getAddress(), toWei(1000000));

    // Pick a deep-below-cursor range that satisfies BOTH the 70% cap on lowLtvPool AND opens fine on the 100%-cap default pool.
    const requestedL = 1000000000000000000n;
    const currentTick = Number((await pool.slot0()).tick);
    const tickUpper = Math.floor((currentTick - 4000) / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;

    await pool.connect(user1).openPosition(tickLower, tickUpper, requestedL);
    await lowLtvPool.connect(user1).openPosition(tickLower, tickUpper, requestedL);

    // Drop oracle on both (shared MockOracle) by 5% from the geom_mean of this deep range,
    // putting cursor → tickLower-equivalent territory so the position becomes fillable.
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const geomMean = sqrtLow * sqrtHigh;            // raw price ratio (debt_raw / col_raw)
    const oraclePrice = geomMean / 1.10;            // 10% below geom_mean → gap > threshold
    await oracle.setPrice(await collateral.getAddress(), BigInt(Math.round(oraclePrice * 1e18)));

    const colCap = toWei(0.001);

    // Fill on default (100% cap) pool
    const c100Before = await collateral.balanceOf(solver.address);
    const d100Before = await debt.balanceOf(solver.address);
    await pool.connect(solver).fill(colCap, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const c100Got = (await collateral.balanceOf(solver.address)) - c100Before;
    const d100Paid = d100Before - (await debt.balanceOf(solver.address));

    // Fill on 70% cap pool, same parameters
    const c70Before = await collateral.balanceOf(solver.address);
    const d70Before = await debt.balanceOf(solver.address);
    await lowLtvPool.connect(solver).fill(colCap, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const c70Got = (await collateral.balanceOf(solver.address)) - c70Before;
    const d70Paid = d70Before - (await debt.balanceOf(solver.address));

    // The auction is LTV-agnostic: same V3 position + same fill ⇒ same col out and same debt in.
    // (Tiny tolerance for any storage-touching gas drift; the on-chain amounts must match exactly.)
    expect(c70Got).to.equal(c100Got);
    expect(d70Paid).to.equal(d100Paid);
    // Sanity: the fill actually moved meaningful amounts.
    expect(c70Got).to.be.gt(0n);
    expect(d70Paid).to.be.gt(0n);
  });
});
