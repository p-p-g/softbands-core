const { ethers } = require("hardhat");

const tokens = [
  { name: "WBTC",        addr: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" },
  { name: "USDT (curr)", addr: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" },
  { name: "USDC (native)", addr: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
  { name: "USDC.e",      addr: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8" },
  { name: "USDT0",       addr: "0xa0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }, // ethereum but try
];

async function main() {
  console.log("Block:", await ethers.provider.getBlockNumber());
  for (const t of tokens) {
    const t0 = Date.now();
    try {
      const r = await Promise.race([
        ethers.provider.call({ to: t.addr, data: "0x313ce567" }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("60s")), 60000)),
      ]);
      console.log(`  ${t.name.padEnd(15)} ${Date.now()-t0}ms ${r.slice(0,16)}`);
    } catch (e) {
      console.log(`  ${t.name.padEnd(15)} FAIL ${Date.now()-t0}ms`);
    }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
