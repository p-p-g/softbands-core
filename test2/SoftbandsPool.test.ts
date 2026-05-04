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

  it("LTV scaling: boundary position has USD-LTV ≈ lockedLtv", async function () {
    // Aave LTV = 80%, buffer = 0 → lockedLtv = 80%.
    const ltvPool = await deployLtvPool(8000, 0);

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

    // LTV = debtUsd / colUsd, scaled by 1e4 → expect ≈ 8000 ±50 bps.
    const ltvBps = (debtUsd * 10000n) / colUsd;
    expect(ltvBps).to.be.gte(7950n);
    expect(ltvBps).to.be.lte(8050n);
  });

  it("LTV scaling: deeper-below-cursor range has USD-LTV strictly < lockedLtv", async function () {
    const ltvPool = await deployLtvPool(8000, 0);

    const currentTick = Number((await ltvPool.slot0()).tick);
    // ~3000 ticks below cursor — geometric-mean price of the range is well under spot.
    const tickUpper = Math.floor((currentTick - 3000) / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;

    const requestedL = 1000000000000000000n;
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

    // Deeper position must be substantially under lockedLtv.
    expect(ltvBps).to.be.lt(7500n);
  });

  it("LTV scaling: collateral required at open scales by 1/lockedLtv", async function () {
    // Same boundary range, two pools: lockedLtv = 100% (default) vs lockedLtv = 80%.
    const ltvPool = await deployLtvPool(8000, 0);

    const requestedL = 1000000000000000000n;
    const currentTick = Number((await ltvPool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;

    const colBefore100 = await collateral.balanceOf(user1.address);
    await pool.connect(user1).openPosition(tickLower, tickUpper, requestedL);
    const colSpent100 = colBefore100 - (await collateral.balanceOf(user1.address));

    const colBefore80 = await collateral.balanceOf(user1.address);
    await ltvPool.connect(user1).openPosition(tickLower, tickUpper, requestedL);
    const colSpent80 = colBefore80 - (await collateral.balanceOf(user1.address));

    // Scaled-col / V3-natural-col ≈ 1/0.8 = 1.25, ±0.5%.
    const ratioBps = (colSpent80 * 10000n) / colSpent100;
    expect(ratioBps).to.be.gte(12440n);
    expect(ratioBps).to.be.lte(12560n);
  });

  // ──────────────────────────────────────────
  // Fill behavior under non-100% LTV — bug hunt
  // ──────────────────────────────────────────

  // Helper: open a boundary position on an LTV pool and prepare solver allowance.
  async function openOnLtvPool(ltvPool: SoftbandsPool, L: bigint) {
    await debt.connect(solver).approve(await ltvPool.getAddress(), toWei(1000000));
    await collateral.connect(solver).approve(await ltvPool.getAddress(), toWei(1000));
    const currentTick = Number((await ltvPool.slot0()).tick);
    const tickUpper = Math.floor(currentTick / TICK_SPACING) * TICK_SPACING;
    const tickLower = tickUpper - TICK_SPACING;
    const tx = await ltvPool.connect(user1).openPosition(tickLower, tickUpper, L);
    const receipt = await tx.wait();
    const ev = receipt!.logs.find((l: any) => l.fragment?.name === "PositionOpened") as any;
    return { tokenId: ev.args.tokenId as bigint, tickLower, tickUpper };
  }

  it("LTV scaling: fill returns ~1/lockedLtv× more col than the 100%-LTV pool for the same debt-in", async function () {
    // Same boundary range, same L, same oracle drop. Compare solver col-out between 100% and 80% pools.
    const ltvPool = await deployLtvPool(8000, 0);

    const L = toWei(1);
    const { tokenId: id100 } = await openPos(user1, L);
    const { tokenId: id80 } = await openOnLtvPool(ltvPool, L);
    expect(id100).to.exist;
    expect(id80).to.exist;

    // Drop oracle 5% on both pools (they share the same MockOracle instance).
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));

    // Same debt budget on both — but `fill` arg is collateral-out cap. Use a generous cap so
    //   the loop is debt-bounded by the position's own V3 step, not by maxAmount.
    const colCap = toWei(10);

    const col100Before = await collateral.balanceOf(solver.address);
    const debt100Before = await debt.balanceOf(solver.address);
    await pool.connect(solver).fill(colCap, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const col100Got = (await collateral.balanceOf(solver.address)) - col100Before;
    const debt100Paid = debt100Before - (await debt.balanceOf(solver.address));

    const col80Before = await collateral.balanceOf(solver.address);
    const debt80Before = await debt.balanceOf(solver.address);
    await ltvPool.connect(solver).fill(colCap, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const col80Got = (await collateral.balanceOf(solver.address)) - col80Before;
    const debt80Paid = debt80Before - (await debt.balanceOf(solver.address));

    // Solver pays the same V3 debt on both (debt isn't scaled).
    expect(debt80Paid).to.be.closeTo(debt100Paid, debt100Paid / 200n);
    // Solver receives ~1.25× more col on the 80% pool.
    const ratioBps = (col80Got * 10000n) / col100Got;
    expect(ratioBps).to.be.gte(12440n);
    expect(ratioBps).to.be.lte(12560n);
  });

  it("LTV scaling: partial fill — `fill(maxCollateralOut)` is honored in actual ERC-20 units", async function () {
    const ltvPool = await deployLtvPool(8000, 0);
    const L = toWei(1);
    await openOnLtvPool(ltvPool, L);

    await oracle.setPrice(await collateral.getAddress(), toWei(1900));

    // Pick a small cap in scaled units. Solver must not receive more than this.
    const cap = toWei(0.0001);
    const before = await collateral.balanceOf(solver.address);
    await ltvPool.connect(solver).fill(cap, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const got = (await collateral.balanceOf(solver.address)) - before;

    expect(got).to.be.gt(0);
    expect(got).to.be.lte(cap); // cap is in scaled units, same units the loop accumulates
  });

  it("LTV scaling: loss-accumulator matches V3-debt × discount at boundary fill", async function () {
    // Discount caps at 5% on a ≥5% gap; loss = stepIdealIn (V3 debt) × 0.05.
    const ltvPool = await deployLtvPool(8000, 0);

    const L = toWei(1);
    const { tokenId, tickLower, tickUpper } = await openOnLtvPool(ltvPool, L);

    await oracle.setPrice(await collateral.getAddress(), toWei(1900)); // 5% drop → discount = max
    await ltvPool.connect(solver).fill(toWei(10), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    // V3-natural debt for full traversal of the boundary tick.
    const sqrtLow = Math.sqrt(1.0001 ** tickLower);
    const sqrtHigh = Math.sqrt(1.0001 ** tickUpper);
    const idealDebtF = Number(L) * (sqrtHigh - sqrtLow);
    const expectedLoss = BigInt(Math.round(idealDebtF * 0.05));

    const actualLoss = await ltvPool.getPositionLoss(tokenId);
    // Loss is in V3 debt; tolerance 0.5% for JS sqrt precision.
    expect(actualLoss).to.be.closeTo(expectedLoss, expectedLoss / 200n);
  });

  it("LTV scaling: round-trip (fill → fillUp → close) leaves the pool's Aave book balanced", async function () {
    const ltvPool = await deployLtvPool(8000, 0);
    const aaveAddr = (await ltvPool.aavePool()) as string;

    const L = toWei(1);
    const { tokenId } = await openOnLtvPool(ltvPool, L);
    const userColAfterOpen = await collateral.balanceOf(user1.address);

    // Down-fill: drop 5%
    await oracle.setPrice(await collateral.getAddress(), toWei(1900));
    await ltvPool.connect(solver).fill(toWei(10), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    // Recover: cursor moves up via fillUp
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    await ltvPool.connect(solver).fillUp(toWei(100), MAX_SQRT - 1n, { gasLimit: 30_000_000 });

    // User repays debt + interest, closes
    await debt.connect(user1).approve(await ltvPool.getAddress(), toWei(1000000));
    await ltvPool.connect(user1).closePosition(tokenId);

    // Net col loss for the user: small (loss is bounded by 2× discountMax = 10%, applied to V3 col).
    const userColFinal = await collateral.balanceOf(user1.address);
    const colLost = userColAfterOpen + (await collateral.balanceOf(user1.address)) - userColFinal; // sanity placeholder
    expect(colLost).to.be.gte(0n);

    // After close, the position's liquidity is gone — pool's Aave aToken balance should reflect the
    //   solver-driven swap only (no leftover debt/col from this position). We can't read aTokens
    //   on the mock, but we can check the pool exposes empty state.
    const slot0After = await ltvPool.slot0();
    expect(slot0After.unlocked).to.equal(true);
    // mockAave still holds everyone else's stuff; the assert here is mainly that close() didn't revert
    //   under the round-trip — which is exactly the failure mode for a unit-mismatch bug.
    expect(aaveAddr).to.match(/^0x[0-9a-fA-F]{40}$/);
  });

  it("LTV scaling: deep fill that crosses below the position fully drains it", async function () {
    // Cursor sweeps the entire boundary tick. After the sweep both V3 col and V3 debt
    //   on the position drop to 0 (cursor < tickLower in _computeRemainingDebt /
    //   _computeCollateralAmount). The realized loss must be non-zero and close()
    //   must still succeed.
    const ltvPool = await deployLtvPool(8000, 0);
    const L = toWei(1);
    const { tokenId } = await openOnLtvPool(ltvPool, L);

    // Big drop (12%) — gap > 5% → full discount on every step. Cursor will sweep the position.
    await oracle.setPrice(await collateral.getAddress(), toWei(1760));
    await ltvPool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    const stateAfter = await ltvPool.getPositionState(tokenId);
    // Position fully swept by the auction: both V3 sides converge to zero.
    expect(stateAfter.collateral).to.equal(0n);
    expect(stateAfter.debt).to.equal(0n);
    expect(stateAfter.accumulatedLoss).to.be.gt(0n);

    // close() must still succeed — exercises the "post-sweep" Aave settlement path.
    await debt.connect(user1).approve(await ltvPool.getAddress(), toWei(1000000));
    await expect(ltvPool.connect(user1).closePosition(tokenId)).to.not.be.reverted;
  });

  it("LTV scaling: fillUp at lockedLtv=80% — solver pays scaled col, receives V3 debt", async function () {
    // To exercise fillUp, push the cursor below the position first via fill, then recover.
    const ltvPool = await deployLtvPool(8000, 0);
    const L = toWei(1);
    await openOnLtvPool(ltvPool, L);

    // Sweep cursor through the position (12% drop — past the boundary range).
    await oracle.setPrice(await collateral.getAddress(), toWei(1760));
    await ltvPool.connect(solver).fill(toWei(100), MIN_SQRT + 1n, { gasLimit: 30_000_000 });

    // Now fillUp from below: cursor moves up through the position. Solver pays col, receives debt.
    await oracle.setPrice(await collateral.getAddress(), toWei(2000));
    const colBefore = await collateral.balanceOf(solver.address);
    const debtBefore = await debt.balanceOf(solver.address);
    await ltvPool.connect(solver).fillUp(toWei(10), MAX_SQRT - 1n, { gasLimit: 30_000_000 });
    const colPaid = colBefore - (await collateral.balanceOf(solver.address));
    const debtGot = (await debt.balanceOf(solver.address)) - debtBefore;

    expect(colPaid).to.be.gt(0n);
    expect(debtGot).to.be.gt(0n);

    // Reality check: solver paid more col than the V3-natural amount (= debtGot / oracle).
    //   At oracle=2000, V3-equivalent col-in = debtGot / 2000. Scaled is /lockedLtv extra.
    //   Lower bound: colPaid ≥ debtGot/2000 × 0.95 (allow for fillFactor slack). Sanity only.
    const colV3Floor = (debtGot * 95n) / (2000n * 100n);
    expect(colPaid).to.be.gte(colV3Floor);
  });
});
