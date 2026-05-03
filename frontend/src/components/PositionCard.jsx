import { useContracts } from '../context/ContractContext';
import { fmtUnits, fmtHealthX18, healthColorX18, fmtTickPrice } from '../utils/format';
import styles from './PositionCard.module.css';

export default function PositionCard({ position }) {
  const { contracts } = useContracts();
  const colDec = contracts?.collateralDecimals;
  const debtDec = contracts?.debtDecimals;
  const {
    tokenId, tickLower, tickUpper, liquidity,
    collateral, debt, accumulatedLoss,
    collateralInterest, debtInterest,
    healthFactor,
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
          <span className={styles.value}>{liquidity.toString()}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Collateral</span>
          <span className={styles.value}>{fmtUnits(collateral, colDec)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Debt</span>
          <span className={styles.value}>{fmtUnits(debt, debtDec)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Collateral interest</span>
          <span className={styles.value}>{fmtUnits(collateralInterest, colDec)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Debt interest</span>
          <span className={styles.value}>{fmtUnits(debtInterest, debtDec)}</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.label}>Accumulated loss</span>
          <span className={styles.value}>{fmtUnits(accumulatedLoss, debtDec)}</span>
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
