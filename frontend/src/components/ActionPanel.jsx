import { useState } from 'react';
import OpenPositionForm from './OpenPositionForm';
import ClosePositionForm from './ClosePositionForm';
import styles from './ActionPanel.module.css';

const TABS = ['Open', 'Close'];

export default function ActionPanel({ positions, onSuccess }) {
  const [activeTab, setActiveTab] = useState('Open');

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
        {activeTab === 'Open' && <OpenPositionForm onSuccess={onSuccess} />}
        {activeTab === 'Close' && <ClosePositionForm positions={positions} onSuccess={onSuccess} />}
      </div>
    </div>
  );
}
