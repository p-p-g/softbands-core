import { useContracts } from '../context/ContractContext';
import { fmtEther, fmtPriceFromSqrt, shortAddr } from '../utils/format';
import styles from './ProtocolInfo.module.css';

export default function ProtocolInfo({ state }) {
  const { contracts } = useContracts();

  if (!contracts || !state) return null;

  return (
    <div className={styles.container}>
      <h2 className={styles.title}>Protocol State</h2>
      <div className={styles.grid}>
        <div className={styles.item}>
          <span className={styles.label}>Cursor Tick</span>
          <span className={styles.value}>{state.currentTick}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Cursor Price</span>
          <span className={styles.value}>{fmtPriceFromSqrt(state.sqrtPriceX96)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Active Liquidity</span>
          <span className={styles.value}>{fmtEther(state.liquidity)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Oracle: Collateral</span>
          <span className={styles.value}>${fmtEther(state.colPrice)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Oracle: Debt</span>
          <span className={styles.value}>${fmtEther(state.debtPrice)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Tick Spacing</span>
          <span className={styles.value}>{contracts.tickSpacing}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Locked LTV</span>
          <span className={styles.value}>{(contracts.lockedLtvBps / 100).toFixed(2)}%</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Collateral Token</span>
          <span className={styles.value}>{shortAddr(contracts.addresses.collateral)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Debt Token</span>
          <span className={styles.value}>{shortAddr(contracts.addresses.debt)}</span>
        </div>
      </div>
    </div>
  );
}
