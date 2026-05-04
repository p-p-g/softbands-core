# Potential problems

Open architectural issues identified but not fixed yet. Each entry: the problem, why it matters, and the proposed fix.

---

## 1. Aave-rounding mismatch on close (dust traps tiny positions)

### Symptom

Closing a small position on Arbitrum mainnet reverts with Aave V3 custom error `0x47bc4b2c` = `NotEnoughAvailableUserBalance`.

Reproduced with: position holding `~$1` debt and `~$1.60` collateral. `getUserAccountData` shows the position is healthy (HF = 1.249), so this is not an LTV issue — Aave's withdraw simply finds the pool's actual aToken balance is `1 raw` less than what we ask to withdraw.

### Root cause

Aave V3 internally tracks supply/debt as **scaled** balances:
- At supply: `scaledBalance += rayDiv(amount, currentLiquidityIndex)` (`rayDiv` = half-up rounding in RAY = 1e27 scale)
- At any read: `actualBalance = rayMul(scaledBalance, currentLiquidityIndex)`

Our pool tracks the same logical share differently:
- At open: stores `nominalAtOpen` and `liquidityIndexAtOpen`
- At close: computes `share = mulDiv(nominalAtOpen, currentIndex, openIndex)` (floor)

In pure math `mulDiv(N, X', X) == rayMul(rayDiv(N, X), X')`. In integer math at the wei level they round differently. For dust-sized positions the two paths diverge by 1 raw, and Aave reverts when we ask to withdraw 1 raw more than the pool actually owns at Aave.

Same issue exists in mirror form on the debt side at `_close` and during `_settleDown` / `_settleUp` in the auction loop.

### Why `type(uint256).max` is **not** the fix

`aave.withdraw(asset, type(uint256).max, to)` and `aave.repay(asset, type(uint256).max, ...)` tell Aave "drain everything I have" / "repay everything I owe." That works only when the pool has a single user.

The pool maintains **one Aave position aggregating all internal positions**. Using `max` would empty the entire collateral and debt — including shares belonging to other users' positions — when any single user closes. Wrong by construction.

### Math fix (Path A — recommended)

Track scaled balances per position, mirroring Aave's internal accounting one-to-one.

#### Storage

```solidity
struct PositionInfo {
    int24 tickLower;
    int24 tickUpper;
    uint128 liquidity;
    uint256 lossGrowthInsideLastX128;
    uint128 lossOwed;
    // Replace the old fields with their Aave-faithful equivalents:
    uint128 scaledCollateral;   // rayDiv(suppliedAtOpen, liqIdxAtOpen) — exactly what Aave added to its total
    uint128 scaledDebt;         // rayDiv(borrowedAtOpen, borrowIdxAtOpen) — exactly what Aave added to its total
}
```

#### At openPosition (after `aave.supply(...)` and `aave.borrow(...)`)

```solidity
uint256 liqIdx    = aavePool.getReserveNormalizedIncome(collateralToken);
uint256 borrowIdx = aavePool.getReserveNormalizedVariableDebt(debtToken);

pos.scaledCollateral = rayDiv(collateralRequired, liqIdx);
pos.scaledDebt       = rayDiv(debtBorrowed,        borrowIdx);
```

These numbers are identical to what Aave incremented its own scaled totals by. By construction, our state and Aave's state agree.

#### At _close (no fills happened)

```solidity
uint256 currentLiqIdx    = aavePool.getReserveNormalizedIncome(collateralToken);
uint256 currentBorrowIdx = aavePool.getReserveNormalizedVariableDebt(debtToken);

uint256 actualDebt        = rayMul(pos.scaledDebt,        currentBorrowIdx);
uint256 actualCollateral  = rayMul(pos.scaledCollateral, currentLiqIdx);

aavePool.repay(debtToken,        actualDebt,       2, address(this));
aavePool.withdraw(collateralToken, actualCollateral, counterparty);
```

`actualDebt` and `actualCollateral` exactly match the user's share of Aave's internal totals. No dust, no `type(uint256).max`, no risk of touching other users.

#### Partial fills — the wrinkle

When the auction runs `_settleDown` / `_settleUp`, Aave's `repay` and `withdraw` reduce the pool's aggregate scaled totals. Each position whose tick range was crossed must have its `scaledDebt` / `scaledCollateral` reduced by the share of that step that belongs to it.

This needs the same `feeGrowthOutside` accumulator pattern that `lossGrowthOutside` already uses — extend it with two more accumulators:

```solidity
uint256 public scaledDebtConsumedPerLX128;   // global
uint256 public scaledColConsumedPerLX128;    // global

struct Tick.Info {
    // existing fields...
    uint256 scaledDebtConsumedPerLOutsideX128;
    uint256 scaledColConsumedPerLOutsideX128;
}
```

At each fill step, after `aave.repay(stepActualIn, ...)` and `aave.withdraw(stepOut, ...)`:

```solidity
uint256 scaledRepaid    = rayDiv(stepActualIn, currentBorrowIdx);
uint256 scaledWithdrawn = rayDiv(stepOut,        currentLiqIdx);

scaledDebtConsumedPerLX128 += FullMath.mulDiv(scaledRepaid,    Q128, currentLiquidity);
scaledColConsumedPerLX128  += FullMath.mulDiv(scaledWithdrawn, Q128, currentLiquidity);
```

At close, derive the consumed-since-open amounts from each accumulator the same way `getLossGrowthInside` does, multiply by `pos.liquidity / Q128`, subtract from the original `pos.scaledDebt` / `pos.scaledCollateral`. O(1) per close, same as the loss accumulator.

### Path B (quick patch, less rigorous)

Without rewriting the fill loop, replace `mulDiv` with the rayDiv/rayMul round-trip at `_close`:

```solidity
uint256 fractionRemainingX18 = nominalRemaining * 1e18 / pos.debtAmount;
uint256 scaledRemaining = pos.scaledDebt * fractionRemainingX18 / 1e18;
uint256 actualDebt = rayMul(scaledRemaining, currentBorrowIdx);
```

Better than the current `mulDiv(nominal, currentIdx, openIdx)` because the rayDiv/rayMul matches Aave's rounding, but the fractional-remaining linearization adds its own approximation error (it assumes the user's share decreased linearly with the cursor, ignoring time-of-fill index drift).

Acceptable for a demo with the caveat documented; insufficient for production.

### Recommendation

- **Production**: Path A. The cost is two new accumulators (storage + four lines added to fill steps), no new asymptotic complexity, and the math is exact.
- **Kursach demo**: Path B is enough to unblock close on tiny positions. Document the limitation in the writeup.

### Already-stuck position

The mainnet position deployed before this fix exists at NFT id 1, holding `~$1.60` collateral and `~$1` debt. Closing reverts as described. To recover those funds the pool would need a one-shot admin drain function, which it doesn't have. Practical answer: write off the $1.60 as the cost of having found the bug.

---

## 2. No LTV awareness — `openPosition` blindly trusts Aave

### Symptom

Calling `openPosition` on Arbitrum mainnet with a tick range adjacent to the cursor reverts inside the Aave call with custom error `0x6679996d` (Aave V3 — `CollateralCannotCoverNewBorrow` / `HealthFactorLowerThanLiquidationThreshold`).

Reproduced: `tickLower=66550, tickUpper=66650`, cursor=66659. The V3 math computes `collateralRequired ≈ 1.28e-5 WBTC` and `debtBorrowed ≈ 1 USDT`. In USD at the live oracle this is `$1.0045` of collateral against `$1.00` of debt — **LTV ≈ 99.5%**. Real Aave V3's WBTC cap is `73%`, so the borrow gets rejected.

### Root cause

Two independent problems compound:

1. **The protocol math opens positions at the V3 boundary**, where collateral USD ≈ debt USD by construction. This is fine in isolation (we're providing concentrated liquidity that pays out as the price moves through the range), but it places the resulting Aave position at near-100% LTV — outside any sane lending market's risk parameters.

2. **`openPosition` performs no LTV pre-flight check** ([SoftbandsPool.sol:194-197](contracts2/SoftbandsPool.sol#L194-L197)). It just calls `aave.supply(...)` then `aave.borrow(...)` and inherits whatever revert Aave produces. Tests pass because `MockAavePool` ([contracts2/mocks/MockAavePool.sol](contracts2/mocks/MockAavePool.sol)) ignores LTV entirely — its `borrow` mints if it has to.

The MockAavePool/real-Aave divergence is what made this invisible during development: the protocol was designed against a backend that never imposed risk limits. On a fork it surfaced only when the user accidentally picked a tick range far below the cursor (which created natural over-collateralization).

### Why the fork "worked"

When `tickLower=62050, tickUpper=62100` was used on the fork, the V3 boundary price for that range was `~$498` per WBTC even though the live oracle reports `~$78,500`. The position holds `0.020149 WBTC ≈ $1,581` of collateral but borrows only `$1,000` of USDT — effective LTV `63%`, well under Aave's cap. Aave accepted it.

The fork didn't paper over a bug — it surfaced exactly the same constraint as mainnet. The difference was purely the tick range chosen.

### Fix options (in order of intrusiveness)

#### A. Pre-flight LTV check, revert early with a clear error

Cheapest patch. Read Aave's reserve config + price oracle, compute the LTV the borrow would create, revert before calling `aave.borrow` if it exceeds the cap.

```solidity
// pseudo-code, sketch
(uint256 ltvBps, , , , , , , , , , ) = IAaveDataProvider(...).getReserveConfigurationData(collateralToken);
uint256 colValueInDebt = _colToDebt(collateralRequired, oracle.getPrice(collateralToken), oracle.getPrice(debtToken));
uint256 maxBorrow = colValueInDebt * ltvBps / 10000;
require(debtBorrowed <= maxBorrow, 'LTVExceeded');
```

Doesn't change the protocol's behavior — it just produces a clear, actionable error before submitting a doomed transaction. Users still need to pick tick ranges that satisfy Aave's LTV; this just tells them when they didn't.

#### B. Borrow scale-down to fit LTV (preserves V3 semantics)

Modify `openPosition` so the pool borrows only as much as Aave's LTV allows, not the full `getAmount1Delta` from the curve. The "missing" debt isn't given to the user; it's just not borrowed at all.

```solidity
uint256 idealDebt = SqrtPriceMath.getAmount1Delta(sqrtA, sqrtB, amount, true);
uint256 maxByLtv = colValueInDebt * ltvBps / 10000;
uint256 actualDebt = idealDebt < maxByLtv ? idealDebt : maxByLtv;

// borrow only `actualDebt`, store both `idealDebt` and `actualDebt` on the position
```

This decouples the protocol's geometric model (V3 curve says "borrow X") from Aave's risk model (LTV says "you can borrow Y ≤ X"). The pool always sits at a healthy LTV at Aave; the auction logic still operates on the V3 curve `idealDebt` for tracking purposes.

Tradeoffs:
- User gets less debt than the V3 model would suggest. For ranges near the cursor, the user effectively gets ~70% of the "expected" loan — like an LTV-capped lending market.
- `_computeRemainingDebt` and `_close` need to know about both `idealDebt` (for V3 curve math, loss accounting, and auction sizing) and `actualDebt` (for Aave repayment). Two fields per position instead of one.
- Hard liquidation threshold logic stays the same — health factor is computed in USD against `actualDebt` since that's what's owed at Aave.

#### C. Require tick ranges with LTV-buffer below the cursor

Add a constructor param `minTickOffsetFromCursor` that reverts `openPosition` when `cursor - tickUpper < minTickOffset`. The offset translates directly to a price buffer (e.g. 100 ticks ≈ 1% buffer; 5000 ticks ≈ 65% buffer).

Cheapest to implement. Crudest UX: positions can only open in narrow tick bands that yield acceptable LTV. The protocol becomes aware of the constraint without doing real LTV math.

#### D. Use Aave eMode

eMode raises LTV caps for correlated assets. WBTC/USDT aren't correlated; not eligible. Listed for completeness only.

### Recommendation

For correctness and a real lending market: **Option B**. It addresses the root cause — V3-curve borrow sizing is incompatible with Aave's risk model. Decoupling them gives a protocol that opens healthy positions every time, while keeping the V3 curve for liquidation geometry.

For a quick demo unblock: **Option A** as a UX shim plus **Option C** baked into the frontend's tick-range picker. The protocol still has the same fundamental design, but the user can no longer accidentally trigger the Aave revert.

`MockAavePool` should also be updated to enforce a configurable LTV in tests, so this class of bug surfaces there before mainnet. Currently the mock makes the protocol look correct when it isn't.

---

## (template — add new entries above this line)

## N. Title

### Symptom

### Root cause

### Fix
