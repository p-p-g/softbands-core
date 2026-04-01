import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtEther } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function BorrowForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const [amount, setAmount] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);

  const handleBorrow = async (e) => {
    e.preventDefault();
    if (!contracts || !tokenId || !amount) return;

    const ok = await execute(async (setPending) => {
      setPending('Borrowing...');
      const borrowTx = await contracts.protocol.borrow(tokenId, parseEther(amount), GAS_OVERRIDE);
      await borrowTx.wait();
      setSuccess(`Borrowed from Position #${tokenId}`);
    });

    if (ok) { setAmount(''); onSuccess?.(); }
  };

  return (
    <form onSubmit={handleBorrow} className={styles.form}>
      <PositionSelect
        positions={positions} value={tokenId} onChange={setTokenId}
        labelFn={(p) => `available: ${fmtEther(p.availableToBorrow)}`}
      />
      {selected && <p className={styles.hint}>Available to borrow: {fmtEther(selected.availableToBorrow)}</p>}
      <label className={styles.label}>Amount</label>
      <input type="text" placeholder="e.g. 1000" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button type="submit" className={styles.submitBtn} disabled={!tokenId || !amount || isPending}>
        Borrow
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
