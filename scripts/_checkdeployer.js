const { ethers } = require("hardhat");
async function main() {
  const [d] = await ethers.getSigners();
  const bal = await ethers.provider.getBalance(d.address);
  console.log("Deployer:", d.address);
  console.log("Balance:", ethers.formatEther(bal), "ETH");
  const ARB_WBTC = "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f";
  const AAVE = "0x794a61358D6845594F94dc1DB02A252b5b4814aD";
  const aave = await ethers.getContractAt(["function getConfiguration(address) view returns (uint256)"], AAVE);
  const cfg = await aave.getConfiguration(ARB_WBTC);
  const ltv = Number(cfg & 0xffffn);
  console.log("WBTC Aave LTV:", ltv, "bps  →  with 300 buffer, lockedLtvBps =", ltv - 300);
  const gasPrice = (await ethers.provider.getFeeData()).gasPrice;
  console.log("Gas price:", ethers.formatUnits(gasPrice, "gwei"), "gwei");
  console.log("Est. deploy cost (6.6M gas):", ethers.formatEther(gasPrice * 6_600_000n), "ETH");
}
main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
