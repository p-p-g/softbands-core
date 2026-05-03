const { ethers } = require("hardhat");

async function main() {
  console.log("getBlockNumber...");
  const t0 = Date.now();
  const bn = await ethers.provider.getBlockNumber();
  console.log("block:", bn, "took", Date.now()-t0, "ms");

  // Mainnet USDC
  const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
  console.log("USDC.decimals via eth_call...");
  const t1 = Date.now();
  const r = await Promise.race([
    ethers.provider.call({ to: USDC, data: "0x313ce567" }),
    new Promise((_, rej) => setTimeout(() => rej(new Error("timeout 60s")), 60000)),
  ]);
  console.log("result:", r, "took", Date.now()-t1, "ms");
}

main().then(() => process.exit(0)).catch(e => { console.error("ERR:", e.message); process.exit(1); });
