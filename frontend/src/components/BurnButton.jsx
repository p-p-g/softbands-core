import { useState } from 'react';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function BurnButton({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);
  const canBurn = selected && selected.collateralAmount === 0n && selected.debtAmount === 0n;

  const handleBurn = async () => {
    if (!contracts || !tokenId) return;

    const ok = await execute(async (setPending) => {
      setPending('Burning position...');
      const burnTx = await contracts.protocol.burn(tokenId, GAS_OVERRIDE);
      await burnTx.wait();
      setSuccess(`Position #${tokenId} burned`);
    });

    if (ok) { setTokenId(''); onSuccess?.(); }
  };

  return (
    <div className={styles.form}>
      <PositionSelect positions={positions} value={tokenId} onChange={setTokenId} />
      {selected && !canBurn && (
        <p className={styles.hint} style={{ color: 'var(--yellow)' }}>
          Position must have 0 collateral and 0 debt to burn.
        </p>
      )}
      <button className={`${styles.submitBtn} ${styles.dangerBtn}`} onClick={handleBurn} disabled={!canBurn || isPending}>
        Burn Position
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </div>
  );
}
