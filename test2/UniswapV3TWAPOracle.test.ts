import { expect } from "chai";
import { ethers } from "hardhat";

describe("UniswapV3TWAPOracle", function () {
  const TWAP_WINDOW = 600;
  const Q96 = 1n << 96n;

  // Same magic constants as Uniswap V3's TickMath
  // sqrtRatio at tick 76012 ≈ sqrt(2000) × 2^96 ≈ 3.543e30
  const TICK_2000 = 76012;
  // sqrtRatio at tick -50000 ≈ very small
  const TICK_NEG = -50000;

  async function deployFixture(t0Decimals: number, t1Decimals: number) {
    const [, ...signers] = await ethers.getSigners();

    const MockERC20 = await ethers.getContractFactory("contracts2/mocks/MockERC20.sol:MockERC20");
    const tokenA = await MockERC20.deploy("A", "A", t0Decimals);
    const tokenB = await MockERC20.deploy("B", "B", t1Decimals);

    // Uniswap orders tokens by address; sort to mimic real V3 layout
    const addrA = (await tokenA.getAddress()).toLowerCase();
    const addrB = (await tokenB.getAddress()).toLowerCase();
    const [token0, token1, dec0, dec1] = addrA < addrB
      ? [tokenA, tokenB, t0Decimals, t1Decimals]
      : [tokenB, tokenA, t1Decimals, t0Decimals];

    const MockPool = await ethers.getContractFactory("MockUniswapV3Pool");
    const pool = await MockPool.deploy(await token0.getAddress(), await token1.getAddress());

    return { pool, token0, token1, dec0, dec1 };
  }

  it("getSqrtPriceX96 matches TickMath.getSqrtRatioAtTick for positive avgTick", async function () {
    const { pool, token0, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    await pool.setAvgTick(TICK_2000);
    const sqrtX96 = await oracle.getSqrtPriceX96();

    // Reference: 1.0001^(76012/2) × 2^96 ≈ sqrt(2000) × 2^96
    // sqrt(2000) ≈ 44.72135955
    const expectedFloat = Math.sqrt(1.0001 ** TICK_2000);
    const expectedSqrtX96 = BigInt(Math.round(expectedFloat * Number(Q96)));

    // 0.1% tolerance — we're comparing JS Math vs Solidity TickMath
    const tol = expectedSqrtX96 / 1000n;
    expect(sqrtX96).to.be.closeTo(expectedSqrtX96, tol);
  });

  it("getSqrtPriceX96 handles negative avgTick", async function () {
    const { pool, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    await pool.setAvgTick(TICK_NEG);
    const sqrtX96 = await oracle.getSqrtPriceX96();

    // Negative tick → ratio < 1 → sqrtX96 < 2^96
    expect(sqrtX96).to.be.lt(Q96);
    expect(sqrtX96).to.be.gt(0);
  });

  it("getPrice returns 1e18 for the numeraire", async function () {
    const { pool, token0, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    await pool.setAvgTick(TICK_2000);
    expect(await oracle.getPrice(await token1.getAddress())).to.equal(ethers.parseEther("1"));
  });

  it("getPrice for non-numeraire ≈ $2000 at tick 76012 (18/18 decimals)", async function () {
    const { pool, token0, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    // numeraire = token1 (debt), price token0 (col) in token1 units
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    await pool.setAvgTick(TICK_2000);
    const price = await oracle.getPrice(await token0.getAddress());

    // Expect ~ $2000 in 1e18 scale
    const expected = ethers.parseEther("2000");
    // 1% tolerance for tick→sqrt rounding
    expect(price).to.be.closeTo(expected, expected / 100n);
  });

  it("getPrice handles mixed decimals (18-dec token0 / 6-dec token1)", async function () {
    // For ETH/USDC where ETH=token0 (18 dec) and USDC=token1 (6 dec):
    // raw ratio token1/token0 at $2000/ETH = 2000e6 / 1e18 = 2e-9
    // tick(2e-9) = log(2e-9)/log(1.0001) ≈ -200312
    const { pool, token0, token1, dec0, dec1 } = await deployFixture(18, 6);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    // tick that represents a 2000:1 (whole-token) rate, given decimals
    // ratio_raw = 2000 × 10^dec1 / 10^dec0 = 2000 × 10^(dec1 - dec0)
    const wholeRate = 2000;
    const rawRatio = wholeRate * 10 ** (dec1 - dec0);
    const expectedTick = Math.floor(Math.log(rawRatio) / Math.log(1.0001));
    await pool.setAvgTick(expectedTick);

    const price = await oracle.getPrice(await token0.getAddress());

    // Should still report ~$2000 per whole token0 (decimal scaling baked into oracle)
    const expected = ethers.parseEther(wholeRate.toString());
    // 2% tolerance — wider because Math.floor on tick adds a discretization step
    expect(price).to.be.closeTo(expected, expected / 50n);
  });

  it("getPrice reverts for a token not in the pool", async function () {
    const { pool, token0, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    await pool.setAvgTick(TICK_2000);
    const random = "0x000000000000000000000000000000000000dEaD";
    await expect(oracle.getPrice(random)).to.be.revertedWith("UnknownToken");
  });

  it("rounds negative avgTick toward -infinity (matches Uniswap OracleLibrary)", async function () {
    // tickDiff = -601 over a 600-second window:
    //   - truncate-toward-zero (buggy) → avgTick = 0  (601/600 = 1.001 → -1, then truncated... actually -601/600 = -1)
    //   - truncate-toward-zero gives floor(|-1.0017|) × sign = -1
    //   - round-toward-negative-infinity gives -2
    // We assert the oracle returns the sqrt for tick = -2, not -1.
    const { pool, token1 } = await deployFixture(18, 18);

    const Oracle = await ethers.getContractFactory("UniswapV3TWAPOracle");
    const oracle = await Oracle.deploy(await pool.getAddress(), await token1.getAddress());

    // tickDiff = cumNow - cumOld = -601 - 0 = -601
    await pool.setRawCumulatives(0, -601);

    const sqrtX96 = await oracle.getSqrtPriceX96();

    // Reference: TickMath.getSqrtRatioAtTick(-2)
    // Cleanest way is to deploy a tiny harness, but we can also call the mock with avgTick=-2
    // and re-read getSqrtPriceX96 for comparison.
    await pool.setAvgTick(-2);
    const expectedSqrtX96 = await oracle.getSqrtPriceX96();

    // Reset to raw mode for the assertion read
    await pool.setRawCumulatives(0, -601);
    expect(await oracle.getSqrtPriceX96()).to.equal(expectedSqrtX96);

    // Sanity: confirm the WRONG answer (tick=-1) would not equal expectedSqrtX96
    await pool.setAvgTick(-1);
    const wrongSqrtX96 = await oracle.getSqrtPriceX96();
    expect(wrongSqrtX96).to.not.equal(expectedSqrtX96);
  });
});
