import styles from './TxStatus.module.css';

export default function TxStatus({ status, message }) {
  if (!status || status === 'idle') return null;

  const className = `${styles.toast} ${styles[status]}`;

  return (
    <div className={className}>
      {status === 'pending' && <span className={styles.spinner} />}
      <span>{message}</span>
    </div>
  );
}
