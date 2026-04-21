import { useCallback, useEffect, useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtEther, shortAddr } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import TxStatus from './TxStatus';
import styles from './AdminPanel.module.css';
import formStyles from './ActionPanel.module.css';

const TOKENS = [
  { key: 'collateral', label: 'Token A (Collateral)' },
  { key: 'borrow', label: 'Token B (Borrow)' },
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
    } catch {
      setCurrentPrice(null);
    }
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

    if (ok) {
      setNewPrice('');
      await fetchPrice();
      onSuccess?.();
    }
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Oracle Price</h3>
      <form onSubmit={handleSetPrice} className={formStyles.form}>
        <label className={formStyles.label}>Token</label>
        <select value={selectedToken} onChange={(e) => setSelectedToken(e.target.value)}>
          {TOKENS.map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </select>

        {tokenAddress && (
          <p className={formStyles.hint}>
            Address: {shortAddr(tokenAddress)}
            {currentPrice != null && ` | Current price: $${fmtEther(currentPrice)}`}
          </p>
        )}

        <label className={formStyles.label}>New Price (USD)</label>
        <input type="text" placeholder="e.g. 2000" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} />

        <button type="submit" className={formStyles.submitBtn} disabled={!newPrice || isPending}>
          Set Price
        </button>
        <TxStatus status={tx.status} message={tx.message} />
      </form>
    </div>
  );
}

function RebalanceSection({ onSuccess }) {
  const { contracts } = useContracts();
  const { tx, execute, setSuccess, isPending } = useTxState();

  const handleRebalance = async () => {
    if (!contracts) return;

    const ok = await execute(async (setPending) => {
      setPending('Running rebalance...');
      const tx = await contracts.protocol.rebalance(GAS_OVERRIDE);
      await tx.wait();
      setSuccess('Rebalance complete');
    });

    if (ok) onSuccess?.();
  };

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Rebalance</h3>
      <p className={formStyles.hint}>
        Trigger protocol rebalance based on current oracle prices.
      </p>
      <button className={formStyles.submitBtn} onClick={handleRebalance} disabled={isPending} style={{ maxWidth: 400 }}>
        Run Rebalance
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </div>
  );
}

export default function AdminPanel({ onSuccess }) {
  return (
    <div className={styles.panel}>
      <h2 className={styles.title}>Admin Panel</h2>
      <OraclePriceSection onSuccess={onSuccess} />
      <RebalanceSection onSuccess={onSuccess} />
    </div>
  );
}
