import { MIN_TICK, MAX_TICK, Q96 } from './constants';

// Round a tick down to the nearest multiple of tickSpacing
export function alignTick(tick, tickSpacing) {
  const spacing = Number(tickSpacing);
  return Math.floor(Number(tick) / spacing) * spacing;
}

// Pick a default open range around currentTick: [aligned(t)-spacing, aligned(t)]
export function defaultOpenRange(currentTick, tickSpacing) {
  const spacing = Number(tickSpacing);
  const upper = alignTick(currentTick, spacing);
  const lower = upper - spacing;
  return { tickLower: lower, tickUpper: upper };
}

export function clampTick(tick) {
  const t = Number(tick);
  if (t < MIN_TICK) return MIN_TICK;
  if (t > MAX_TICK) return MAX_TICK;
  return t;
}

// Approximate sqrt(1.0001^tick) * 2^96 as BigInt
// Uses split multiplication to preserve precision beyond JS Number's 53 bits
export function tickToSqrtPriceX96(tick) {
  const t = Number(tick);
  const ratio = Math.pow(1.0001, t / 2); // = sqrt(1.0001^t)
  // Split: ratio * 2^96 = (ratio * 2^48) * 2^48
  const high = Math.floor(ratio * 2 ** 48);
  return BigInt(high) * (1n << 48n);
}

// Compute liquidity L from a desired collateral amount, accounting for cursor position.
// Mirrors SoftbandsPool._computeCollateralAmount inversion.
export function liquidityFromCollateral(collateralWei, tickLower, tickUpper, currentTick) {
  const tl = Number(tickLower);
  const tu = Number(tickUpper);
  const t = Number(currentTick);
  const sqrtA = tickToSqrtPriceX96(tl);
  const sqrtB = tickToSqrtPriceX96(tu);
  const col = BigInt(collateralWei);

  if (t >= tu) {
    // cursor at/above tickUpper: full-range collateral
    if (sqrtA >= sqrtB) return 0n;
    return (col * sqrtA * sqrtB) / (Q96 * (sqrtB - sqrtA));
  }
  if (t >= tl) {
    // cursor inside: collateral covers [sqrtA, sqrtP]
    const sqrtP = tickToSqrtPriceX96(t);
    if (sqrtA >= sqrtP) return 0n;
    return (col * sqrtA * sqrtP) / (Q96 * (sqrtP - sqrtA));
  }
  // cursor below: collateral is 0 — cannot derive L from collateral here
  return 0n;
}

// Forward: collateral required for given L (matches contract's _computeCollateralAmount)
export function collateralFromLiquidity(L, tickLower, tickUpper, currentTick) {
  const tl = Number(tickLower);
  const tu = Number(tickUpper);
  const t = Number(currentTick);
  const sqrtA = tickToSqrtPriceX96(tl);
  const sqrtB = tickToSqrtPriceX96(tu);
  const liq = BigInt(L);

  if (t >= tu) {
    return (liq * Q96 * (sqrtB - sqrtA)) / (sqrtA * sqrtB);
  }
  if (t >= tl) {
    const sqrtP = tickToSqrtPriceX96(t);
    return (liq * Q96 * (sqrtP - sqrtA)) / (sqrtA * sqrtP);
  }
  return 0n;
}

// Debt borrowed = amount1Delta(sqrtA, sqrtB, L) — always full range
export function debtFromLiquidity(L, tickLower, tickUpper) {
  const sqrtA = tickToSqrtPriceX96(tickLower);
  const sqrtB = tickToSqrtPriceX96(tickUpper);
  return (BigInt(L) * (sqrtB - sqrtA)) / Q96;
}

// Inverse: L from desired debt amount
// debt = L * (sqrtB - sqrtA) / Q96  →  L = debt * Q96 / (sqrtB - sqrtA)
export function liquidityFromDebt(debtWei, tickLower, tickUpper) {
  const sqrtA = tickToSqrtPriceX96(tickLower);
  const sqrtB = tickToSqrtPriceX96(tickUpper);
  if (sqrtA >= sqrtB) return 0n;
  return (BigInt(debtWei) * Q96) / (sqrtB - sqrtA);
}
