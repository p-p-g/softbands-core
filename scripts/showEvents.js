// Decode events emitted by the local fork's pool / positionNFT / mock oracle.
//
// Defaults to scanning from block 0 of the fork forward; pass FROM=latest~N
// to only show recent activity, FOLLOW=1 to live-tail, FILTER=A,B,C to keep
// only those event names.
//
// Usage:
//   npx hardhat run scripts/showEvents.js --network localhost
//   FROM=latest~50 npx hardhat run scripts/showEvents.js --network localhost
//   FOLLOW=1 FILTER=Filled,FilledUp npx hardhat run scripts/showEvents.js --network localhost
//   FILTER=PositionOpened,PositionClosed npx hardhat run scripts/showEvents.js --network localhost

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

const ADDR_FILE = path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json");

function shortAddr(a) {
  return a.slice(0, 6) + "…" + a.slice(-4);
}

function formatArgs(parsed) {
  const parts = [];
  const inputs = parsed.fragment.inputs;
  for (let i = 0; i < inputs.length; i++) {
    const name = inputs[i].name || `arg${i}`;
    const v = parsed.args[i];
    let s;
    if (typeof v === "bigint") s = v.toString();
    else if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) s = shortAddr(v);
    else s = String(v);
    parts.push(`${name}=${s}`);
  }
  return parts.join(" ");
}

async function resolveFromBlock(arg) {
  if (!arg || arg === "0") return 0;
  if (arg === "latest") return await ethers.provider.getBlockNumber();
  if (arg.startsWith("latest~")) {
    const head = await ethers.provider.getBlockNumber();
    return Math.max(0, head - Number(arg.slice(7)));
  }
  return Number(arg);
}

async function main() {
  const addrs = JSON.parse(fs.readFileSync(ADDR_FILE));
  const pool = await ethers.getContractAt("SoftbandsPool", addrs.pool);
  const positionNFT = await ethers.getContractAt("PositionNFT", addrs.positionNFT);

  const decoders = [
    { addr: addrs.pool.toLowerCase(), iface: pool.interface, label: "Pool" },
    { addr: addrs.positionNFT.toLowerCase(), iface: positionNFT.interface, label: "NFT" },
  ];
  if (addrs.oracleIsMock) {
    const oracle = await ethers.getContractAt("MockOracle", addrs.oracle);
    decoders.push({ addr: addrs.oracle.toLowerCase(), iface: oracle.interface, label: "Oracle" });
  }

  const fromBlock = await resolveFromBlock(process.env.FROM);
  const follow = process.env.FOLLOW === "1";
  const filterSet = process.env.FILTER ? new Set(process.env.FILTER.split(",").map(s => s.trim())) : null;

  console.log(`Scanning from block ${fromBlock}${follow ? " (follow mode, polling every 2s)" : ""}`);
  if (filterSet) console.log(`Filter: ${[...filterSet].join(", ")}`);
  console.log();

  let cursor = fromBlock;
  let firstPass = true;
  while (true) {
    const head = await ethers.provider.getBlockNumber();
    if (head >= cursor) {
      const all = [];
      for (const dec of decoders) {
        const logs = await ethers.provider.getLogs({
          address: dec.addr, fromBlock: cursor, toBlock: head,
        });
        for (const log of logs) {
          let parsed;
          try { parsed = dec.iface.parseLog({ topics: [...log.topics], data: log.data }); }
          catch { continue; }
          if (!parsed) continue;
          if (filterSet && !filterSet.has(parsed.name)) continue;
          all.push({ log, dec, parsed });
        }
      }
      all.sort((a, b) =>
        (a.log.blockNumber - b.log.blockNumber) ||
        (a.log.transactionIndex - b.log.transactionIndex) ||
        (a.log.index - b.log.index)
      );
      for (const { log, dec, parsed } of all) {
        console.log(`[blk ${log.blockNumber}] ${dec.label}.${parsed.name}  ${formatArgs(parsed)}`);
      }
      if (firstPass && all.length === 0) console.log("(no events)");
      cursor = head + 1;
      firstPass = false;
    }
    if (!follow) break;
    await new Promise(r => setTimeout(r, 2000));
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
