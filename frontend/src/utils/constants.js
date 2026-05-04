export const HARDHAT_CHAIN_ID = 31337;
export const ARBITRUM_CHAIN_ID = 42161;
// Chains the frontend accepts: local hardhat fork (31337) or Arbitrum One (42161 — real deployment).
export const SUPPORTED_CHAIN_IDS = [HARDHAT_CHAIN_ID, ARBITRUM_CHAIN_ID];
export const GAS_OVERRIDE = {};

// Tick math bounds (Uniswap V3 style)
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

export const RAY = 10n ** 27n;
export const ONE_E18 = 10n ** 18n;
export const Q96 = 2n ** 96n;
