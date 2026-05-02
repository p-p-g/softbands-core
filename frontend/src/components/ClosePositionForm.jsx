import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtEther } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function ClosePositionForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);

  const handleClose = async () => {
    if (!contracts || !tokenId || !selected) return;

    const ok = await execute(async (setPending) => {
      setPending('Approving debt token (for repay)...');
      const approveTx = await contracts.debt.approve(contracts.addresses.pool, parseEther('1000000000'));
      await approveTx.wait();

      setPending('Closing position...');
      const closeTx = await contracts.pool.closePosition(tokenId, GAS_OVERRIDE);
      await closeTx.wait();
      setSuccess(`Position #${tokenId} closed`);
    });

    if (ok) { setTokenId(''); onSuccess?.(); }
  };

  return (
    <div className={styles.form}>
      <PositionSelect
        positions={positions} value={tokenId} onChange={setTokenId}
        labelFn={(p) => `debt: ${fmtEther(p.debt + p.debtInterest)}`}
      />
      {selected && (
        <div className={styles.hint}>
          <div>Collateral to receive: {fmtEther(selected.collateral + selected.collateralInterest)}</div>
          <div>Debt to repay: {fmtEther(selected.debt + selected.debtInterest)}</div>
          <div>Loss to absorb: {fmtEther(selected.accumulatedLoss)}</div>
        </div>
      )}
      <button className={styles.submitBtn} onClick={handleClose} disabled={!tokenId || isPending}>
        Close Position
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </div>
  );
}
