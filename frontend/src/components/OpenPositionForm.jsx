import { useEffect, useMemo, useState } from 'react';
import { parseEther } from 'ethers';
import { useContracts } from '../context/ContractContext';
import { useProtocolState } from '../hooks/useProtocolState';
import { GAS_OVERRIDE } from '../utils/constants';
import {
  defaultOpenRange,
  liquidityFromDebt,
  collateralFromLiquidity,
  debtFromLiquidity,
} from '../utils/tickMath';
import { fmtEther, fmtTickPrice } from '../utils/format';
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
    if (!tickLower || !tickUpper || !debt || !state) return null;
    try {
      const debtWei = parseEther(debt);
      const tl = Number(tickLower);
      const tu = Number(tickUpper);
      if (tl >= tu) return { error: 'Tick lower must be < tick upper' };
      const L = liquidityFromDebt(debtWei, tl, tu);
      if (L === 0n) return { error: 'Cannot compute liquidity for this range' };
      const actualDebt = debtFromLiquidity(L, tl, tu);
      const collateral = collateralFromLiquidity(L, tl, tu, state.currentTick);
      // USD values (prices are 1e18-scaled; amounts are 1e18-scaled tokens)
      const ONE = 10n ** 18n;
      const debtUsd = (actualDebt * BigInt(state.debtPrice)) / ONE;
      const colUsd = (collateral * BigInt(state.colPrice)) / ONE;
      return { L, actualDebt, collateral, debtUsd, colUsd };
    } catch (e) {
      return { error: e.message };
    }
  }, [tickLower, tickUpper, debt, state]);

  const handleOpen = async (e) => {
    e.preventDefault();
    if (!contracts || !preview || preview.error || !preview.L) return;

    const ok = await execute(async (setPending) => {
      setPending('Approving collateral...');
      const approveTx = await contracts.collateral.approve(contracts.addresses.pool, parseEther('1000000000'));
      await approveTx.wait();

      setPending('Opening position...');
      const openTx = await contracts.pool.openPosition(
        Number(tickLower),
        Number(tickUpper),
        preview.L,
        GAS_OVERRIDE
      );
      const receipt = await openTx.wait();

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
          <div>Debt borrowed: {fmtEther(preview.actualDebt)} (≈ ${fmtEther(preview.debtUsd)})</div>
          <div>Collateral required: {fmtEther(preview.collateral)} (≈ ${fmtEther(preview.colUsd)})</div>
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
