const { ethers } = require("hardhat");

async function main() {
  console.log("Block:", await ethers.provider.getBlockNumber());
  const items = [
    { name: "WBTC.decimals", to: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", data: "0x313ce567" },
    { name: "USDT.decimals", to: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", data: "0x313ce567" },
    { name: "AavePool.getReserveData(WBTC)", to: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
      data: "0x35ea6a75" + "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f".slice(2).padStart(64, "0") },
  ];
  for (const it of items) {
    const t0 = Date.now();
    try {
      const r = await Promise.race([
        ethers.provider.call({ to: it.to, data: it.data }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("90s timeout")), 90000)),
      ]);
      console.log(`  ${it.name}: ${Date.now()-t0}ms result=${r.slice(0,18)}...`);
    } catch (e) {
      console.log(`  ${it.name}: FAIL after ${Date.now()-t0}ms — ${e.message}`);
    }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
