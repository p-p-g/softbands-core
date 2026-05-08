import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useWallet } from './WalletContext';
import {
  getPoolContract,
  getPositionNFTContract,
  getERC20Contract,
  getOracleContract,
  getAaveContract,
} from '../utils/contracts';
import deployedAddresses from '../utils/deployedAddresses.json';

const ContractContext = createContext(null);

// Read ?CONTRACT_OVERLOAD=0x… from the URL. If present and well-formed, the entire
// frontend re-derives every other address from this pool (positionNFT, oracle, aave,
// collateral, debt) — overriding deployedAddresses.json without touching the file.
function readPoolOverride() {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const v = params.get('CONTRACT_OVERLOAD') || params.get('CONTRACT_OVERRIDE');
  if (!v) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) {
    console.warn('CONTRACT_OVERLOAD ignored (not a valid 0x address):', v);
    return null;
  }
  return v;
}

export function ContractProvider({ children }) {
  const { signer } = useWallet();
  const [contracts, setContracts] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!signer) {
      setContracts(null);
      setLoading(false);
      return;
    }

    async function init() {
      try {
        const overridePool = readPoolOverride();
        let addrs = deployedAddresses;
        if (overridePool && overridePool.toLowerCase() !== deployedAddresses.pool.toLowerCase()) {
          // Probe the override pool for everything else it depends on.
          const probePool = getPoolContract(overridePool, signer);
          const [positionNFT, oracle, aave, collateralAddr, debtAddr] = await Promise.all([
            probePool.positionNFT(),
            probePool.oracle(),
            probePool.aavePool(),
            probePool.collateralToken(),
            probePool.debtToken(),
          ]);
          addrs = {
            ...deployedAddresses,
            pool: overridePool,
            positionNFT,
            oracle,
            aave,
            collateral: collateralAddr,
            debt: debtAddr,
            // decimals re-read on-chain below; clear stale hint values so we don't trust them.
            collateralDecimals: null,
            debtDecimals: null,
          };
          console.info('[CONTRACT_OVERLOAD] using pool', overridePool, addrs);
        }

        const pool = getPoolContract(addrs.pool, signer);
        const collateral = getERC20Contract(addrs.collateral, signer);
        const debt = getERC20Contract(addrs.debt, signer);

        // Read decimals from chain if not provided in addrs
        const colDecPromise = addrs.collateralDecimals != null
          ? Promise.resolve(addrs.collateralDecimals)
          : collateral.decimals();
        const debtDecPromise = addrs.debtDecimals != null
          ? Promise.resolve(addrs.debtDecimals)
          : debt.decimals();

        const [tickSpacing, collateralDecimals, debtDecimals, lockedLtvBps] = await Promise.all([
          pool.tickSpacing(),
          colDecPromise,
          debtDecPromise,
          pool.getEffectiveLtvCapBps(),
        ]);

        setContracts({
          pool,
          positionNFT: getPositionNFTContract(addrs.positionNFT, signer),
          collateral,
          debt,
          oracle: getOracleContract(addrs.oracle, signer),
          aave: getAaveContract(addrs.aave, signer),
          addresses: addrs,
          tickSpacing: Number(tickSpacing),
          collateralDecimals: Number(collateralDecimals),
          debtDecimals: Number(debtDecimals),
          lockedLtvBps: Number(lockedLtvBps),
        });
      } catch (err) {
        console.error('Contract init error:', err);
      }
      setLoading(false);
    }

    init();
  }, [signer]);

  const value = useMemo(() => ({ contracts, loading }), [contracts, loading]);

  return (
    <ContractContext.Provider value={value}>
      {children}
    </ContractContext.Provider>
  );
}

export function useContracts() {
  const ctx = useContext(ContractContext);
  if (!ctx) throw new Error('useContracts must be inside ContractProvider');
  return ctx;
}
