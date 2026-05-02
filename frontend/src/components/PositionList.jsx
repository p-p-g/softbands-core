import PositionCard from './PositionCard';
import styles from './PositionList.module.css';

export default function PositionList({ positions, loading }) {
  if (loading) {
    return <div className={styles.container}><p className={styles.empty}>Loading positions...</p></div>;
  }

  return (
    <div className={styles.container}>
      <h2 className={styles.title}>Your Positions</h2>
      {positions.length === 0 ? (
        <p className={styles.empty}>No positions found. Create one using Open.</p>
      ) : (
        <div className={styles.grid}>
          {positions.map((pos) => (
            <PositionCard key={pos.tokenId} position={pos} />
          ))}
        </div>
      )}
    </div>
  );
}
