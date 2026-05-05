import { useEffect, useMemo, useState } from 'react';
import { parseUnits } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { safeApprove, sendTx } from '../utils/contracts';
import { useProtocolState } from '../hooks/useProtocolState';
import {
  defaultOpenRange,
  liquidityFromDebt,
  collateralFromLiquidity,
  debtFromLiquidity,
} from '../utils/tickMath';
import { fmtUnits, fmtEther, fmtTickPrice, rawToUsdScaled } from '../utils/format';
import { useTxState } from '../hooks/useTxState';
import TxStatus from './TxStatus';
import styles from './ActionPanel.module.css';

export default function OpenPositionForm({ onSuccess }) {
  const { contracts } = useContracts();
  const { state } = useProtocolState();
  const [tickLower, setTickLower] = useState('');
  const [tickUpper, setTickUpper] = useState('');
  const [debt, setDebt] = useState('1000');
  const { tx, execute, setSuccess, isPending } = useTxState();

  useEffect(() => {
    if (state && contracts && tickLower === '' && tickUpper === '') {
      const { tickLower: tl, tickUpper: tu } = defaultOpenRange(state.currentTick, contracts.tickSpacing);
      setTickLower(String(tl));
      setTickUpper(String(tu));
    }
  }, [state, contracts, tickLower, tickUpper]);

  const preview = useMemo(() => {
    if (!tickLower || !tickUpper || !debt || !state || !contracts) return null;
    try {
      const debtRaw = parseUnits(debt, contracts.debtDecimals);
      const tl = Number(tickLower);
      const tu = Number(tickUpper);
      const spacing = contracts.tickSpacing;
      if (tl >= tu) return { error: 'Tick lower must be < tick upper' };
      if (tl % spacing !== 0) return { error: `Tick lower must be a multiple of ${spacing}` };
      if (tu % spacing !== 0) return { error: `Tick upper must be a multiple of ${spacing}` };
      const L = liquidityFromDebt(debtRaw, tl, tu);
      if (L === 0n) return { error: 'Cannot compute liquidity for this range' };
      // Position must be opened with cursor ≥ tickUpper (matches the on-chain require).
      if (state.currentTick < tu) {
        return { error: 'Pick a tick range below the current cursor.' };
      }
      const actualDebt = debtFromLiquidity(L, tl, tu);
      const colV3 = collateralFromLiquidity(L, tl, tu, state.currentTick);
      // Borrower's deposit is inflated by 1/lockedLtv so the position lands at lockedLtv on Aave.
      const collateral = (colV3 * 10000n) / BigInt(contracts.lockedLtvBps);
      const debtUsd = rawToUsdScaled(actualDebt, state.debtPrice, contracts.debtDecimals);
      const colUsd = rawToUsdScaled(collateral, state.colPrice, contracts.collateralDecimals);
      return { L, actualDebt, collateral, debtUsd, colUsd };
    } catch (e) {
      return { error: e.message };
    }
  }, [tickLower, tickUpper, debt, state, contracts]);

  const handleOpen = async (e) => {
    e.preventDefault();
    if (!contracts || !preview || preview.error || !preview.L) return;

    const ok = await execute(async (setPending) => {
      setPending('Approving collateral...');
      // Approve a finite, generous amount instead of MaxUint256
      const approveAmount = preview.collateral * 1000n;
      await safeApprove(contracts.collateral, contracts.addresses.pool, approveAmount);

      setPending('Opening position...');
      const receipt = await sendTx(contracts.pool, 'openPosition', [
        Number(tickLower),
        Number(tickUpper),
        preview.L,
      ]);

      const event = receipt.logs.find((log) => {
        try {
          const parsed = contracts.pool.interface.parseLog(log);
          return parsed?.name === 'PositionOpened';
        } catch { return false; }
      });
      const tokenId = event ? contracts.pool.interface.parseLog(event).args.tokenId : '?';
      setSuccess(`Position #${tokenId} opened`);
    });

    if (ok) onSuccess?.();
  };

  const submitDisabled = !preview || preview.error || isPending;

  return (
    <form onSubmit={handleOpen} className={styles.form}>
      <label className={styles.label}>Tick Lower</label>
      <input type="number" value={tickLower} onChange={(e) => setTickLower(e.target.value)} />
      {tickLower && <p className={styles.hint}>Price ≈ {fmtTickPrice(tickLower)}</p>}

      <label className={styles.label}>Tick Upper</label>
      <input type="number" value={tickUpper} onChange={(e) => setTickUpper(e.target.value)} />
      {tickUpper && <p className={styles.hint}>Price ≈ {fmtTickPrice(tickUpper)}</p>}

      <label className={styles.label}>Debt to Borrow</label>
      <input type="text" placeholder="e.g. 1000" value={debt} onChange={(e) => setDebt(e.target.value)} />

      {preview && preview.error && (
        <p className={styles.hint} style={{ color: 'var(--yellow)' }}>{preview.error}</p>
      )}
      {preview && !preview.error && (
        <div className={styles.hint}>
          <div>Debt borrowed: {fmtUnits(preview.actualDebt, contracts.debtDecimals)} (≈ ${fmtEther(preview.debtUsd)})</div>
          <div>Collateral required: {fmtUnits(preview.collateral, contracts.collateralDecimals)} (≈ ${fmtEther(preview.colUsd)})</div>
        </div>
      )}

      <p className={styles.hint}>
        {contracts && state && `Current tick: ${state.currentTick} | Tick spacing: ${contracts.tickSpacing}`}
      </p>

      <button type="submit" className={styles.submitBtn} disabled={submitDisabled}>
        Open Position
      </button>
      <TxStatus status={tx.status} message={tx.message} />
    </form>
  );
}
