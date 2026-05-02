import { useCallback, useEffect, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { useContracts } from '../context/ContractContext';

async function loadPositionData(pool, tokenId) {
  const [pos, state, hf, loss] = await Promise.all([
    pool.getPosition(tokenId),
    pool.getPositionState(tokenId),
    pool.getHealthFactor(tokenId),
    pool.getPositionLoss(tokenId),
  ]);
  return {
    tokenId,
    tickLower: Number(pos.tickLower),
    tickUpper: Number(pos.tickUpper),
    liquidity: pos.liquidity,
    debtAmount: pos.debtAmount,
    lossOwed: pos.lossOwed,
    collateral: state.collateral,
    debt: state.debt,
    accumulatedLoss: state.accumulatedLoss,
    collateralInterest: state.collateralInterest,
    debtInterest: state.debtInterest,
    healthFactor: hf,
    totalLoss: loss,
  };
}

export function usePositions() {
  const { address } = useWallet();
  const { contracts } = useContracts();
  const [positions, setPositions] = useState([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!contracts || !address) {
      setPositions([]);
      return;
    }
    setLoading(true);
    try {
      const nextId = Number(await contracts.positionNFT.nextTokenId());
      const ids = Array.from({ length: nextId - 1 }, (_, i) => i + 1);

      const owners = await Promise.all(
        ids.map((id) => contracts.positionNFT.ownerOf(id).catch(() => null))
      );
      const ownedIds = ids.filter(
        (id, idx) => owners[idx] && owners[idx].toLowerCase() === address.toLowerCase()
      );

      const owned = await Promise.all(
        ownedIds.map((id) => loadPositionData(contracts.pool, id))
      );
      // Filter out closed positions (liquidity == 0)
      setPositions(owned.filter((p) => p.liquidity > 0n));
    } catch (err) {
      console.error('Error loading positions:', err);
    }
    setLoading(false);
  }, [contracts, address]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { positions, loading, refresh };
}
