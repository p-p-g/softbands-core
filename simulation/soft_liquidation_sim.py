"""
Soft Liquidation Simulation
============================
Simulates a tick-based soft liquidation as collateral price drops.

Setup:
  - collateralPrice = $1.0, debtPrice = $2.0
  - 100 collateral tokens ($100), 25 debt tokens ($50)
  - Health factor = 200%
  - Soft liquidation band: 130% → 110% health

Tick formula (from Fluid TickMath):
  ratio = 1.0015^tick
  ratio = debtPrice / collateralPrice
"""

import math
import matplotlib
matplotlib.use('Agg')  # non-interactive backend
import matplotlib.pyplot as plt

# ──────────── Tick Math (Python port) ────────────

TICK_BASE = 1.0015

def price_to_tick(collateral_price, debt_price):
    """Convert price pair to tick index."""
    ratio = debt_price / collateral_price
    return math.log(ratio) / math.log(TICK_BASE)

def tick_to_ratio(tick):
    """ratio = 1.0015^tick"""
    return TICK_BASE ** tick

def tick_to_collateral_price(tick, debt_price):
    """Collateral price at a given tick."""
    return debt_price / tick_to_ratio(tick)

# ──────────── Position Setup ────────────

COLLATERAL_PRICE_INIT = 1.0   # $1.0 per collateral token
DEBT_PRICE = 2.0              # $2.0 per debt token
COLLATERAL_AMOUNT = 100.0     # 100 collateral tokens
DEBT_AMOUNT = 25.0            # 25 debt tokens ($50)

HEALTH_UPPER = 1.05  # 105% — soft liquidation starts here
HEALTH_LOWER = 0.50  # 50% — soft liquidation ends here

def health_factor(collateral_amt, collateral_price, debt_amt, debt_price):
    if debt_amt == 0:
        return float('inf')
    return (collateral_amt * collateral_price) / (debt_amt * debt_price)

def collateral_price_at_health(health, collateral_amt, debt_amt, debt_price):
    """At what collateral price does the position have this health factor?"""
    return health * debt_amt * debt_price / collateral_amt

# ──────────── Compute Tick Range ────────────

price_at_130 = collateral_price_at_health(HEALTH_UPPER, COLLATERAL_AMOUNT, DEBT_AMOUNT, DEBT_PRICE)
price_at_110 = collateral_price_at_health(HEALTH_LOWER, COLLATERAL_AMOUNT, DEBT_AMOUNT, DEBT_PRICE)

tick_upper = int(math.floor(price_to_tick(price_at_130, DEBT_PRICE)))  # 130% health (liquidation starts)
tick_lower = int(math.ceil(price_to_tick(price_at_110, DEBT_PRICE)))   # 110% health (liquidation ends)

# Ensure tick_upper > tick_lower (higher tick = lower collateral price = more danger)
if tick_upper > tick_lower:
    tick_upper, tick_lower = tick_lower, tick_upper

num_ticks = tick_lower - tick_upper + 1
collateral_per_tick = COLLATERAL_AMOUNT / num_ticks

print("=" * 60)
print("SOFT LIQUIDATION SIMULATION")
print("=" * 60)
print(f"Collateral: {COLLATERAL_AMOUNT} tokens @ ${COLLATERAL_PRICE_INIT}")
print(f"Debt:       {DEBT_AMOUNT} tokens @ ${DEBT_PRICE}")
print(f"Initial health factor: {health_factor(COLLATERAL_AMOUNT, COLLATERAL_PRICE_INIT, DEBT_AMOUNT, DEBT_PRICE):.1%}")
print()
print(f"Price at 130% health: ${price_at_130:.4f}")
print(f"Price at 110% health: ${price_at_110:.4f}")
print(f"Tick range: [{tick_upper}, {tick_lower}] ({num_ticks} ticks)")
print(f"Collateral per tick: {collateral_per_tick:.4f} tokens")
print()

# ──────────── Simulate Soft Liquidation ────────────

ticks = []
collateral_amounts = []
debt_amounts = []
health_factors = []
collateral_values = []
collateral_prices = []
debt_values = []

collateral = COLLATERAL_AMOUNT
debt = DEBT_AMOUNT

# Record state BEFORE liquidation starts (at tick_upper - 1)
pre_tick = tick_upper - 1
pre_price = tick_to_collateral_price(pre_tick, DEBT_PRICE)
ticks.append(pre_tick)
collateral_amounts.append(collateral)
debt_amounts.append(debt)
health_factors.append(health_factor(collateral, pre_price, debt, DEBT_PRICE))
collateral_values.append(collateral * pre_price)
collateral_prices.append(pre_price)
debt_values.append(debt * DEBT_PRICE)

print(f"{'Tick':>6} | {'Col.Price':>9} | {'Collateral':>10} | {'Debt':>10} | {'Col.Value':>10} | {'DebtValue':>10} | {'Health':>8}")
print("-" * 85)

col_value_bef = 0

for tick in range(tick_upper, tick_lower + 1):
    # Current collateral price at this tick
    col_price = tick_to_collateral_price(tick, DEBT_PRICE)

    # Sell collateral_per_tick at current price → get debt tokens
    debt_tokens_received = (collateral_per_tick * col_price) / DEBT_PRICE

    collateral -= collateral_per_tick
    debt -= debt_tokens_received

    # print(col_price,col_price*collateral_per_tick, collateral*col_price)
    print((collateral*col_price - col_value_bef)/col_price)
    col_value_bef = collateral*col_price
    

    # Clamp to avoid floating point negatives
    collateral = max(collateral, 0)
    debt = max(debt, 0)

    hf = health_factor(collateral, col_price, debt, DEBT_PRICE)

    ticks.append(tick)
    collateral_amounts.append(collateral)
    debt_amounts.append(debt)
    health_factors.append(min(hf, 5.0))  # cap for display
    collateral_values.append(collateral * col_price)
    collateral_prices.append(col_price)
    debt_values.append(debt * DEBT_PRICE)

    if tick % 20 == 0 or tick == tick_upper or tick == tick_lower:
        print(f"{tick:>6} | ${col_price:>8.4f} | {collateral:>10.2f} | {debt:>10.2f} | ${collateral * col_price:>9.2f} | ${debt * DEBT_PRICE:>9.2f} | {hf:>7.1%}")

print("-" * 85)
print(f"Final: collateral={collateral:.2f} tokens, debt={debt:.4f} tokens (${debt * DEBT_PRICE:.2f})")
print(f"Collateral sold for debt reduction: {DEBT_AMOUNT - debt:.4f} debt tokens (${(DEBT_AMOUNT - debt) * DEBT_PRICE:.2f})")

# ──────────── Plot Results ────────────

fig, axes = plt.subplots(2, 2, figsize=(14, 10))
fig.suptitle('Soft Liquidation Simulation\n'
             f'100 collateral @ $1.0, 25 debt @ $2.0 | Band: 105%→50% health',
             fontsize=14, fontweight='bold')

# 1. Collateral Amount
ax1 = axes[0][0]
ax1.plot(ticks, collateral_amounts, 'b-', linewidth=2)
ax1.axvline(x=tick_upper, color='green', linestyle='--', alpha=0.7, label=f'130% health (tick {tick_upper})')
ax1.axvline(x=tick_lower, color='red', linestyle='--', alpha=0.7, label=f'110% health (tick {tick_lower})')
ax1.set_xlabel('Tick')
ax1.set_ylabel('Collateral (tokens)')
ax1.set_title('Collateral Amount')
ax1.legend(fontsize=8)
ax1.grid(True, alpha=0.3)

# 2. Debt Amount
ax2 = axes[0][1]
ax2.plot(ticks, [d * DEBT_PRICE for d in debt_amounts], 'r-', linewidth=2)
ax2.axvline(x=tick_upper, color='green', linestyle='--', alpha=0.7)
ax2.axvline(x=tick_lower, color='red', linestyle='--', alpha=0.7)
ax2.set_xlabel('Tick')
ax2.set_ylabel('Debt Value ($)')
ax2.set_title('Debt Value (decreasing as collateral is sold)')
ax2.grid(True, alpha=0.3)

# 3. Health Factor
ax3 = axes[1][0]
ax3.plot(ticks, [h * 100 for h in health_factors], 'g-', linewidth=2)
ax3.axhline(y=105, color='green', linestyle=':', alpha=0.5, label='105%')
ax3.axhline(y=50, color='red', linestyle=':', alpha=0.5, label='50%')
ax3.axhline(y=100, color='black', linestyle=':', alpha=0.5, label='100% (underwater)')
ax3.axvline(x=tick_upper, color='green', linestyle='--', alpha=0.7)
ax3.axvline(x=tick_lower, color='red', linestyle='--', alpha=0.7)
ax3.set_xlabel('Tick')
ax3.set_ylabel('Health Factor (%)')
ax3.set_title('Health Factor During Soft Liquidation')
ax3.legend(fontsize=8)
ax3.grid(True, alpha=0.3)

# 4. Collateral Value vs Debt Value
ax4 = axes[1][1]
ax4.plot(ticks, collateral_values, 'b-', linewidth=2, label='Collateral Value ($)')
ax4.plot(ticks, debt_values, 'r-', linewidth=2, label='Debt Value ($)')
ax4.axvline(x=tick_upper, color='green', linestyle='--', alpha=0.7)
ax4.axvline(x=tick_lower, color='red', linestyle='--', alpha=0.7)
ax4.set_xlabel('Tick')
ax4.set_ylabel('Value ($)')
ax4.set_title('Collateral Value vs Debt Value')
ax4.legend(fontsize=8)
ax4.grid(True, alpha=0.3)

plt.tight_layout()
plt.savefig('simulation/soft_liquidation_plot.png', dpi=150, bbox_inches='tight')
print(f"\nPlot saved to simulation/soft_liquidation_plot.png")
plt.show()
