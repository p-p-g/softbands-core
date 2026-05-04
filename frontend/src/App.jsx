import { WalletProvider, useWallet } from './context/WalletContext';
import { ContractProvider, useContracts } from './context/ContractContext';
import ConnectWallet from './components/ConnectWallet';
import ProtocolInfo from './components/ProtocolInfo';
import PositionList from './components/PositionList';
import ActionPanel from './components/ActionPanel';
import AdminPanel from './components/AdminPanel';
import { usePositions } from './hooks/usePositions';
import { useProtocolState } from './hooks/useProtocolState';
import { useCallback } from 'react';
import styles from './App.module.css';

function Dashboard() {
  const { address, isCorrectChain } = useWallet();
  const { contracts, loading: contractsLoading } = useContracts();
  const { positions, loading: positionsLoading, refresh: refreshPositions } = usePositions();
  const { state: protocolState, refresh: refreshProtocol } = useProtocolState();

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshPositions(), refreshProtocol()]);
  }, [refreshPositions, refreshProtocol]);

  if (!address) {
    return (
      <div className={styles.placeholder}>
        <h2>Connect your wallet to get started</h2>
        <p>Use MetaMask to connect to the Hardhat local network</p>
      </div>
    );
  }

  if (!isCorrectChain) {
    return (
      <div className={styles.placeholder}>
        <h2>Wrong Network</h2>
        <p>Switch MetaMask to Hardhat localhost (chain ID 31337) or Arbitrum One (chain ID 42161).</p>
      </div>
    );
  }

  if (contractsLoading) {
    return <div className={styles.placeholder}><p>Loading contracts...</p></div>;
  }

  if (!contracts) {
    return (
      <div className={styles.placeholder}>
        <h2>Error</h2>
        <p>Could not load contracts. Make sure you deployed them and the addresses are correct.</p>
      </div>
    );
  }

  return (
    <>
      <ProtocolInfo state={protocolState} />
      <PositionList positions={positions} loading={positionsLoading} />
      <ActionPanel positions={positions} onSuccess={refreshAll} />
      <AdminPanel positions={positions} onSuccess={refreshAll} />
    </>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <ContractProvider>
        <div className={styles.app}>
          <header className={styles.header}>
            <h1 className={styles.logo}>SoftBands</h1>
            <span className={styles.subtitle}>Pool</span>
            <div className={styles.spacer} />
            <ConnectWallet />
          </header>
          <main className={styles.main}>
            <Dashboard />
          </main>
        </div>
      </ContractProvider>
    </WalletProvider>
  );
}
