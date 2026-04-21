import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useWallet } from './WalletContext';
import { getProtocolContract, getPositionNFTContract, getERC20Contract, getOracleContract } from '../utils/contracts';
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
        const protocol = getProtocolContract(deployedAddresses.protocol, signer);

        const [nftAddress, collateralAddr, borrowAddr] = await Promise.all([
          protocol.positionNFT(),
          protocol.COLLATERAL_TOKEN(),
          protocol.BORROW_TOKEN(),
        ]);

        setContracts({
          protocol,
          positionNFT: getPositionNFTContract(nftAddress, signer),
          collateralToken: getERC20Contract(collateralAddr, signer),
          borrowToken: getERC20Contract(borrowAddr, signer),
          oracle: getOracleContract(deployedAddresses.oracle, signer),
          addresses: {
            protocol: deployedAddresses.protocol,
            nft: nftAddress,
            collateral: collateralAddr,
            borrow: borrowAddr,
            oracle: deployedAddresses.oracle,
          },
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
