import { useWallet } from '../context/WalletContext';
import { shortAddr } from '../utils/format';
import styles from './ConnectWallet.module.css';

export default function ConnectWallet() {
  const { address, isCorrectChain, chainId, connect, disconnect } = useWallet();

  if (!address) {
    return (
      <button className={styles.connectBtn} onClick={connect}>
        Connect MetaMask
      </button>
    );
  }

  return (
    <div className={styles.wallet}>
      {!isCorrectChain && (
        <span className={styles.warning}>Wrong network (chain {chainId}). Switch to Hardhat (31337)</span>
      )}
      <span className={styles.address}>{shortAddr(address)}</span>
      <button className={styles.disconnectBtn} onClick={disconnect}>
        Disconnect
      </button>
    </div>
  );
}
