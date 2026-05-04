import { useCallback, useEffect, useState } from 'react';
import { parseEther, parseUnits } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE, MIN_SQRT_RATIO, MAX_SQRT_RATIO } from '../utils/constants';
import { safeApprove } from '../utils/contracts';
import { fmtEther, shortAddr } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import TxStatus from './TxStatus';
import styles from './AdminPanel.module.css';
import formStyles from './ActionPanel.module.css';

const TOKENS = [
  { key: 'collateral', label: 'Collateral Token' },
  { key: 'debt', label: 'Debt Token' },
];

function OraclePriceSection({ onSuccess }) {
  const { contracts } = useContracts();
  const [selectedToken, setSelectedToken] = useState('collateral');
  const [newPrice, setNewPrice] = useState('');
  const [currentPrice, setCurrentPrice] = useState(null);
  const { tx, execute, setSuccess, isPending } = useTxState();

  const tokenAddress = contracts?.addresses?.[selectedToken];

  const fetchPrice = useCallback(async () => {
    if (!contracts?.oracle || !tokenAddress) return;
    try {
      const price = await contracts.oracle.getPrice(tokenAddress);
      setCurrentPrice(price);
    } catch { setCurrentPrice(null); }
  }, [contracts, tokenAddress]);

  useEffect(() => { fetchPrice(); }, [fetchPrice]);

  const handleSetPrice = async (e) => {
    e.preventDefault();
    if (!contracts || !newPrice) return;
    const ok = await execute(async (setPending) => {
      setPending('Setting oracle price...');
      const tx = await contracts.oracle.setPrice(tokenAddress, parseEther(newPrice), GAS_OVERRIDE);
      await tx.wait();
      setSuccess(`Price updated to $${newPrice}`);
    });
    if (ok) { setNewPrice(''); await fetchPrice(); onSuccess?.(); }
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Oracle Price</h3>
      <form onSubmit={handleSetPrice} className={formStyles.form}>
        <label className={formStyles.label}>Token</label>
        <select value={selectedToken} onChange={(e) => setSelectedToken(e.target.value)}>
          {TOKENS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
        {tokenAddress && (
          <p className={formStyles.hint}>
            {shortAddr(tokenAddress)}
            {currentPrice != null && ` | Current: $${fmtEther(currentPrice)}`}
          </p>
        )}
        <label className={formStyles.label}>New Price (USD)</label>
        <input type="text" placeholder="e.g. 1900" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} />
        <button type="submit" className={formStyles.submitBtn} disabled={!newPrice || isPending}>
          Set Price
        </button>
        <TxStatus status={tx.status} message={tx.message} />
      </form>
    </div>
  );
}

function FillSection({ onSuccess }) {
  const { contracts } = useContracts();
  const [direction, setDirection] = useState('down');
  const [maxAmount, setMaxAmount] = useState('100');
  const { tx, execute, setSuccess, isPending } = useTxState();

  // For fill (down): solver pays debt, receives collateral. Output amount is in collateralDecimals.
  // For fillUp (up): solver pays collateral, receives debt. Output amount is in debtDecimals.
  const outputDecimals = direction === 'down' ? contracts?.collateralDecimals : contracts?.debtDecimals;

  const handleFill = async (e) => {
    e.preventDefault();
    if (!contracts || !maxAmount) return;
    const ok = await execute(async (setPending) => {
      const token = direction === 'down' ? contracts.debt : contracts.collateral;
      const amt = parseUnits(maxAmount, outputDecimals);
      const approveAmount = amt * 1000n; // generous buffer (oracle conversion + discount)
      setPending(`Approving ${direction === 'down' ? 'debt' : 'collateral'} token...`);
      await safeApprove(token, contracts.addresses.pool, approveAmount);

      setPending(`Running ${direction === 'down' ? 'fill' : 'fillUp'}...`);
      const fillTx = direction === 'down'
        ? await contracts.pool.fill(amt, MIN_SQRT_RATIO + 1n, GAS_OVERRIDE)
        : await contracts.pool.fillUp(amt, MAX_SQRT_RATIO - 1n, GAS_OVERRIDE);
      await fillTx.wait();
      setSuccess(`${direction === 'down' ? 'fill' : 'fillUp'} executed`);
    });
    if (ok) onSuccess?.();
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Solver Fill</h3>
      <form onSubmit={handleFill} className={formStyles.form}>
        <label className={formStyles.label}>Direction</label>
        <select value={direction} onChange={(e) => setDirection(e.target.value)}>
          <option value="down">fill (price down — buy collateral)</option>
          <option value="up">fillUp (price up — sell collateral)</option>
        </select>
        <p className={formStyles.hint}>
          {direction === 'down'
            ? 'Pays debt, receives collateral. Use when oracle < cursor.'
            : 'Pays collateral, receives debt. Use when oracle > cursor.'}
        </p>
        <label className={formStyles.label}>
          Max {direction === 'down' ? 'collateral' : 'debt'} out
        </label>
        <input type="text" placeholder="e.g. 100" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} />
        <button type="submit" className={formStyles.submitBtn} disabled={!maxAmount || isPending}>
          Run {direction === 'down' ? 'fill' : 'fillUp'}
        </button>
        <TxStatus status={tx.status} message={tx.message} />
      </form>
    </div>
  );
}

function LiquidateSection({ onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();

  const handleLiquidate = async (e) => {
    e.preventDefault();
    if (!contracts || !tokenId) return;
    const ok = await execute(async (setPending) => {
      // Read state to know roughly how much debt the liquidator will pay
      const state = await contracts.pool.getPositionState(tokenId);
      const debtToRepay = (state.debt + state.debtInterest) * 2n;
      setPending('Approving debt for full repayment...');
      await safeApprove(contracts.debt, contracts.addresses.pool, debtToRepay * 10n);
      setPending('Liquidating position...');
      const liqTx = await contracts.pool.liquidate(tokenId, GAS_OVERRIDE);
      await liqTx.wait();
      setSuccess(`Position #${tokenId} liquidated`);
    });
    if (ok) { setTokenId(''); onSuccess?.(); }
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Hard Liquidate</h3>
      <form onSubmit={handleLiquidate} className={formStyles.form}>
        <label className={formStyles.label}>Position Token ID</label>
        <input type="number" placeholder="e.g. 1" value={tokenId} onChange={(e) => setTokenId(e.target.value)} />
        <p className={formStyles.hint}>
          Liquidator pays full debt, receives full collateral (no loss deduction). Reverts if HF ≥ threshold.
        </p>
        <button type="submit" className={formStyles.submitBtn} disabled={!tokenId || isPending}>
          Liquidate
        </button>
        <TxStatus status={tx.status} message={tx.message} />
      </form>
    </div>
  );
}

function AaveIndexSection({ onSuccess }) {
  const { contracts } = useContracts();
  const [side, setSide] = useState('borrow');
  const [token, setToken] = useState('debt');
  const [multiplier, setMultiplier] = useState('1.05');
  const { tx, execute, setSuccess, isPending } = useTxState();

  const handleAdvance = async (e) => {
    e.preventDefault();
    if (!contracts || !multiplier) return;
    const ok = await execute(async (setPending) => {
      const tokenAddr = contracts.addresses[token];
      const isBorrow = side === 'borrow';
      const fn = isBorrow ? 'getReserveNormalizedVariableDebt' : 'getReserveNormalizedIncome';
      const current = await contracts.aave[fn](tokenAddr);
      const factor = parseUnits(multiplier, 18);
      const next = (BigInt(current) * BigInt(factor)) / (10n ** 18n);

      setPending('Advancing Aave index...');
      const tx = await contracts.aave.setIndex(tokenAddr, isBorrow, next, GAS_OVERRIDE);
      await tx.wait();
      setSuccess(`Index ${side} on ${token} × ${multiplier}`);
    });
    if (ok) onSuccess?.();
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Advance Aave Index (simulate interest)</h3>
      <form onSubmit={handleAdvance} className={formStyles.form}>
        <label className={formStyles.label}>Index type</label>
        <select value={side} onChange={(e) => setSide(e.target.value)}>
          <option value="borrow">Borrow (debt grows)</option>
          <option value="liquidity">Liquidity (collateral grows)</option>
        </select>
        <label className={formStyles.label}>Token</label>
        <select value={token} onChange={(e) => setToken(e.target.value)}>
          <option value="debt">Debt token</option>
          <option value="collateral">Collateral token</option>
        </select>
        <label className={formStyles.label}>Multiplier (e.g. 1.05 = +5%)</label>
        <input type="text" value={multiplier} onChange={(e) => setMultiplier(e.target.value)} />
        <button type="submit" className={formStyles.submitBtn} disabled={!multiplier || isPending}>
          Advance Index
        </button>
        <TxStatus status={tx.status} message={tx.message} />
      </form>
    </div>
  );
}

export default function AdminPanel({ onSuccess }) {
  const { contracts } = useContracts();
  // setPrice / setIndex only exist on the mock contracts. On a real deployment
  // (live TWAP oracle, real Aave) those calls would revert — hide the sections
  // entirely and keep only Fill/Liquidate which any user can perform.
  const showMockTools = contracts?.addresses?.oracleIsMock === true;

  return (
    <div className={styles.panel}>
      <h2 className={styles.title}>Tools</h2>
      {showMockTools && <OraclePriceSection onSuccess={onSuccess} />}
      <FillSection onSuccess={onSuccess} />
      <LiquidateSection onSuccess={onSuccess} />
      {showMockTools && <AaveIndexSection onSuccess={onSuccess} />}
    </div>
  );
}
