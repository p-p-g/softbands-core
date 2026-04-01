import { useMemo } from 'react';
import styles from './ActionPanel.module.css';

export default function PositionSelect({ positions, value, onChange, labelFn }) {
  const selected = useMemo(
    () => positions.find((p) => p.tokenId === Number(value)),
    [positions, value]
  );

  return (
    <>
      <label className={styles.label}>Position</label>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select position...</option>
        {positions.map((p) => (
          <option key={p.tokenId} value={p.tokenId}>
            #{p.tokenId}{labelFn ? ` — ${labelFn(p)}` : ''}
          </option>
        ))}
      </select>
      {selected && selected._hint && (
        <p className={styles.hint}>{selected._hint}</p>
      )}
    </>
  );
}

PositionSelect.useSelected = function useSelected(positions, tokenId) {
  return useMemo(
    () => positions.find((p) => p.tokenId === Number(tokenId)) || null,
    [positions, tokenId]
  );
};
