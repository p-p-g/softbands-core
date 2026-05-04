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
        const pool = getPoolContract(deployedAddresses.pool, signer);
        const collateral = getERC20Contract(deployedAddresses.collateral, signer);
        const debt = getERC20Contract(deployedAddresses.debt, signer);

        // Read decimals from chain if not provided in deployedAddresses
        const colDecPromise = deployedAddresses.collateralDecimals != null
          ? Promise.resolve(deployedAddresses.collateralDecimals)
          : collateral.decimals();
        const debtDecPromise = deployedAddresses.debtDecimals != null
          ? Promise.resolve(deployedAddresses.debtDecimals)
          : debt.decimals();

        const [tickSpacing, collateralDecimals, debtDecimals, lockedLtvBps] = await Promise.all([
          pool.tickSpacing(),
          colDecPromise,
          debtDecPromise,
          pool.getEffectiveLtvCapBps(),
        ]);

        setContracts({
          pool,
          positionNFT: getPositionNFTContract(deployedAddresses.positionNFT, signer),
          collateral,
          debt,
          oracle: getOracleContract(deployedAddresses.oracle, signer),
          aave: getAaveContract(deployedAddresses.aave, signer),
          addresses: deployedAddresses,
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
