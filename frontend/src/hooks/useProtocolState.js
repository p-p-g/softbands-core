import { useCallback, useEffect, useState } from 'react';
import { useContracts } from '../context/ContractContext';

export function useProtocolState() {
  const { contracts } = useContracts();
  const [state, setState] = useState(null);

  const refresh = useCallback(async () => {
    if (!contracts) return;
    try {
      const s = await contracts.protocol.state();
      setState({
        currentTick: Number(s.currentTick),
        activeLiquidity: s.activeLiquidity,
        lastPrice: s.lastPrice,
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
