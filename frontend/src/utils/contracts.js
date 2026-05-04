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

// Send a state-changing contract call without going through ethers v6's
// `Contract.method(...)` wrapper, which builds a TransactionResponse from
// `eth_getTransactionByHash` and strict-parses every numeric field as BigInt.
// MetaMask on Arbitrum One returns that intermediate response with
// `nonce: undefined`, making BigInt(undefined) throw BAD_DATA on every tx —
// affecting approve, fill, openPosition, closePosition, liquidate, setPrice…
// Submitting via raw `eth_sendTransaction` returns just a hash, and
// `waitForTransaction(hash)` polls the receipt (no `nonce` field) — sidesteps
// the parse path entirely. Returns the receipt; caller can read `.logs`.
export async function sendTx(contract, method, args = []) {
  const signer = contract.runner;
  const provider = signer.provider;
  const from = await signer.getAddress();
  const to = await contract.getAddress();
  const data = contract.interface.encodeFunctionData(method, args);
  const hash = await provider.send('eth_sendTransaction', [{ from, to, data }]);
  const receipt = await provider.waitForTransaction(hash, 1);
  if (receipt.status !== 1) throw new Error(`${method} reverted`);
  return receipt;
}

// Safe approval pattern that handles Tether-style tokens which revert on
// approve(spender, X) when current allowance is already non-zero. We can't
// optimistically try-then-reset because MetaMask's preflight gas estimator
// throws a non-catchable `Cannot destructure property 'gasLimit' of null`
// when the call would simulate-revert. So: read allowance, and if there's
// any existing approval that doesn't already cover `amount`, explicitly reset
// to 0 first.
export async function safeApprove(token, spender, amount) {
  const signer = token.runner;
  const owner = await signer.getAddress();
  const current = await token.allowance(owner, spender);
  if (current >= amount) return;

  if (current > 0n) {
    await sendTx(token, 'approve', [spender, 0n]);
  }
  await sendTx(token, 'approve', [spender, amount]);
}
