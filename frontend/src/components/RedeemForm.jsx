import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { fmtEther } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function RedeemForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const [amount, setAmount] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();
  const selected = PositionSelect.useSelected(positions, tokenId);

  const handleRedeem = async (e) => {
    e.preventDefault();
    if (!contracts || !tokenId || !amount) return;

    const ok = await execute(async (setPending) => {
      setPending('Redeeming collateral...');
      const redeemTx = await contracts.protocol.redeem(tokenId, parseEther(amount), GAS_OVERRIDE);
      await redeemTx.wait();
      setSuccess(`Redeemed from Position #${tokenId}`);
    });

    if (ok) { setAmount(''); onSuccess?.(); }
  };

  return (
    <form onSubmit={handleRedeem} className={styles.form}>
      <PositionSelect
        positions={positions} value={tokenId} onChange={setTokenId}
        labelFn={(p) => `collateral: ${fmtEther(p.realCollateral)}`}
      />
      {selected && <p className={styles.hint}>Real collateral: {fmtEther(selected.realCollateral)}</p>}
      <label className={styles.label}>Amount</label>
      <input type="text" placeholder="e.g. 2" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button type="submit" className={styles.submitBtn} disabled={!tokenId || !amount || isPending}>
        Redeem
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
