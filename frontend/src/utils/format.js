import { formatEther, formatUnits } from 'ethers';

export function fmtEther(value) {
  if (value == null) return '0';
  const str = formatEther(value);
  const num = parseFloat(str);
  if (num === 0) return '0';
  if (Math.abs(num) < 0.0001) return num.toExponential(2);
  return num.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function fmtUnits(value, decimals) {
  if (value == null) return '0';
  const str = formatUnits(value, decimals ?? 18);
  const num = parseFloat(str);
  if (num === 0) return '0';
  if (Math.abs(num) < 0.0001) return num.toExponential(2);
  return num.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

// Convert a raw token amount → 1e18-scaled USD using a 1e18-scaled price
export function rawToUsdScaled(rawAmount, priceE18, decimals) {
  if (rawAmount == null || priceE18 == null) return 0n;
  const ten = 10n ** BigInt(decimals ?? 18);
  return (BigInt(rawAmount) * BigInt(priceE18)) / ten;
}

export function fmtRay(value) {
  if (value == null) return '1';
  return formatUnits(value, 27);
}

export function fmtHealthX18(hf) {
  if (hf == null) return '—';
  // Cap display for "infinite" health (no debt)
  const max = (1n << 250n);
  if (BigInt(hf) >= max) return '∞';
  const pct = Number(hf) / 1e18 * 100;
  return pct.toFixed(2) + '%';
}

export function healthColorX18(hf) {
  if (hf == null) return '#888';
  const max = (1n << 250n);
  if (BigInt(hf) >= max) return '#4caf50';
  const v = Number(hf) / 1e18;
  if (v >= 1.5) return '#4caf50';
  if (v >= 1.05) return '#ff9800';
  return '#f44336';
}

export function shortAddr(addr) {
  if (!addr) return '';
  return addr.slice(0, 6) + '...' + addr.slice(-4);
}

// sqrtPriceX96 -> human price (token1 per token0)
// price = (sqrtPriceX96 / 2^96)^2
export function sqrtPriceToPrice(sqrtPriceX96) {
  if (!sqrtPriceX96) return 0;
  const sqrtP = Number(sqrtPriceX96) / Number(2n ** 96n);
  return sqrtP * sqrtP;
}

export function fmtPriceFromSqrt(sqrtPriceX96) {
  const p = sqrtPriceToPrice(sqrtPriceX96);
  if (p === 0) return '0';
  return p.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

// tick -> price (1.0001^tick)
export function tickToPrice(tick) {
  return Math.pow(1.0001, Number(tick));
}

export function fmtTickPrice(tick) {
  const p = tickToPrice(tick);
  return p.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
