const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

const MIN_SQRT = 4295128739n;

async function main() {
  const addrs = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json")
  ));
  const pool = await ethers.getContractAt("SoftbandsPool", addrs.pool);
  const oracle = await ethers.getContractAt("MockOracle", addrs.oracle);
  const ERC20_ABI = ["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"];
  const debt = new ethers.Contract(addrs.debt, ERC20_ABI, ethers.provider);

  const slot0 = await pool.slot0();
  const liq = await pool.liquidity();
  const lockedLtv = await pool.getEffectiveLtvCapBps();
  const colP = await oracle.getPrice(addrs.collateral);
  const debtP = await oracle.getPrice(addrs.debt);
  const ts = Number(await pool.tickSpacing());

  console.log("tick:", Number(slot0.tick), "sqrt:", slot0.sqrtPriceX96.toString());
  console.log("liq:", liq.toString(), "lockedLtvBps:", Number(lockedLtv));
  console.log("oracle col $:", (Number(colP)/1e18).toFixed(2), "debt $:", (Number(debtP)/1e18).toFixed(4));
  console.log("tickSpacing:", ts);

  const SOLVER_KEY = "0x0dc39e06552adf08b57166edede0a390ed7640c7095280dd9329135f074fafea";
  const BORROWER_KEY = "0x6b8709c1c2ce3ed727ced0994eabc21accefe8ef3b53556d0c0adc18c02c259b";
  const solver = new ethers.Wallet(SOLVER_KEY, ethers.provider);
  const borrower = new ethers.Wallet(BORROWER_KEY, ethers.provider);

  const collateral = new ethers.Contract(addrs.collateral, ERC20_ABI, ethers.provider);

  // Open a position from borrower so liquidity > 0
  console.log("\n— Opening boundary position from borrower —");
  const apCol = await collateral.connect(borrower).approve(addrs.pool, ethers.MaxUint256);
  await apCol.wait();

  const tu = Math.floor(Number(slot0.tick) / ts) * ts;
  const tl = tu - ts;
  // Pick L so that V3-natural debt ≈ 1000 USDT (= 1e9 raw, debt is 6 dec).
  //   debt_v3 = L * (sqrt(1.0001^tu) - sqrt(1.0001^tl))   (in raw units)
  //   With tu - tl = 50 ticks and price scale ~28.3, sqrtDelta ≈ 28.3 * 0.0025 = 0.07.
  //   So L ≈ 1e9 / 0.07 ≈ 1.4e10. Use 1.4e10 as a safe starting point.
  const L = 14000000000n;
  console.log("range:", tl, tu, "L:", L.toString());
  try {
    // Static call first to extract revert reason
    await pool.connect(borrower).openPosition.staticCall(tl, tu, L);
    const opTx = await pool.connect(borrower).openPosition(tl, tu, L, { gasLimit: 30_000_000 });
    const opR = await opTx.wait();
    console.log("✓ opened, gas:", opR.gasUsed.toString());
  } catch (e) {
    console.log("✗ open revert:", e.shortMessage || e.message);
    if (e.data) console.log("  data:", e.data);
    if (e.info?.error?.data) console.log("  info.error.data:", e.info.error.data);
    if (e.reason) console.log("  reason:", e.reason);
    return;
  }

  // Drop oracle 5% to create gap
  await (await oracle.setPrice(addrs.collateral, ethers.parseEther("76000"))).wait();
  console.log("oracle col now $76000");

  // Solver approves debt and fills
  await (await debt.connect(solver).approve(addrs.pool, ethers.MaxUint256)).wait();
  console.log("solver approved");

  const maxCol = 100n;
  console.log("\nfill(100 raw col, MIN_SQRT+1)…");
  try {
    await pool.connect(solver).fill.staticCall(maxCol, MIN_SQRT + 1n);
    const tx = await pool.connect(solver).fill(maxCol, MIN_SQRT + 1n, { gasLimit: 30_000_000 });
    const r = await tx.wait();
    console.log("✓ mined, gas:", r.gasUsed.toString());
  } catch (e) {
    console.log("✗ revert:", e.shortMessage || e.message);
    if (e.data) console.log("  data:", e.data);
    if (e.info?.error?.data) console.log("  info.error.data:", e.info.error.data);
    if (e.reason) console.log("  reason:", e.reason);
  }
}
main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
