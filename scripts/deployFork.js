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

  // ── Oracle: real TWAP by default; MockOracle when MOCK_ORACLE=1 ─
  // MockOracle exposes setPrice(token, priceX18) so the frontend admin panel can move prices.
  // Initial mock prices are seeded from the live TWAP so cursor sqrt initializes coherently.
  const oracleCfg = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "deployedAddresses-arbitrum.json")
  ));
  const realOracleAddr = oracleCfg.oracle;
  const realCode = await ethers.provider.getCode(realOracleAddr);
  if (realCode === "0x") {
    throw new Error(
      `No bytecode at ${realOracleAddr}. Restart anvil to fork from a more recent block — ` +
      `the oracle deploy may post-date the current fork block.`
    );
  }
  const realOracle = await ethers.getContractAt("UniswapV3TWAPOracle", realOracleAddr);
  const livePrice = await realOracle.getPrice(ARB.WBTC);
  const liveSqrt = await realOracle.getSqrtPriceX96();

  const useMock = process.env.MOCK_ORACLE === "1";
  let oracle, oracleAddr;
  if (useMock) {
    const MockOracleFactory = await ethers.getContractFactory("MockOracle");
    const mock = await MockOracleFactory.deploy();
    await mock.waitForDeployment();
    oracleAddr = await mock.getAddress();
    await (await mock.setPrice(ARB.WBTC, livePrice)).wait();
    await (await mock.setPrice(ARB.USDT, ethers.parseEther("1"))).wait();
    oracle = mock;
    console.log(`Oracle: ${oracleAddr} (MockOracle — admin can setPrice)`);
    console.log(`        WBTC seeded ≈ $${(Number(livePrice) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 2 })}, USDT = $1`);
  } else {
    oracleAddr = realOracleAddr;
    oracle = realOracle;
    console.log(`Oracle: ${oracleAddr}`);
    console.log(`        WBTC ≈ $${(Number(livePrice) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 2 })} (live TWAP)`);
  }

  // ── Deploy SoftbandsPool ────────────────────────────────────
  const TICK_SPACING = 50;
  const GAP_THRESHOLD = ethers.parseEther("0.005");
  const CONVEXITY_K = ethers.parseEther("10");
  const DISCOUNT_MAX = ethers.parseEther("0.05");
  const LIQ_THRESHOLD = ethers.parseEther("1.05");
  // Pool reads Aave's per-asset LTV cap dynamically; buffer is the headroom we keep below it.
  // 300 bps = 3% margin (so e.g. WBTC's 73% cap → effective 70%). Auto-adjusts if Aave updates.
  const SAFE_LTV_BUFFER_BPS = 300;

  const SoftbandsPool = await ethers.getContractFactory("SoftbandsPool");
  const pool = await SoftbandsPool.deploy(
    ARB.WBTC,
    ARB.USDT,
    TICK_SPACING,
    oracleAddr,
    ARB.AAVE_POOL,
    GAP_THRESHOLD,
    CONVEXITY_K,
    DISCOUNT_MAX,
    LIQ_THRESHOLD,
    SAFE_LTV_BUFFER_BPS
  );
  await pool.waitForDeployment();
  const poolAddr = await pool.getAddress();
  console.log("Pool:", poolAddr);

  const positionNFT = await pool.positionNFT();
  console.log("PositionNFT:", positionNFT);

  // ── Initialize with the live TWAP sqrt — coherent starting state ─
  // (Mock oracle has no sqrt accessor; use the real TWAP's sqrt either way.)
  await pool.initialize(liveSqrt);
  console.log("Initialized sqrtPriceX96:", liveSqrt.toString());

  // ── Fund role-specific accounts via whale impersonation ─────
  // Account 0 = deployer
  // Account 1 = BORROWER (WBTC only — opens positions, gets USDT debt)
  // Account 2 = SOLVER  (USDT only — calls fill/fillUp on auctions)
  const allSigners = await ethers.getSigners();
  const borrower = allSigners[1];
  const solver = allSigners[2];

  console.log("\nFunding accounts via impersonation...");

  // Borrower: 1 WBTC + 100 USDT buffer (to cover Aave interest accrual on close)
  await impersonateAndTransfer(
    ARB.WBTC, ARB.WBTC_WHALE, [borrower.address],
    1n * (10n ** BigInt(wbtcDec))
  );
  console.log(`  ✓ Borrower ${borrower.address} got 1 WBTC`);

  await impersonateAndTransfer(
    ARB.USDT, ARB.USDT_WHALE, [borrower.address],
    100n * (10n ** BigInt(usdtDec))
  );
  console.log(`  ✓ Borrower ${borrower.address} got 100 USDT (interest buffer)`);

  // Solver: 1,000,000 USDT
  await impersonateAndTransfer(
    ARB.USDT, ARB.USDT_WHALE, [solver.address],
    1_000_000n * (10n ** BigInt(usdtDec))
  );
  console.log(`  ✓ Solver   ${solver.address} got 1,000,000 USDT`);

  // ── Print role summary with import keys ─────────────────────
  // From anvil --mnemonic-seed-unsafe 12345 (deterministic; avoids EIP-7702 conflicts
  // that pollute the standard Hardhat test mnemonic on real Arbitrum)
  const HARDHAT_KEYS = [
    "0x67ec83bd594ebfd0bf8b489925d9dce9528cb938e7e55065d8b2ae745b261b9a", // #0
    "0x6b8709c1c2ce3ed727ced0994eabc21accefe8ef3b53556d0c0adc18c02c259b", // #1
    "0x0dc39e06552adf08b57166edede0a390ed7640c7095280dd9329135f074fafea", // #2
  ];
  console.log("\n═════════════════════════════════════════════");
  console.log(" Roles (import these keys into MetaMask)");
  console.log("═════════════════════════════════════════════");
  console.log(` Deployer #0: ${allSigners[0].address}`);
  console.log(`   key: ${HARDHAT_KEYS[0]}`);
  console.log(` Borrower #1: ${borrower.address}  (1 WBTC)`);
  console.log(`   key: ${HARDHAT_KEYS[1]}`);
  console.log(` Solver   #2: ${solver.address}  (1,000,000 USDT)`);
  console.log(`   key: ${HARDHAT_KEYS[2]}`);
  console.log("═════════════════════════════════════════════");

  // ── Save addresses ──────────────────────────────────────────
  // oracleIsMock=false: this fork wires the real Arbitrum-mainnet TWAP oracle.
  // If you ever revert to MockOracle for fine-grained price control, flip this to true
  // so the frontend shows the oracle-price admin panel.
  const addresses = {
    pool: poolAddr,
    positionNFT,
    collateral: ARB.WBTC,
    debt: ARB.USDT,
    oracle: oracleAddr,
    aave: ARB.AAVE_POOL,
    tickSpacing: TICK_SPACING,
    collateralDecimals: wbtcDec,
    debtDecimals: usdtDec,
    oracleIsMock: useMock,
  };

  const outputPath = path.join(__dirname, "..", "frontend", "src", "utils", "deployedAddresses.json");
  fs.writeFileSync(outputPath, JSON.stringify(addresses, null, 2));
  console.log("\nAddresses saved to:", outputPath);
  console.log(JSON.stringify(addresses, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
