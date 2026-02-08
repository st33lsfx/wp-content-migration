# Adaptive VWAP + Volume Profile Trading System

A regime-adaptive automated trading bot for BTC/USDT perpetual futures on Binance. Combines **VWAP analysis** with **Volume Profile** and automatic market regime detection to switch between mean-reversion and breakout strategies.

> **DISCLAIMER**: This software is for educational and research purposes only. No strategy is guaranteed profitable. Markets change. Live results will differ from backtests due to slippage, fees, and execution quality. Past performance does not equal future results. **Always start with paper trading and minimal capital.**

## Architecture

```
trading_bot/
├── config/
│   ├── settings.py              # All configurable parameters
│   └── example_config.json      # Example configuration
├── core/
│   ├── data_fetcher.py          # OHLCV data via ccxt (Binance)
│   └── indicators.py            # VWAP, Volume Profile, ATR, ADX, regime detection
├── strategies/
│   └── vwap_vp_adaptive.py      # Core signal generation engine
├── risk/
│   └── risk_manager.py          # Position sizing, SL/TP, trailing, daily limits
├── backtesting/
│   └── engine.py                # Backtester, metrics, Monte Carlo
├── optimization/
│   └── walk_forward.py          # Walk-forward optimization with scipy
├── execution/
│   └── live_trader.py           # Paper/live trading loop, webhooks
├── pinescript/
│   └── adaptive_vwap_vp_strategy.pine  # TradingView Pine Script v5
├── tests/
│   ├── test_indicators.py
│   └── test_backtest.py
├── run_backtest.py              # Backtest runner
├── run_live.py                  # Live/paper trading runner
├── __main__.py                  # CLI entry point
└── requirements.txt
```

## Strategy Logic

### Regime Detection
The system detects two market states using three signals:
- **ADX** > threshold → trending
- **Bollinger Band width** → volatility expansion/contraction
- **VWAP slope** → directional bias

Regime transitions are smoothed to prevent whipsaw (configurable N-bar minimum).

### Ranging Market: Mean Reversion
When the market is ranging:
1. **Long** when price reaches VWAP -1σ deviation AND is near Volume Profile VAL or POC
2. **Short** when price reaches VWAP +1σ deviation AND is near VP VAH or POC
3. Requires volume confirmation (current volume > 1.2x average)
4. Volume delta used as additional confirmation

### Trending Market: Breakout
When the market is trending:
1. **Long** when price breaks above VAH with volume surge (>2x average), VWAP slope positive, and bar confirmation
2. **Short** when price breaks below VAL with volume surge, VWAP slope negative
3. VWAP acts as trend filter (only long above VWAP, short below)

### Risk Management
- **Position sizing**: Volatility-based (1-2% equity risk per trade)
- **Stop loss**: ATR-based (default 2x ATR)
- **Take profit**: ATR-based (default 3x ATR, giving 1.5:1 R:R minimum)
- **Trailing stop**: Activates after 1.5 ATR profit, trails at 1 ATR distance
- **Daily loss limit**: 3% of equity
- **Max drawdown**: 15% circuit breaker
- **Max leverage**: 5x cap

## Installation

```bash
cd trading_bot
pip install -r requirements.txt
```

## Usage

### Quick Backtest
```bash
python -m trading_bot backtest --mode quick --lookback-days 365
```

### Full Backtest (with Walk-Forward Optimization)
```bash
python -m trading_bot backtest --mode full --lookback-days 730
```

### Walk-Forward Only
```bash
python -m trading_bot backtest --mode wfo-only --lookback-days 730
```

### Paper Trading
```bash
python -m trading_bot trade --mode paper
```

### Live Trading
```bash
export BINANCE_API_KEY="your_key"
export BINANCE_API_SECRET="your_secret"
python -m trading_bot trade --mode live --capital 1000
```

### With Webhooks
```bash
python -m trading_bot trade --mode paper \
  --webhook-url "https://hooks.slack.com/your-webhook" \
  --tv-webhook-url "https://your-server.com/tv-webhook"
```

### Using Custom Data
```bash
# From a parquet file
python -m trading_bot backtest --data-file data/BTC_USDT_15m.parquet

# From CSV
python -m trading_bot backtest --data-file data/btc_data.csv
```

## Walk-Forward Optimization

The system uses **rolling walk-forward analysis** to find robust parameters:

1. **Train window** (default 6 months): Optimize parameters using differential evolution
2. **Test window** (default 2 months): Apply optimized parameters out-of-sample
3. **Roll forward** (default 2 months) and repeat
4. **Combine** all out-of-sample results for unbiased performance estimate

The **WFO Efficiency Ratio** (OOS Sharpe / IS Sharpe) measures overfitting:
- \> 0.5: Good generalization
- 0.3 - 0.5: Acceptable
- < 0.3: Likely overfit

## TradingView Setup

### Pine Script Installation
1. Open TradingView and go to Pine Script Editor
2. Copy the contents of `pinescript/adaptive_vwap_vp_strategy.pine`
3. Click "Add to Chart"
4. Configure parameters in the strategy settings to match your Python config

### What the Chart Shows
- **Yellow line**: Session-anchored VWAP
- **Blue bands**: VWAP ±1σ deviation (primary entry zones)
- **Purple bands**: VWAP ±2σ deviation (extreme zones)
- **Orange dots**: POC (Point of Control)
- **Red crosses**: VAH (Value Area High)
- **Green crosses**: VAL (Value Area Low)
- **Green/Red labels**: Entry signals with full reasoning
- **Info table**: Real-time regime, ADX, VWAP slope, volume ratio
- **Background**: Green tint = uptrend, Red tint = downtrend

### Setting Up TradingView Alerts
1. On the chart, click "Alerts" (clock icon)
2. Condition: Select the strategy → "Long Signal" or "Short Signal"
3. Actions: Enable "Webhook URL"
4. Set webhook URL to your bot's endpoint
5. Message format is pre-configured as JSON

### Webhook Integration
The Python bot can receive TradingView alerts via webhook. Set up a simple server:

```python
# Example webhook receiver (Flask)
from flask import Flask, request
app = Flask(__name__)

@app.route('/tv-webhook', methods=['POST'])
def webhook():
    data = request.json
    print(f"Signal: {data}")
    # Forward to trading bot...
    return 'OK', 200
```

## Configuration

All parameters are in `config/settings.py`. Key groups:

| Group | Parameter | Default | Description |
|-------|-----------|---------|-------------|
| VWAP | dev_1 | 1.0 | First deviation band |
| VWAP | slope_period | 20 | Slope calculation lookback |
| VP | lookback_bars | 96 | Volume profile window (96*15m=24h) |
| VP | value_area_pct | 70% | Standard value area |
| Regime | adx_trend_threshold | 25 | ADX above = trending |
| Entry | mr_vp_proximity_pct | 0.5% | How close to VP level |
| Entry | bo_volume_surge | 2.0x | Volume surge for breakout |
| Risk | risk_per_trade_pct | 1% | Equity risked per trade |
| Risk | sl_atr_multiplier | 2.0 | Stop loss distance |
| Risk | tp_atr_multiplier | 3.0 | Take profit distance |

## Backtest Output Metrics

| Metric | Description |
|--------|-------------|
| Total Return | Cumulative return over backtest period |
| Sharpe Ratio | Risk-adjusted return (annualized) |
| Sortino Ratio | Downside risk-adjusted return |
| Max Drawdown | Largest peak-to-trough decline |
| Calmar Ratio | Return / Max Drawdown |
| Win Rate | Percentage of profitable trades |
| Profit Factor | Gross profit / Gross loss |
| Expectancy | Average P&L per trade |
| Monte Carlo 95% CI | Confidence interval from 1000 simulations |

## Running Tests

```bash
pip install pytest
python -m pytest trading_bot/tests/ -v
```

## Important Warnings

1. **No guaranteed profits**: This is a research tool, not a money printer
2. **Backtest ≠ Live**: Real markets have latency, partial fills, and liquidity gaps
3. **Start small**: Paper trade first, then use minimal capital
4. **Monitor constantly**: Automated doesn't mean unsupervised
5. **API key security**: Never commit API keys. Use environment variables
6. **Tax implications**: Consult a tax professional for your jurisdiction
7. **Exchange risk**: Exchange outages, API changes, and regulatory actions can affect trading
