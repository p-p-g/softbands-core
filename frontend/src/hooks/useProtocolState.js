import { useCallback, useEffect, useState } from 'react';
import { useContracts } from '../context/ContractContext';

export function useProtocolState() {
  const { contracts } = useContracts();
  const [state, setState] = useState(null);

  const refresh = useCallback(async () => {
    if (!contracts) return;
    try {
      const [slot0, liquidity, lossGrowthGlobal, colPrice, debtPrice] = await Promise.all([
        contracts.pool.slot0(),
        contracts.pool.liquidity(),
        contracts.pool.lossGrowthGlobalX128(),
        contracts.oracle.getPrice(contracts.addresses.collateral).catch(() => 0n),
        contracts.oracle.getPrice(contracts.addresses.debt).catch(() => 0n),
      ]);
      setState({
        sqrtPriceX96: slot0.sqrtPriceX96,
        currentTick: Number(slot0.tick),
        unlocked: slot0.unlocked,
        liquidity,
        lossGrowthGlobal,
        colPrice,
        debtPrice,
      });
    } catch (err) {
      console.error('Error loading protocol state:', err);
    }
  }, [contracts]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { state, refresh };
}
