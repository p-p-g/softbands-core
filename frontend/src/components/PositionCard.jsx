import { fmtEther, fmtHealth, healthColor } from '../utils/format';
import styles from './PositionCard.module.css';

export default function PositionCard({ position }) {
  const { tokenId, collateralAmount, debtAmount, tickLower, tickUpper, healthFactor, realCollateral, availableToBorrow } = position;

  const hColor = healthColor(healthFactor);
  const healthPct = Math.min(Number(healthFactor) / 100, 100);

  return (
    <div className={styles.card}>
      <div className={styles.header}>
        <span className={styles.tokenId}>Position #{tokenId}</span>
        <span className={styles.health} style={{ color: hColor }}>
          {fmtHealth(healthFactor)}
        </span>
      </div>

      <div className={styles.healthBar}>
        <div
          className={styles.healthFill}
          style={{ width: `${healthPct}%`, background: hColor }}
        />
      </div>

      <div className={styles.stats}>
        <div className={styles.stat}>
          <span className={styles.label}>Collateral</span>
          <span className={styles.value}>{fmtEther(collateralAmount)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Real Collateral</span>
          <span className={styles.value}>{fmtEther(realCollateral)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Debt</span>
          <span className={styles.value}>{fmtEther(debtAmount)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Available to Borrow</span>
          <span className={styles.value}>{fmtEther(availableToBorrow)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Tick Range</span>
          <span className={styles.value}>{tickLower} → {tickUpper}</span>
        </div>
      </div>
    </div>
  );
}
