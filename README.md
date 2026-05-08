# Softbands

Prototype of a decentralized lending protocol with **soft liquidations**. Collateral is distributed across price ticks using Uniswap V3 concentrated-liquidity math; soft liquidations are executed by external solvers via auction; Aave is used as the external liquidity provider. Smart contracts are written in Solidity and deployed on Arbitrum One.

## Run locally

One-command start (Hardhat node + deploy + frontend):

```bash
./start.sh
```

Then open <http://localhost:5173>.

## Manual

```bash
# 1. Hardhat node
npx hardhat node

# 2. Deploy contracts (separate terminal)
npx hardhat run scripts/deploy2.js --network localhost

# 3. Frontend (separate terminal)
cd frontend && npm run dev
```

## Tests

```bash
npx hardhat test
```
