const hre = require("hardhat");

async function main() {
  console.log("Network name:", hre.network.name);
  const cfg = hre.network.config;
  console.log("Network config keys:", Object.keys(cfg));
  if (cfg.chains) {
    console.log("chains type:", typeof cfg.chains, Array.isArray(cfg.chains) ? "array" : "object");
    if (cfg.chains instanceof Map) {
      console.log("chains is Map, size:", cfg.chains.size);
      for (const [k, v] of cfg.chains.entries()) {
        console.log(`  chainId ${k}:`, v);
        if (v.hardforkHistory instanceof Map) {
          for (const [hf, b] of v.hardforkHistory.entries()) {
            console.log(`    ${hf}: ${b}`);
          }
        }
      }
    } else {
      for (const k of Object.keys(cfg.chains)) {
        console.log(`  chain ${k}:`, JSON.stringify(cfg.chains[k], (_, v) => v instanceof Map ? Object.fromEntries(v) : v, 2));
      }
    }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
