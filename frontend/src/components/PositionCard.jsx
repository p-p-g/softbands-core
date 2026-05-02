import { fmtEther, fmtHealthX18, healthColorX18, fmtTickPrice } from '../utils/format';
import styles from './PositionCard.module.css';

export default function PositionCard({ position }) {
  const {
    tokenId, tickLower, tickUpper, liquidity,
    collateral, debt, accumulatedLoss,
    collateralInterest, debtInterest,
    healthFactor, totalLoss,
  } = position;

  const hColor = healthColorX18(healthFactor);
  const max = (1n << 250n);
  const isInf = BigInt(healthFactor) >= max;
  const healthPct = isInf ? 100 : Math.min(Number(healthFactor) / 1e18 * 50, 100);

  return (
    <div className={styles.card}>
      <div className={styles.header}>
        <span className={styles.tokenId}>Position #{tokenId}</span>
        <span className={styles.health} style={{ color: hColor }}>
          {fmtHealthX18(healthFactor)}
        </span>
      </div>

      <div className={styles.healthBar}>
        <div className={styles.healthFill} style={{ width: `${healthPct}%`, background: hColor }} />
      </div>

      <div className={styles.stats}>
        <div className={styles.stat}>
          <span className={styles.label}>Liquidity (L)</span>
          <span className={styles.value}>{fmtEther(liquidity)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Collateral</span>
          <span className={styles.value}>{fmtEther(collateral)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Debt</span>
          <span className={styles.value}>{fmtEther(debt)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Collateral interest</span>
          <span className={styles.value}>{fmtEther(collateralInterest)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Debt interest</span>
          <span className={styles.value}>{fmtEther(debtInterest)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Accumulated loss</span>
          <span className={styles.value}>{fmtEther(accumulatedLoss)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Tick range</span>
          <span className={styles.value}>{tickLower} → {tickUpper}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Price range</span>
          <span className={styles.value}>{fmtTickPrice(tickLower)} → {fmtTickPrice(tickUpper)}</span>
        </div>
      </div>
    </div>
  );
}
