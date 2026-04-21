import { useCallback, useEffect, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { useContracts } from '../context/ContractContext';

async function loadPositionData(protocol, tokenId) {
  const [pos, health, realCollateral, available] = await Promise.all([
    protocol.getPosition(tokenId),
    protocol.getHealthFactor(tokenId),
    protocol.getRealCollateral(tokenId),
    protocol.getAvailableToBorrow(tokenId),
  ]);
  return {
    tokenId,
    collateralAmount: pos.collateralAmount,
    debtAmount: pos.debtAmount,
    tickLower: Number(pos.tickLower),
    tickUpper: Number(pos.tickUpper),
    collateralPerTick: pos.collateralPerTick,
    healthFactor: health,
    realCollateral,
    availableToBorrow: available,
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

      // Parallel ownerOf scan
      const owners = await Promise.all(
        ids.map((id) => contracts.positionNFT.ownerOf(id).catch(() => null))
      );
      const ownedIds = ids.filter(
        (id, idx) => owners[idx] && owners[idx].toLowerCase() === address.toLowerCase()
      );

      // Parallel position data fetch
      const owned = await Promise.all(
        ownedIds.map((id) => loadPositionData(contracts.protocol, id))
      );
      setPositions(owned);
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
