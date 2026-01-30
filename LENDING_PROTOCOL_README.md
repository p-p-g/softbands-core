# Tick-Based Lending Protocol

A simplified, educational implementation of a tick-based lending protocol inspired by Fluid Finance. This protocol demonstrates key DeFi concepts including collateralized lending, oracle-based pricing, and position management through a tick system.

## 🏗️ Architecture

### Core Contracts

#### 1. **SimpleOracle.sol**
A basic price oracle for testing and demonstration.

**Features:**
- Manual price setting for any token
- Prices stored in 1e18 precision
- Simple getter/setter interface

**Key Functions:**
```solidity
function setPrice(address token, uint256 price) external
function getPrice(address token) external view returns (uint256)
```

#### 2. **SimpleDEX.sol**
A basic decentralized exchange for token swaps.

**Features:**
- Oracle-based pricing (no AMM curves)
- Simple liquidity pools per token
- Direct price-based swaps

**Key Functions:**
```solidity
function addLiquidity(address token, uint256 amount) external
function swap(address tokenIn, address tokenOut, uint256 amountIn) external returns (uint256 amountOut)
function getSwapOutput(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256)
```

#### 3. **TickLendingProtocol.sol** ⭐ (Main Contract)
The core lending protocol with tick-based position management.

**Features:**
- Collateralized borrowing (75% collateral factor)
- Tick-based position tracking
- Health factor monitoring
- Oracle-based pricing
- Position aggregation per tick

**Key Concepts:**

**Ticks**: Positions are organized by "ticks" based on their debt-to-collateral ratio
- Tick 0-25: 0-25% utilization (very safe)
- Tick 26-50: 26-50% utilization (safe)
- Tick 51-75: 51-75% utilization (at limit)
- Tick >75: Over-collateralized (not allowed)

**Position Structure:**
```solidity
struct Position {
    address collateralToken;
    uint256 collateralAmount;
    address borrowToken;
    uint256 debtAmount;
    int256 tick;
}
```

**Tick Data:**
```solidity
struct TickData {
    uint256 totalDebt;     // Total debt at this tick
    uint256 userCount;     // Number of users at this tick
}
```

## 📊 Key Functions

### User Operations

#### Deposit Collateral
```solidity
function deposit(address token, uint256 amount) external
```
Deposit tokens as collateral to enable borrowing.

#### Borrow
```solidity
function borrow(address token, uint256 amount) external
```
Borrow tokens against deposited collateral (up to 75% of collateral value).

#### Repay
```solidity
function repay(address token, uint256 amount) external
```
Repay borrowed tokens to reduce debt.

#### Withdraw
```solidity
function withdraw(address token, uint256 amount) external
```
Withdraw collateral (must maintain collateral factor if debt exists).

### View Functions

#### Get Position
```solidity
function getPosition(address user) external view returns (Position memory)
```

#### Get Health Factor
```solidity
function getHealthFactor(address user) external view returns (uint256)
```
Returns health factor in basis points (10000 = 1.0)
- >10000: Healthy
- <10000: Risky
- <7500: At liquidation threshold (if implemented)

#### Get Available to Borrow
```solidity
function getAvailableToBorrow(address user, address borrowToken) external view returns (uint256)
```

#### Get Tick Data
```solidity
function getTickData(int256 tick) external view returns (TickData memory)
```

## 🚀 Usage Example

```javascript
// 1. Set up prices
await oracle.setPrice(tokenA.address, ethers.parseEther("1000")); // ETH = $1000
await oracle.setPrice(tokenB.address, ethers.parseEther("1"));    // USDC = $1

// 2. Add protocol liquidity
await tokenB.approve(lending.address, ethers.parseEther("1000000"));
await lending.addProtocolLiquidity(tokenB.address, ethers.parseEther("1000000"));

// 3. User deposits collateral
await tokenA.approve(lending.address, ethers.parseEther("10"));
await lending.deposit(tokenA.address, ethers.parseEther("10")); // Deposit 10 ETH

// 4. User borrows
await lending.borrow(tokenB.address, ethers.parseEther("5000")); // Borrow $5,000

// 5. Check position
const position = await lending.getPosition(userAddress);
console.log("Tick:", position.tick); // Should be 50 (50% utilization)

// 6. Check health
const health = await lending.getHealthFactor(userAddress);
console.log("Health Factor:", Number(health) / 10000); // Should be 2.0

// 7. Repay
await tokenB.approve(lending.address, ethers.parseEther("5000"));
await lending.repay(tokenB.address, ethers.parseEther("5000"));

// 8. Withdraw
await lending.withdraw(tokenA.address, ethers.parseEther("10"));
```

## 📈 Complete User Journey

The test suite includes a comprehensive example showing:

1. **Deposit**: User deposits 10 Token A ($10,000)
2. **Borrow**: User borrows 6,000 Token B (60% utilization, tick 60)
3. **Use Funds**: User swaps tokens on DEX
4. **Partial Repay**: User repays 3,000 Token B (tick drops to 30)
5. **Final Repay**: User repays remaining debt
6. **Withdraw**: User withdraws all collateral

## 🧪 Testing

Run all tests:
```bash
npx hardhat test test/TickLendingProtocol.test.js
```

### Test Coverage

✅ **Oracle Tests**
- Price setting and retrieval
- Price updates

✅ **DEX Tests**
- Token swaps
- Output calculation

✅ **Lending Protocol Tests**
- Collateral deposits
- Borrowing with collateral factor checks
- Tick tracking and updates
- Over-borrowing prevention
- Debt repayment
- Full cycle (deposit → borrow → repay → withdraw)

✅ **Advanced Features**
- Health factor calculation
- Available borrowing capacity
- Tick data aggregation
- Multi-user tick tracking

## 🎯 Key Parameters

| Parameter | Value | Description |
|-----------|-------|-------------|
| Collateral Factor | 75% | Maximum borrowing capacity |
| Price Precision | 1e18 | Token price decimals |
| Basis Points | 10000 | 100% in calculations |
| Tick Calculation | `ratio / 100` | Debt/collateral ratio to tick |

## 🔐 Security Considerations

This is a **simplified educational protocol**. Production implementations should include:

1. ✅ Liquidation mechanism
2. ✅ Interest accrual
3. ✅ Flash loan protection
4. ✅ Oracle price manipulation protection
5. ✅ Emergency pause functionality
6. ✅ Access control for admin functions
7. ✅ Comprehensive audits

## 📝 Contract Addresses (Example Deployment)

After deployment, contracts will be at:
- SimpleOracle: `0x...`
- SimpleDEX: `0x...`
- TickLendingProtocol: `0x...`
- Token A (ETH-like): `0x...`
- Token B (USDC-like): `0x...`

## 🛠️ Development

### Compile Contracts
```bash
npx hardhat compile
```

### Run Tests
```bash
npx hardhat test
```

### Deploy
```bash
npx hardhat run scripts/deploy.js
```

## 📚 Learning Resources

This implementation demonstrates:
- **Tick-based position management** (inspired by Uniswap V3 and Fluid)
- **Collateralized lending** (inspired by Compound/Aave)
- **Oracle integration** for pricing
- **Health factor monitoring**
- **Gas-efficient storage patterns**

## 🎓 Educational Purpose

This protocol is designed for learning and demonstration. Key concepts illustrated:

1. **Tick System**: Organizing positions by risk level
2. **Collateral Factor**: Preventing over-leverage
3. **Health Monitoring**: Tracking position safety
4. **Oracle Integration**: External price feeds
5. **Position Management**: Full lending cycle

## 📊 Test Results

```
14 passing (729ms)

✅ Oracle Tests (2)
✅ DEX Tests (2)
✅ Lending Protocol - Basic Operations (6)
✅ Advanced Features (3)
✅ Complete User Journey (1)
```

## 🚧 Future Enhancements (Not Implemented)

- [ ] Liquidation mechanism
- [ ] Interest rate models
- [ ] Multi-collateral positions
- [ ] NFT-based positions
- [ ] Branch system for liquidated positions
- [ ] Governance controls
- [ ] Fee collection
- [ ] Flash loan support

## 📄 License

MIT License - Educational purposes

## 👨‍💻 Author

Created as an educational implementation of tick-based lending protocols.

---

**Note**: This is a simplified protocol for learning purposes. Do not use in production without proper security audits and additional features like liquidations, interest accrual, and comprehensive safety mechanisms.
