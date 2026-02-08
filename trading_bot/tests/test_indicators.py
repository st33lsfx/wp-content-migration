"""
Unit tests for core indicators.
Run with: python -m pytest trading_bot/tests/ -v
"""

import numpy as np
import pandas as pd
import pytest

from trading_bot.core.indicators import (
    calculate_vwap,
    calculate_volume_profile,
    calculate_atr,
    calculate_adx,
    calculate_bollinger_width,
    detect_regime,
    calculate_volume_metrics,
)


def make_sample_data(n: int = 500, seed: int = 42) -> pd.DataFrame:
    """Generate sample OHLCV data for testing."""
    rng = np.random.default_rng(seed)

    # Random walk price
    returns = rng.normal(0, 0.002, n)
    close = 50000 * np.exp(np.cumsum(returns))

    # Generate OHLC from close
    noise = rng.uniform(0.001, 0.005, n)
    high = close * (1 + noise)
    low = close * (1 - noise)
    open_ = close * (1 + rng.normal(0, 0.001, n))

    volume = rng.uniform(100, 1000, n)

    # Timestamps: 15-minute intervals
    start_ts = 1700000000000  # some epoch ms
    timestamps = start_ts + np.arange(n) * 900_000

    return pd.DataFrame({
        "timestamp": timestamps,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
    })


class TestVWAP:
    def test_vwap_basic(self):
        df = make_sample_data(200)
        result = calculate_vwap(df)
        assert len(result.vwap) == 200
        assert np.all(np.isfinite(result.vwap))
        # VWAP should be between high and low generally
        assert np.all(result.vwap > 0)

    def test_vwap_bands(self):
        df = make_sample_data(200)
        result = calculate_vwap(df)
        # Upper bands should be above VWAP
        valid = result.upper_1 > 0
        assert np.all(result.upper_1[valid] >= result.vwap[valid])
        assert np.all(result.lower_1[valid] <= result.vwap[valid])

    def test_vwap_slope(self):
        df = make_sample_data(200)
        result = calculate_vwap(df, slope_period=10)
        # Slope should be computed after slope_period
        assert result.slope[0] == 0
        assert np.any(result.slope[15:] != 0)


class TestVolumeProfile:
    def test_vp_basic(self):
        df = make_sample_data(200)
        result = calculate_volume_profile(df, lookback_bars=50)
        # POC should be valid after lookback
        assert not np.isnan(result.poc[60])
        assert not np.isnan(result.vah[60])
        assert not np.isnan(result.val[60])

    def test_vp_value_area(self):
        df = make_sample_data(200)
        result = calculate_volume_profile(df, lookback_bars=50)
        # VAH should be > VAL
        valid = ~np.isnan(result.vah) & ~np.isnan(result.val)
        assert np.all(result.vah[valid] >= result.val[valid])

    def test_vp_poc_in_range(self):
        df = make_sample_data(200)
        result = calculate_volume_profile(df, lookback_bars=50)
        valid = ~np.isnan(result.poc)
        # POC should be within value area
        assert np.all(result.poc[valid] >= result.val[valid] - 1)
        assert np.all(result.poc[valid] <= result.vah[valid] + 1)


class TestATR:
    def test_atr_positive(self):
        df = make_sample_data(100)
        atr = calculate_atr(df, period=14)
        # ATR should be positive where computed
        assert np.all(atr[14:] >= 0)

    def test_atr_reasonable(self):
        df = make_sample_data(100)
        atr = calculate_atr(df, period=14)
        # ATR should be less than price
        close = df["close"].values
        assert np.all(atr[14:] < close[14:])


class TestADX:
    def test_adx_range(self):
        df = make_sample_data(200)
        adx = calculate_adx(df, period=14)
        valid = adx > 0
        assert np.all(adx[valid] >= 0)
        assert np.all(adx[valid] <= 100)


class TestRegime:
    def test_regime_values(self):
        df = make_sample_data(300)
        vwap = calculate_vwap(df)
        regime = detect_regime(df, vwap)
        # Regime should be -1, 0, or 1
        unique_regimes = set(regime.regime)
        assert unique_regimes.issubset({-1, 0, 1})

    def test_regime_strength(self):
        df = make_sample_data(300)
        vwap = calculate_vwap(df)
        regime = detect_regime(df, vwap)
        # Strength should be 0-1
        assert np.all(regime.regime_strength >= 0)
        assert np.all(regime.regime_strength <= 1)


class TestVolumeMetrics:
    def test_vol_ratio(self):
        df = make_sample_data(100)
        metrics = calculate_volume_metrics(df)
        # Volume ratio should be positive
        valid = metrics["vol_avg"] > 0
        assert np.all(metrics["vol_ratio"][valid] >= 0)
