#!/usr/bin/env bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
nvm use 20
npx hardhat test test2/SoftbandsPool.test.ts test2/UniswapV3TWAPOracle.test.ts
