// Inspect a Filled tx on Arbitrum mainnet — read oracle price + pool slot0 at the block,
// then re-derive the gap and discount the contract would have computed.

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

const TX = process.env.TX || process.argv[process.argv.length - 1];

async function main() {
  if (!TX || !TX.startsWith("0x")) throw new Error("pass tx hash via TX=0x… or as last arg");
  const cfg = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "deployedPool-arbitrum.json")
  ));

  const provider = ethers.provider;
  const tx = await provider.getTransaction(TX);
  if (!tx) throw new Error("tx not found");
  const receipt = await provider.getTransactionReceipt(TX);
  console.log("Block:", receipt.blockNumber, "  Pool:", tx.to);
  console.log("Status:", receipt.status === 1 ? "ok" : "REVERT");

  const blockTag = receipt.blockNumber;
  const prevTag = receipt.blockNumber - 1; // state BEFORE the fill

  console.log("Tx index in block:", receipt.index, "(0 = first)");
  console.log("Tx top-level to:", tx.to);
  // Find the contract that emitted Filled — the actual pool, regardless of router.
  const filledTopicHash = ethers.id("Filled(address,int24,int24,uint256,uint256,uint256)");
  const filledLog = receipt.logs.find(l => l.topics[0] === filledTopicHash);
  if (!filledLog) throw new Error("no Filled event in receipt");
  const poolAddr = filledLog.address;
  console.log("Filled-event emitter (pool):", poolAddr);
  if (poolAddr.toLowerCase() !== cfg.pool.toLowerCase()) {
    console.log(`! Pool ${poolAddr} differs from deployedPool-arbitrum.json (${cfg.pool})`);
  }
  const pool = await ethers.getContractAt("SoftbandsPool", poolAddr);
  // Public RPC has trouble with state reads at any blockTag — use the addresses already on disk.
  const oracleAddr = cfg.oracle;
  const collateralAddr = cfg.collateral;
  const debtAddr = cfg.debt;
  const oracle = await ethers.getContractAt("UniswapV3TWAPOracle", oracleAddr);

  // Params are immutable — read at latest. State (slot0, oracle prices) needs the historical block.
  const lockedLtv = await pool.getEffectiveLtvCapBps();
  const gapThreshold = await pool.gapThreshold();
  const convexK = await pool.convexityK();
  const discountMax = await pool.discountMax();

  let slot0Before, slot0After, colPrice, debtPrice, oracleSqrt;
  try {
    slot0Before = await pool.slot0({ blockTag: prevTag });
    slot0After = await pool.slot0({ blockTag: blockTag });
    colPrice = await oracle.getPrice(collateralAddr, { blockTag: blockTag });
    debtPrice = await oracle.getPrice(debtAddr, { blockTag: blockTag });
    oracleSqrt = await oracle.getSqrtPriceX96({ blockTag: blockTag }).catch(() => null);
  } catch (e) {
    if (String(e).includes("missing trie node")) {
      console.log("\n! Public RPC has no archive state at this block. Listing all pool-emitting events in the block instead:");
      const block = await provider.getBlock(blockTag, true);
      for (let i = 0; i < block.prefetchedTransactions.length; i++) {
        const t = block.prefetchedTransactions[i];
        const r = await provider.getTransactionReceipt(t.hash);
        const poolLogs = r.logs.filter(l => l.address.toLowerCase() === poolAddr.toLowerCase());
        if (poolLogs.length === 0) continue;
        console.log(`  tx[${i}] ${t.hash}  to=${t.to}  ${poolLogs.length} pool log(s):`);
        for (const lg of poolLogs) {
          let parsed; try { parsed = pool.interface.parseLog({ topics: [...lg.topics], data: lg.data }); } catch { continue; }
          if (!parsed) continue;
          const args = parsed.fragment.inputs.map((inp, j) => `${inp.name}=${parsed.args[j]}`).join(" ");
          console.log(`     ${parsed.name}: ${args}`);
        }
      }
      return;
    }
    throw e;
  }

  console.log("\n— pool slot0 BEFORE fill (end of block N-1) —");
  console.log("  tick:", Number(slot0Before.tick), " sqrtPriceX96:", slot0Before.sqrtPriceX96.toString());
  console.log("— pool slot0 AFTER  fill (end of block N) —");
  console.log("  tick:", Number(slot0After.tick), " sqrtPriceX96:", slot0After.sqrtPriceX96.toString());
  console.log("  pool addr:", poolAddr);
  console.log("  lockedLtvBps:", Number(lockedLtv));
  console.log("  gapThreshold:", gapThreshold.toString(), "  convexityK:", convexK.toString(), "  discountMax:", discountMax.toString());

  console.log("\n— oracle prices at block", blockTag, "—");
  console.log("  col $:", (Number(colPrice) / 1e18).toFixed(2), " debt $:", (Number(debtPrice) / 1e18).toFixed(4));
  if (oracleSqrt) console.log("  oracle sqrtPriceX96:", oracleSqrt.toString());

  // Gap (down direction) = 1 - (oracleSqrt / cursorSqrt)^2 in 1e18
  const Q1e18 = 10n ** 18n;
  const cursorSqrt = BigInt(slot0Before.sqrtPriceX96.toString());
  if (oracleSqrt && BigInt(oracleSqrt) < cursorSqrt) {
    const ratio = (BigInt(oracleSqrt) * Q1e18) / cursorSqrt;
    const ratio2 = (ratio * ratio) / Q1e18;
    const gap = Q1e18 - ratio2;
    console.log("\n  Gap =", (Number(gap) / 1e16).toFixed(4), "%");

    // discount = min(discountMax, gap + k * (gap-threshold)^2 / 1e36)
    const thresh = BigInt(gapThreshold.toString());
    const k = BigInt(convexK.toString());
    const dMax = BigInt(discountMax.toString());
    let d;
    if (gap < thresh) d = 0n;
    else {
      const excess = gap - thresh;
      const quad = (((excess * excess) / Q1e18) * k) / Q1e18;
      d = gap + quad;
      if (d > dMax) d = dMax;
    }
    console.log("  Discount =", (Number(d) / 1e16).toFixed(4), "% (capped at", (Number(dMax) / 1e16).toFixed(2), "%)");
  } else {
    console.log("\n  oracle.getSqrtPriceX96 unavailable; computing gap from prices manually");
    // raw price = colPrice * 10^debtDec / (debtPrice * 10^colDec) — same as _priceToSqrtPriceX96
    const decFactor = 10n ** BigInt(cfg.debtDec || 6 - cfg.colDec || 8); // signed, but we just compare ratios
  }

  // Decode the Filled event from the receipt
  const filledTopic = pool.interface.getEvent("Filled").topicHash;
  const log = receipt.logs.find(l => l.topics[0] === filledTopic);
  if (log) {
    const parsed = pool.interface.parseLog({ topics: [...log.topics], data: log.data });
    console.log("\n— Filled event —");
    for (const inp of parsed.fragment.inputs) {
      const v = parsed.args[inp.name];
      console.log(`  ${inp.name} = ${v}`);
    }
    const debtIn = BigInt(parsed.args.debtIn);
    const colOut = BigInt(parsed.args.collateralOut);
    const lossAccrued = BigInt(parsed.args.lossAccrued);
    const stepIdealIn = debtIn + lossAccrued;
    const observedDiscount = (lossAccrued * Q1e18) / stepIdealIn;
    console.log(`  → observed discount = ${(Number(observedDiscount) / 1e16).toFixed(4)}%`);
    console.log(`  → V3-fair geom_mean = stepIdealIn / colOut = ${stepIdealIn} / ${colOut} = ${stepIdealIn / colOut} raw`);
  }
}
main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
