import { useContracts } from '../context/ContractContext';
import { fmtEther, fmtPriceFromSqrt, shortAddr } from '../utils/format';
import styles from './ProtocolInfo.module.css';

// Render an address as a short clickable Arbiscan link on mainnet, plain text on local fork.
function AddrLink({ addr, isMainnet }) {
  if (!addr) return null;
  if (!isMainnet) return <>{shortAddr(addr)}</>;
  return (
    <a href={`https://arbiscan.io/address/${addr}#code`} target="_blank" rel="noreferrer">
      {shortAddr(addr)} ↗
    </a>
  );
}

export default function ProtocolInfo({ state }) {
  const { contracts } = useContracts();

  if (!contracts || !state) return null;

  // oracleIsMock=false implies real chain (we only mock on local forks).
  const isMainnet = contracts.addresses.oracleIsMock === false;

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
          <span className={styles.label}>Collateral token price</span>
          <span className={styles.value}>${fmtEther(state.colPrice)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Debt token price</span>
          <span className={styles.value}>${fmtEther(state.debtPrice)}</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>LTV</span>
          <span className={styles.value}>{(contracts.lockedLtvBps / 100).toFixed(2)}%</span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Pool</span>
          <span className={styles.value}>
            <AddrLink addr={contracts.addresses.pool} isMainnet={isMainnet} />
          </span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Collateral Token</span>
          <span className={styles.value}>
            <AddrLink addr={contracts.addresses.collateral} isMainnet={isMainnet} />
          </span>
        </div>
        <div className={styles.item}>
          <span className={styles.label}>Debt Token</span>
          <span className={styles.value}>
            <AddrLink addr={contracts.addresses.debt} isMainnet={isMainnet} />
          </span>
        </div>
      </div>
    </div>
  );
}
