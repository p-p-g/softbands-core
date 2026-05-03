// Minimal probe: try a raw RPC call through Hardhat's provider with timeout.
const { ethers, network } = require("hardhat");

async function main() {
  console.log("network:", network.name);
  console.log("Calling provider.getBlockNumber() ...");
  const t0 = Date.now();
  const blockNumber = await Promise.race([
    ethers.provider.getBlockNumber(),
    new Promise((_, rej) => setTimeout(() => rej(new Error("timeout 30s")), 30000)),
  ]);
  console.log(`block: ${blockNumber} (took ${Date.now() - t0}ms)`);

  console.log("Calling raw eth_call to WBTC.decimals() ...");
  const t1 = Date.now();
  const result = await Promise.race([
    ethers.provider.call({
      to: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",
      data: "0x313ce567",
    }),
    new Promise((_, rej) => setTimeout(() => rej(new Error("timeout 60s on eth_call")), 60000)),
  ]);
  console.log(`result: ${result} (took ${Date.now() - t1}ms)`);
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERR:", e.message); process.exit(1); });
