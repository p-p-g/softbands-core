"""
Test: if loss_per_L = actual collateral lost / L_active (not ideal-vs-actual gap),
does naive share-based withdrawal work correctly?

loss_per_L = (col_before - col_after) / L_active

Then: position_loss = L * delta_inside
      position_gets = book - position_loss = book - L * (inside_now - snapshot)

And this should EQUAL: sum(tick.collateral * position.L / tick.L_total)

Let's verify.
"""

print("=" * 70)
print("Variant 1: loss = actual collateral change (not ideal gap)")
print("=" * 70)

ticks = ['T1', 'T2', 'T3']
cpt = 5.0

col = {t: 0.0 for t in ticks}
L_total = {t: 0.0 for t in ticks}

lossGlobal = 0.0
outside = {t: 0.0 for t in ticks}
cursor = -1

def flip(t):
    outside[t] = lossGlobal - outside[t]

def get_inside():
    li, ui = 0, 2
    below = outside['T1'] if cursor >= li else (lossGlobal - outside['T1'])
    above = outside['T3'] if cursor <= ui else (lossGlobal - outside['T3'])
    return lossGlobal - below - above

def naive_withdrawal(L_pos):
    """O(n): position gets proportional share of each tick"""
    total = 0
    for t in ticks:
        if L_total[t] > 0:
            total += col[t] * L_pos / L_total[t]
    return total

# ═══════════ P0 deposits ═══════════
print("\n── P0 deposits 5 col/tick ──")
for t in ticks:
    col[t] += cpt
    L_total[t] += 1.0
p0_snap = get_inside()
print(f"  Ticks: {col}")
print(f"  P0 snapshot = {p0_snap:.6f}")

# ═══════════ Rebalance #1 ═══════════
print("\n── Rebalance #1: sell+buyback (net ratios T1=0.9, T2=0.95, T3=0.85) ──")
net = {'T1': 0.90, 'T2': 0.95, 'T3': 0.85}

# Cursor UP: cross T1, T2, T3
for t in ticks:
    col_before = col[t]
    col[t] *= net[t]
    actual_lost = col_before - col[t]
    loss_per_L = actual_lost / L_total[t]

    # KEY: flip FIRST, then add loss (like Uniswap: cross tick, then accrue)
    flip(t)
    lossGlobal += loss_per_L

    print(f"  {t}: {col_before:.2f} → {col[t]:.4f}, lost={actual_lost:.4f}, loss/L={loss_per_L:.4f}")
cursor = 3

# Cursor DOWN: flip back, no additional loss
for t in reversed(ticks):
    flip(t)
cursor = -1

print(f"  global={lossGlobal:.6f}, inside={get_inside():.6f}")
print(f"  P0 claim = {15.0 - 1.0*(get_inside()-p0_snap):.4f}")
print(f"  P0 naive withdrawal = {naive_withdrawal(1.0):.4f}")

p0_claim = 15.0 - 1.0 * (get_inside() - p0_snap)
p0_naive = naive_withdrawal(1.0)
print(f"\n  P0 claim == naive? {abs(p0_claim - p0_naive) < 0.001} "
      f"(diff={abs(p0_claim-p0_naive):.6f})")

# ═══════════ A deposits ═══════════
print("\n── Position A deposits 5 col/tick ──")
for t in ticks:
    col[t] += cpt
    L_total[t] += 1.0
A_snap = get_inside()
print(f"  Ticks: {col}")
print(f"  A snapshot = {A_snap:.6f}")

# ═══════════ Rebalance #2: T2 worsens ═══════════
print("\n── Rebalance #2: T2 0.95→0.92 ──")
frac = 1 - 0.92 / 0.95
col_T2_before = col['T2']
actual_lost_T2 = col_T2_before * frac
col['T2'] -= actual_lost_T2

# Cursor UP: T1 (no loss), T2 (loss)
# Flip FIRST, then add loss
flip('T1')  # cross T1, no loss
flip('T2')  # cross T2, then add loss
lossGlobal += actual_lost_T2 / L_total['T2']
cursor = 2

print(f"  T2: {col_T2_before:.4f} → {col['T2']:.4f}, lost={actual_lost_T2:.4f}")
print(f"  Ticks: {col}")

# ═══════════ Results ═══════════
print("\n" + "=" * 70)
print("RESULTS")
print("=" * 70)

inside_now = get_inside()

# Claims from accumulator
A_loss = 1.0 * (inside_now - A_snap)
A_claim = 15.0 - A_loss

p0_loss = 1.0 * (inside_now - p0_snap)
p0_claim = 15.0 - p0_loss

# Naive withdrawal (share-based)
# But now P0 and A both have L=1 on each tick, L_total=2
A_naive = 0
p0_naive = 0
for t in ticks:
    share = 1.0 / L_total[t]  # each has L=1, total=2 → share=0.5
    A_naive += col[t] * share
    p0_naive += col[t] * share

total_actual = sum(col[t] for t in ticks)

print(f"\n  Accumulator:")
print(f"    P0: loss={p0_loss:.4f}, claim={p0_claim:.4f}")
print(f"    A:  loss={A_loss:.4f},  claim={A_claim:.4f}")
print(f"    Sum claims = {p0_claim + A_claim:.4f}")

print(f"\n  Naive withdrawal (share=L/L_total):")
print(f"    P0 gets: {p0_naive:.4f}")
print(f"    A  gets: {A_naive:.4f}")
print(f"    Sum = {p0_naive + A_naive:.4f}")

print(f"\n  Actual on ticks: {total_actual:.4f}")

print(f"\n  MATCH CHECK:")
print(f"    Sum claims == actual?  {abs(p0_claim + A_claim - total_actual):.6f}")
print(f"    A claim == A naive?    {abs(A_claim - A_naive):.6f}")
print(f"    P0 claim == P0 naive?  {abs(p0_claim - p0_naive):.6f}")

if abs(p0_claim + A_claim - total_actual) < 0.001:
    print(f"\n  ✅ Claims sum matches actual! Withdrawal is correct.")
else:
    print(f"\n  ❌ Gap = {total_actual - p0_claim - A_claim:.4f}")

if abs(A_claim - A_naive) < 0.001 and abs(p0_claim - p0_naive) < 0.001:
    print(f"  ✅ Each claim matches naive withdrawal!")
    print(f"     → Simple share-based withdrawal IS correct when")
    print(f"       loss_per_L = actual_collateral_lost / L_active")
else:
    print(f"  ❌ Individual claims don't match naive withdrawal")
    print(f"     A:  claim={A_claim:.4f} vs naive={A_naive:.4f} (diff={A_claim-A_naive:.4f})")
    print(f"     P0: claim={p0_claim:.4f} vs naive={p0_naive:.4f} (diff={p0_claim-p0_naive:.4f})")
