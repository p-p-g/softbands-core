import { Contract } from 'ethers';
import SoftbandsPoolArtifact from '../abi/SoftbandsPool.json';
import PositionNFTArtifact from '../abi/PositionNFT.json';
import MockERC20Artifact from '../abi/MockERC20.json';
import MockOracleArtifact from '../abi/MockOracle.json';
import MockAavePoolArtifact from '../abi/MockAavePool.json';

export function getPoolContract(address, signerOrProvider) {
  return new Contract(address, SoftbandsPoolArtifact.abi, signerOrProvider);
}

export function getPositionNFTContract(address, signerOrProvider) {
  return new Contract(address, PositionNFTArtifact.abi, signerOrProvider);
}

export function getERC20Contract(address, signerOrProvider) {
  return new Contract(address, MockERC20Artifact.abi, signerOrProvider);
}

export function getOracleContract(address, signerOrProvider) {
  return new Contract(address, MockOracleArtifact.abi, signerOrProvider);
}

export function getAaveContract(address, signerOrProvider) {
  return new Contract(address, MockAavePoolArtifact.abi, signerOrProvider);
}
