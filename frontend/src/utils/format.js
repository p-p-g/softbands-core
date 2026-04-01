import { formatEther, formatUnits } from 'ethers';

export function fmtEther(value) {
  if (value == null) return '0';
  const str = formatEther(value);
  const num = parseFloat(str);
  if (num === 0) return '0';
  if (Math.abs(num) < 0.0001) return num.toExponential(2);
  return num.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function fmtHealth(healthBp) {
  if (healthBp == null) return '—';
  const pct = Number(healthBp) / 100;
  return pct.toFixed(2) + '%';
}

export function healthColor(healthBp) {
  const v = Number(healthBp);
  if (v >= 10000) return '#4caf50';
  if (v >= 7000) return '#ff9800';
  return '#f44336';
}

export function shortAddr(addr) {
  if (!addr) return '';
  return addr.slice(0, 6) + '...' + addr.slice(-4);
}
