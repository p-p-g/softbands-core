import { useState } from 'react';
import MintForm from './MintForm';
import DepositForm from './DepositForm';
import BorrowForm from './BorrowForm';
import RepayForm from './RepayForm';
import RedeemForm from './RedeemForm';
import BurnButton from './BurnButton';
import styles from './ActionPanel.module.css';

const TABS = ['Mint', 'Deposit', 'Borrow', 'Repay', 'Redeem', 'Burn'];

export default function ActionPanel({ positions, onSuccess }) {
  const [activeTab, setActiveTab] = useState('Mint');

  return (
    <div className={styles.container}>
      <div className={styles.tabs}>
        {TABS.map((tab) => (
          <button
            key={tab}
            className={`${styles.tab} ${activeTab === tab ? styles.active : ''}`}
            onClick={() => setActiveTab(tab)}
          >
            {tab}
          </button>
        ))}
      </div>
      <div className={styles.content}>
        {activeTab === 'Mint' && <MintForm onSuccess={onSuccess} />}
        {activeTab === 'Deposit' && <DepositForm positions={positions} onSuccess={onSuccess} />}
        {activeTab === 'Borrow' && <BorrowForm positions={positions} onSuccess={onSuccess} />}
        {activeTab === 'Repay' && <RepayForm positions={positions} onSuccess={onSuccess} />}
        {activeTab === 'Redeem' && <RedeemForm positions={positions} onSuccess={onSuccess} />}
        {activeTab === 'Burn' && <BurnButton positions={positions} onSuccess={onSuccess} />}
      </div>
    </div>
  );
}
