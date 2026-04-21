import { Contract } from 'ethers';
import TickLendingArtifact from '../abi/TickLendingProtocol.json';
import PositionNFTArtifact from '../abi/PositionNFT.json';
import MockERC20Artifact from '../abi/MockERC20.json';
import SimpleOracleArtifact from '../abi/SimpleOracle.json';

export function getProtocolContract(address, signerOrProvider) {
  return new Contract(address, TickLendingArtifact.abi, signerOrProvider);
}

export function getPositionNFTContract(address, signerOrProvider) {
  return new Contract(address, PositionNFTArtifact.abi, signerOrProvider);
}

export function getERC20Contract(address, signerOrProvider) {
  return new Contract(address, MockERC20Artifact.abi, signerOrProvider);
}

export function getOracleContract(address, signerOrProvider) {
  return new Contract(address, SimpleOracleArtifact.abi, signerOrProvider);
}
