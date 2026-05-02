// Deploy SoftbandsPool against a forked Arbitrum mainnet.
// Run: `npx hardhat node --fork <ARBITRUM_RPC_URL>` in one terminal,
// then: `npx hardhat run scripts/deployFork.js --network localhost` in another.

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

// ── Arbitrum mainnet addresses ──────────────────────────────
const ARB = {
  WBTC: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",        // 8 decimals
  USDT: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",        // 6 decimals
  AAVE_POOL: "0x794a61358D6845594F94dc1DB02A252b5b4814aD",   // Aave V3 Pool
  // Whales (large holders to impersonate). If transfer fails, replace these
  // with any block-explorer-found address that holds enough of the token.
  WBTC_WHALE: "0x489ee077994B6658eAfA855C308275EAd8097C4A",  // GMX Vault
  USDT_WHALE: "0xB38e8c17e38363aF6EbdCb3dAE12e0243582891D",  // Binance hot wallet
};

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

// Integer square root for BigInt
function isqrt(n) {
  if (n < 0n) throw new Error("negative");
  if (n < 2n) return n;
  let x = n;
  let y = (n + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

async function impersonateAndTransfer(tokenAddr, whaleAddr, recipients, amount) {
  await ethers.provider.send("hardhat_impersonateAccount", [whaleAddr]);
  // give whale some ETH for gas
  await ethers.provider.send("hardhat_setBalance", [
    whaleAddr,
    "0x21e19e0c9bab2400000", // 10000 ETH
  ]);

  const whale = await ethers.getSigner(whaleAddr);
  const token = new ethers.Contract(tokenAddr, ERC20_ABI, whale);
  const sym = await token.symbol();

  const balance = await token.balanceOf(whaleAddr);
  if (balance < BigInt(amount) * BigInt(recipients.length)) {
    throw new Error(
      `Whale ${whaleAddr} has only ${balance} ${sym}, need ${BigInt(amount) * BigInt(recipients.length)}. ` +
      `Pick a different whale.`
    );
  }

  for (const r of recipients) {
    const tx = await token.transfer(r, amount);
    await tx.wait();
  }

  await ethers.provider.send("hardhat_stopImpersonatingAccount", [whaleAddr]);
}

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deployer:", deployer.address);

  // Make sure we are on a fork (chainId 31337 but mainnet state)
  const net = await ethers.provider.getNetwork();
  console.log("ChainId:", net.chainId.toString(), "(expect 31337 on local fork)");

  // ── Read real token metadata ────────────────────────────────
  const wbtc = new ethers.Contract(ARB.WBTC, ERC20_ABI, ethers.provider);
  const usdt = new ethers.Contract(ARB.USDT, ERC20_ABI, ethers.provider);
  const wbtcDec = Number(await wbtc.decimals());
  const usdtDec = Number(await usdt.decimals());
  console.log(`WBTC decimals: ${wbtcDec}, USDT decimals: ${usdtDec}`);

  // ── Mock Oracle (so we can change prices freely) ────────────
  const MockOracle = await ethers.getContractFactory("MockOracle");
  const oracle = await MockOracle.deploy();
  await oracle.waitForDeployment();
  console.log("Oracle:", await oracle.getAddress());

  // ── Set initial prices (1e18 scale) ─────────────────────────
  const WBTC_PRICE = ethers.parseEther("50000"); // $50,000
  const USDT_PRICE = ethers.parseEther("1");     // $1
  await oracle.setPrice(ARB.WBTC, WBTC_PRICE);
  await oracle.setPrice(ARB.USDT, USDT_PRICE);
  console.log(`Oracle: WBTC = $50000, USDT = $1`);

  // ── Deploy SoftbandsPool ────────────────────────────────────
  const TICK_SPACING = 50;
  const GAP_THRESHOLD = ethers.parseEther("0.005");
  const CONVEXITY_K = ethers.parseEther("10");
  const DISCOUNT_MAX = ethers.parseEther("0.05");
  const LIQ_THRESHOLD = ethers.parseEther("1.05");

  const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
  const pool = await SoftbandsPool.deploy(
    ARB.WBTC,
    ARB.USDT,
    TICK_SPACING,
    await oracle.getAddress(),
    ARB.AAVE_POOL,
    GAP_THRESHOLD,
    CONVEXITY_K,
    DISCOUNT_MAX,
    LIQ_THRESHOLD
  );
  await pool.waitForDeployment();
  const poolAddr = await pool.getAddress();
  console.log("Pool:", poolAddr);

  const positionNFT = await pool.positionNFT();
  console.log("PositionNFT:", positionNFT);

  // ── Compute initial sqrtPriceX96 ────────────────────────────
  // sqrtPriceX96 = sqrt(token1Raw / token0Raw) * 2^96
  // token0 = WBTC (collateral), token1 = USDT (debt)
  // ratio at oracle prices, decimal-aware:
  //   priceX192 = (colPrice * 10^debtDec / debtPrice * 10^colDec) * 2^192
  const num = WBTC_PRICE * (10n ** BigInt(usdtDec));
  const den = USDT_PRICE * (10n ** BigInt(wbtcDec));
  const priceX192 = (num * (1n << 192n)) / den;
  const sqrtPriceX96 = isqrt(priceX192);

  await pool.initialize(sqrtPriceX96);
  console.log("Initialized sqrtPriceX96:", sqrtPriceX96.toString());

  // ── Fund role-specific accounts via whale impersonation ─────
  // Account 0 = deployer
  // Account 1 = BORROWER (WBTC only — opens positions, gets USDT debt)
  // Account 2 = SOLVER  (USDT only — calls fill/fillUp on auctions)
  const allSigners = await ethers.getSigners();
  const borrower = allSigners[1];
  const solver = allSigners[2];

  console.log("\nFunding accounts via impersonation...");

  // Borrower: 5 WBTC
  await impersonateAndTransfer(
    ARB.WBTC, ARB.WBTC_WHALE, [borrower.address],
    5n * (10n ** BigInt(wbtcDec))
  );
  console.log(`  ✓ Borrower ${borrower.address} got 5 WBTC`);

  // Solver: 1,000,000 USDT
  await impersonateAndTransfer(
    ARB.USDT, ARB.USDT_WHALE, [solver.address],
    1_000_000n * (10n ** BigInt(usdtDec))
  );
  console.log(`  ✓ Solver   ${solver.address} got 1,000,000 USDT`);

  // ── Print role summary with import keys ─────────────────────
  // Hardhat default mnemonic — these private keys are public knowledge
  const HARDHAT_KEYS = [
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", // #0
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d", // #1
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a", // #2
  ];
  console.log("\n═════════════════════════════════════════════");
  console.log(" Roles (import these keys into MetaMask)");
  console.log("═════════════════════════════════════════════");
  console.log(` Deployer #0: ${allSigners[0].address}`);
  console.log(`   key: ${HARDHAT_KEYS[0]}`);
  console.log(` Borrower #1: ${borrower.address}  (5 WBTC)`);
  console.log(`   key: ${HARDHAT_KEYS[1]}`);
  console.log(` Solver   #2: ${solver.address}  (1,000,000 USDT)`);
  console.log(`   key: ${HARDHAT_KEYS[2]}`);
  console.log("═════════════════════════════════════════════");

  // ── Save addresses ──────────────────────────────────────────
  const addresses = {
    pool: poolAddr,
    positionNFT,
    collateral: ARB.WBTC,
    debt: ARB.USDT,
    oracle: await oracle.getAddress(),
    aave: ARB.AAVE_POOL,
    tickSpacing: TICK_SPACING,
    collateralDecimals: wbtcDec,
    debtDecimals: usdtDec,
  };

  const outputPath = path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json");
  fs.writeFileSync(outputPath, JSON.stringify(addresses, null, 2));
  console.log("\nAddresses saved to:", outputPath);
  console.log(JSON.stringify(addresses, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
