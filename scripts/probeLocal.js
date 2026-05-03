// Probe non-forked local hardhat to see if eth_call works at all.
const { ethers } = require("hardhat");

async function main() {
  // Deploy a tiny contract and call it
  const factory = await ethers.getContractFactory("MockOracle");
  const oracle = await factory.deploy();
  await oracle.waitForDeployment();
  console.log("Oracle deployed:", await oracle.getAddress());
  await oracle.setPrice("0x0000000000000000000000000000000000000001", 12345);
  const p = await oracle.getPrice("0x0000000000000000000000000000000000000001");
  console.log("price:", p.toString());
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
