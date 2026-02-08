"""
Unit tests for the backtesting engine.
"""

import numpy as np
import pandas as pd
import pytest

from trading_bot.config.settings import SystemConfig
from trading_bot.backtesting.engine import BacktestEngine
from trading_bot.strategies.vwap_vp_adaptive import AdaptiveVWAPVPStrategy
from trading_bot.risk.risk_manager import RiskManager


def make_sample_data(n: int = 1000, seed: int = 42) -> pd.DataFrame:
    """Generate sample OHLCV data for testing."""
    rng = np.random.default_rng(seed)
    returns = rng.normal(0, 0.003, n)
    close = 50000 * np.exp(np.cumsum(returns))
    noise = rng.uniform(0.001, 0.005, n)
    high = close * (1 + noise)
    low = close * (1 - noise)
    open_ = close * (1 + rng.normal(0, 0.001, n))
    volume = rng.uniform(100, 1000, n)
    # Add some volume spikes
    spike_indices = rng.choice(n, size=n // 20, replace=False)
    volume[spike_indices] *= 3

    start_ts = 1700000000000
    timestamps = start_ts + np.arange(n) * 900_000

    return pd.DataFrame({
        "timestamp": timestamps,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
    })


class TestBacktestEngine:
    def test_backtest_runs(self):
        config = SystemConfig()
        config.risk.initial_capital = 10000
        data = make_sample_data(500)

        engine = BacktestEngine(config)
        result = engine.run(data)

        assert result is not None
        assert len(result.equity_curve) > 0
        assert result.metrics.final_equity > 0

    def test_equity_curve_length(self):
        config = SystemConfig()
        data = make_sample_data(500)
        engine = BacktestEngine(config)
        result = engine.run(data)

        assert len(result.equity_curve) == 500

    def test_drawdown_bounded(self):
        config = SystemConfig()
        data = make_sample_data(500)
        engine = BacktestEngine(config)
        result = engine.run(data)

        assert np.all(result.drawdown_curve >= 0)
        assert np.all(result.drawdown_curve <= 1)

    def test_monte_carlo(self):
        config = SystemConfig()
        data = make_sample_data(500)
        engine = BacktestEngine(config)
        result = engine.run(data)

        mc = engine.monte_carlo_simulation(
            result.trades, config.risk.initial_capital,
            num_simulations=100,
        )

        assert "prob_profitable" in mc
        assert "median_return" in mc
        assert 0 <= mc["prob_profitable"] <= 1


class TestRiskManager:
    def test_position_sizing(self):
        config = SystemConfig()
        config.risk.initial_capital = 10000
        config.risk.risk_per_trade_pct = 0.01
        rm = RiskManager(config)

        from trading_bot.strategies.vwap_vp_adaptive import Signal, SignalType, SignalReason
        signal = Signal(
            bar_index=0,
            signal_type=SignalType.LONG,
            reason=SignalReason.MR_VWAP_LOW_BOUNCE,
            entry_price=50000,
            stop_loss=49000,
            take_profit=53000,
            position_size=0,
            confidence=0.8,
            regime=0,
            metadata={},
        )

        size = rm.calculate_position_size(signal, 10000)
        # Risk = $100 (1% of $10k)
        # SL distance = $1000 (2% of $50k)
        # Position value = $100 / 0.02 = $5000
        # Scaled by 0.8 confidence
        assert size > 0
        # Position shouldn't exceed max position
        max_val = 10000 * config.risk.max_position_pct * config.risk.max_leverage
        assert size * 50000 <= max_val * 1.01  # Small tolerance

    def test_daily_loss_limit(self):
        config = SystemConfig()
        config.risk.max_daily_loss_pct = 0.03
        config.risk.initial_capital = 10000
        rm = RiskManager(config)
        rm.state.daily_pnl = -400  # Already lost $400 (4%)

        from trading_bot.strategies.vwap_vp_adaptive import Signal, SignalType, SignalReason
        signal = Signal(
            bar_index=0, signal_type=SignalType.LONG,
            reason=SignalReason.MR_VWAP_LOW_BOUNCE,
            entry_price=50000, stop_loss=49000, take_profit=53000,
            position_size=0, confidence=0.8, regime=0, metadata={},
        )

        can_open, reason = rm.can_open_position(signal, bar_day=1)
        assert not can_open
        assert "Daily loss limit" in reason
