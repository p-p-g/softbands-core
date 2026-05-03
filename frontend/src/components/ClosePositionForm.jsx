import { useState } from 'react';
import { useContracts } from '../context/ContractContext';
import { safeApprove } from '../utils/contracts';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtUnits } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function ClosePositionForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);
  const debtDec = contracts?.debtDecimals;
  const colDec = contracts?.collateralDecimals;

  const handleClose = async () => {
    if (!contracts || !tokenId || !selected) return;

    const ok = await execute(async (setPending) => {
      const debtToRepay = (selected.debt + selected.debtInterest) * 2n; // buffer
      setPending('Approving debt token (for repay)...');
      await safeApprove(contracts.debt, contracts.addresses.pool, debtToRepay * 10n);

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
        labelFn={(p) => `debt: ${fmtUnits(p.debt + p.debtInterest, debtDec)}`}
      />
      {selected && (
        <div className={styles.hint}>
          <div>Collateral to receive: {fmtUnits(selected.collateral + selected.collateralInterest, colDec)}</div>
          <div>Debt to repay: {fmtUnits(selected.debt + selected.debtInterest, debtDec)}</div>
          <div>Loss to absorb: {fmtUnits(selected.accumulatedLoss, debtDec)}</div>
        </div>
      )}
      <button className={styles.submitBtn} onClick={handleClose} disabled={!tokenId || isPending}>
        Close Position
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </div>
  );
}
