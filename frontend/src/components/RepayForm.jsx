import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtEther } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function RepayForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const [amount, setAmount] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);

  const handleRepay = async (e) => {
    e.preventDefault();
    if (!contracts || !tokenId || !amount) return;

    const ok = await execute(async (setPending) => {
      const weiAmount = parseEther(amount);

      setPending('Approving borrow token...');
      const approveTx = await contracts.borrowToken.approve(contracts.addresses.protocol, weiAmount);
      await approveTx.wait();

      setPending('Repaying...');
      const repayTx = await contracts.protocol.repay(tokenId, weiAmount, GAS_OVERRIDE);
      await repayTx.wait();
      setSuccess(`Repaid on Position #${tokenId}`);
    });

    if (ok) { setAmount(''); onSuccess?.(); }
  };

  return (
    <form onSubmit={handleRepay} className={styles.form}>
      <PositionSelect
        positions={positions} value={tokenId} onChange={setTokenId}
        labelFn={(p) => `debt: ${fmtEther(p.debtAmount)}`}
      />
      {selected && <p className={styles.hint}>Current debt: {fmtEther(selected.debtAmount)}</p>}
      <label className={styles.label}>Amount</label>
      <input type="text" placeholder="e.g. 500" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button type="submit" className={styles.submitBtn} disabled={!tokenId || !amount || isPending}>
        Repay
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
