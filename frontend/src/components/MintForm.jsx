import { useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { GAS_OVERRIDE } from '../utils/constants';
import { useTxState } from '../hooks/useTxState';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function MintForm({ onSuccess }) {
  const { contracts } = useContracts();
  const [amount, setAmount] = useState('');
  const { tx, execute, setSuccess, isPending } = useTxState();

  const handleMint = async (e) => {
    e.preventDefault();
    if (!contracts || !amount) return;

    const ok = await execute(async (setPending) => {
      const weiAmount = parseEther(amount);

      setPending('Approving collateral token...');
      const approveTx = await contracts.collateralToken.approve(contracts.addresses.protocol, weiAmount);
      await approveTx.wait();

      setPending('Minting position...');
      const mintTx = await contracts.protocol.mint(weiAmount, GAS_OVERRIDE);
      const receipt = await mintTx.wait();

      const event = receipt.logs.find((log) => {
        try {
          const parsed = contracts.protocol.interface.parseLog(log);
          return parsed?.name === 'PositionCreated';
        } catch { return false; }
      });

      const tokenId = event
        ? contracts.protocol.interface.parseLog(event).args.tokenId
        : '?';

      setSuccess(`Position #${tokenId} created!`);
    });

    if (ok) {
      setAmount('');
      onSuccess?.();
    }
  };

  return (
    <form onSubmit={handleMint} className={styles.form}>
      <label className={styles.label}>Collateral Amount</label>
      <input type="text" placeholder="e.g. 10" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button type="submit" className={styles.submitBtn} disabled={!amount || isPending}>
        Mint Position
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
