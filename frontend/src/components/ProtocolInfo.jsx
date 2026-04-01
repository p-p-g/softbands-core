import { useContracts } from '../context/ContractContext';
import { useProtocolState } from '../hooks/useProtocolState';
import { fmtEther, shortAddr } from '../utils/format';
import styles from './ProtocolInfo.module.css';

export default function ProtocolInfo() {
  const { contracts } = useContracts();
  const { state } = useProtocolState();

  if (!contracts || !state) return null;

  return (
    <div className={styles.container}>
      <h2 className={styles.title}>Protocol State</h2>
      <div className={styles.grid}>
        <div className={styles.item}>
          <span className={styles.label}>Current Tick</span>
          <span className={styles.value}>{state.currentTick}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Active Liquidity</span>
          <span className={styles.value}>{fmtEther(state.activeLiquidity)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Last Price</span>
          <span className={styles.value}>{fmtEther(state.lastPrice)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Collateral Token</span>
          <span className={styles.value}>{shortAddr(contracts.addresses.collateral)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Borrow Token</span>
          <span className={styles.value}>{shortAddr(contracts.addresses.borrow)}</span>
        </div>
      </div>
    </div>
  );
}
