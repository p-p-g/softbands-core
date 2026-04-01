import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { useTxState } from '../hooks/useTxState';
import PositionSelect from './PositionSelect';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function DepositForm({ positions, onSuccess }) {
  const { contracts } = useContracts();
  const [tokenId, setTokenId] = useState('');
  const [amount, setAmount] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();

  const handleDeposit = async (e) => {
    e.preventDefault();
    if (!contracts || !tokenId || !amount) return;

    const ok = await execute(async (setPending) => {
      const weiAmount = parseEther(amount);

      setPending('Approving collateral...');
      const approveTx = await contracts.collateralToken.approve(contracts.addresses.protocol, weiAmount);
      await approveTx.wait();

      setPending('Depositing...');
      const depositTx = await contracts.protocol.deposit(tokenId, weiAmount, GAS_OVERRIDE);
      await depositTx.wait();
      setSuccess(`Deposited to Position #${tokenId}`);
    });

    if (ok) { setAmount(''); onSuccess?.(); }
  };

  return (
    <form onSubmit={handleDeposit} className={styles.form}>
      <PositionSelect positions={positions} value={tokenId} onChange={setTokenId} />
      <label className={styles.label}>Amount</label>
      <input type="text" placeholder="e.g. 5" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button type="submit" className={styles.submitBtn} disabled={!tokenId || !amount || isPending}>
        Deposit Collateral
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
