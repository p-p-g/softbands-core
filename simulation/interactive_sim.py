"""
Interactive Soft Liquidation Simulation
========================================
Run: python3 simulation/interactive_sim.py
Opens in browser at http://localhost:8050
"""

import math
import dash
from dash import dcc, html
from dash.dependencies import Input, Output
import plotly.graph_objects as go
from plotly.subplots import make_subplots

TICK_BASE = 1.0015

COLLATERAL_PRICE_INIT = 1.0
DEBT_PRICE = 2.0
COLLATERAL_AMOUNT = 100.0
DEBT_AMOUNT = 25.0

def price_to_tick(collateral_price, debt_price):
    return math.log(debt_price / collateral_price) / math.log(TICK_BASE)

def tick_to_collateral_price(tick, debt_price):
    return debt_price / (TICK_BASE ** tick)

def health_factor(col_amt, col_price, debt_amt, debt_price):
    if debt_amt <= 0:
        return float('inf')
    return (col_amt * col_price) / (debt_amt * debt_price)

def collateral_price_at_health(h, col_amt, debt_amt, debt_price):
    return h * debt_amt * debt_price / col_amt

def simulate(health_upper, health_lower):
    price_upper = collateral_price_at_health(health_upper, COLLATERAL_AMOUNT, DEBT_AMOUNT, DEBT_PRICE)
    price_lower = collateral_price_at_health(health_lower, COLLATERAL_AMOUNT, DEBT_AMOUNT, DEBT_PRICE)

    t_upper = int(math.floor(price_to_tick(price_upper, DEBT_PRICE)))
    t_lower = int(math.ceil(price_to_tick(price_lower, DEBT_PRICE)))
    if t_upper > t_lower:
        t_upper, t_lower = t_lower, t_upper

    num_ticks = t_lower - t_upper + 1
    if num_ticks <= 0:
        return [], [], [], [], [], []

    cpt = COLLATERAL_AMOUNT / num_ticks

    ticks, col_amts, debt_vals, hfs, col_vals, prices = [], [], [], [], [], []

    collateral = COLLATERAL_AMOUNT
    debt = DEBT_AMOUNT

    for tick in range(t_upper, t_lower + 1):
        col_price = tick_to_collateral_price(tick, DEBT_PRICE)
        debt_received = (cpt * col_price) / DEBT_PRICE
        collateral -= cpt
        debt -= debt_received
        collateral = max(collateral, 0)
        debt = max(debt, 0)

        hf = health_factor(collateral, col_price, debt, DEBT_PRICE)

        ticks.append(tick)
        col_amts.append(collateral)
        debt_vals.append(debt * DEBT_PRICE)
        hfs.append(min(hf * 100, 500))
        col_vals.append(collateral * col_price)
        prices.append(col_price)

    return ticks, col_amts, debt_vals, hfs, col_vals, prices

app = dash.Dash(__name__)

app.layout = html.Div([
    html.H2("Soft Liquidation Simulation", style={'textAlign': 'center'}),
    html.P("100 collateral @ $1.0 | 25 debt @ $2.0 | Initial health: 200%",
           style={'textAlign': 'center', 'color': '#666'}),

    html.Div([
        html.Div([
            html.Label("Upper threshold (liquidation starts):", style={'fontWeight': 'bold'}),
            dcc.Slider(id='health-upper', min=100, max=200, step=5, value=130,
                       marks={i: f'{i}%' for i in range(100, 201, 20)},
                       tooltip={"placement": "bottom", "always_visible": True}),
        ], style={'width': '45%', 'display': 'inline-block', 'padding': '0 20px'}),

        html.Div([
            html.Label("Lower threshold (liquidation ends):", style={'fontWeight': 'bold'}),
            dcc.Slider(id='health-lower', min=10, max=120, step=5, value=110,
                       marks={i: f'{i}%' for i in range(10, 121, 20)},
                       tooltip={"placement": "bottom", "always_visible": True}),
        ], style={'width': '45%', 'display': 'inline-block', 'padding': '0 20px'}),
    ], style={'padding': '20px 0'}),

    html.Div(id='summary', style={'textAlign': 'center', 'fontSize': '16px', 'padding': '10px',
                                   'backgroundColor': '#f0f0f0', 'borderRadius': '8px', 'margin': '10px 40px'}),

    html.Div([
        dcc.Checklist(id='use-price-axis', options=[{'label': '  X axis: collateral price (instead of tick)', 'value': 'price'}],
                      value=[], inline=True, style={'fontSize': '14px'}),
    ], style={'textAlign': 'center', 'padding': '5px'}),

    dcc.Graph(id='charts', style={'height': '700px'}),
], style={'fontFamily': 'Arial', 'maxWidth': '1200px', 'margin': '0 auto', 'padding': '20px'})


@app.callback(
    [Output('charts', 'figure'), Output('summary', 'children')],
    [Input('health-upper', 'value'), Input('health-lower', 'value'), Input('use-price-axis', 'value')]
)
def update(health_upper, health_lower, use_price_axis):
    hu = health_upper / 100.0
    hl = health_lower / 100.0

    if hu <= hl:
        fig = go.Figure()
        fig.add_annotation(text="Upper threshold must be > Lower threshold", showarrow=False, font=dict(size=20))
        return fig, "Invalid thresholds"

    ticks, col_amts, debt_vals, hfs, col_vals, prices = simulate(hu, hl)

    if not ticks:
        fig = go.Figure()
        fig.add_annotation(text="No ticks in range", showarrow=False, font=dict(size=20))
        return fig, "No ticks"

    final_debt = debt_vals[-1]
    final_col = col_amts[-1]
    bad_debt = final_debt
    num_ticks = len(ticks)

    summary = [
        html.Span(f"Ticks: {num_ticks} | ", style={'color': '#333'}),
        html.Span(f"Band: {hu:.0%} → {hl:.0%} | ", style={'color': '#333'}),
        html.Span(f"Final debt: ${bad_debt:.2f}", style={'color': 'red' if bad_debt > 0.01 else 'green', 'fontWeight': 'bold'}),
        html.Span(f" | {'BAD DEBT!' if bad_debt > 0.01 else 'Fully covered'}",
                  style={'color': 'red' if bad_debt > 0.01 else 'green', 'fontWeight': 'bold'}),
    ]

    use_price = 'price' in (use_price_axis or [])
    x_data = prices if use_price else ticks
    x_label = "Collateral Price ($)" if use_price else "Tick"

    fig = make_subplots(rows=2, cols=2,
                        subplot_titles=('Collateral (tokens)', 'Debt Value ($)',
                                       'Health Factor (%)', 'Collateral Value vs Debt Value ($)'))

    fig.add_trace(go.Scatter(x=x_data, y=col_amts, mode='lines', name='Collateral',
                             line=dict(color='blue', width=2)), row=1, col=1)

    fig.add_trace(go.Scatter(x=x_data, y=debt_vals, mode='lines', name='Debt $',
                             line=dict(color='red', width=2)), row=1, col=2)

    fig.add_trace(go.Scatter(x=x_data, y=hfs, mode='lines', name='Health %',
                             line=dict(color='green', width=2)), row=2, col=1)
    fig.add_hline(y=100, line_dash="dot", line_color="black", annotation_text="100%", row=2, col=1)
    fig.add_hline(y=health_upper, line_dash="dot", line_color="green", row=2, col=1)
    fig.add_hline(y=health_lower, line_dash="dot", line_color="red", row=2, col=1)

    fig.add_trace(go.Scatter(x=x_data, y=col_vals, mode='lines', name='Collateral $',
                             line=dict(color='blue', width=2)), row=2, col=2)
    fig.add_trace(go.Scatter(x=x_data, y=debt_vals, mode='lines', name='Debt $',
                             line=dict(color='red', width=2)), row=2, col=2)

    fig.update_layout(height=700, showlegend=False,
                      title_text=f"Soft Liquidation: {hu:.0%} → {hl:.0%}")
    for r in [1, 2]:
        for c in [1, 2]:
            fig.update_xaxes(title_text=x_label, row=r, col=c)

    return fig, summary


if __name__ == '__main__':
    print("Opening http://localhost:8050")
    app.run(debug=True, port=8050)
