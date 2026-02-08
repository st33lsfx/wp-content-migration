"""
Core technical indicators: VWAP, Volume Profile, regime detection, and helpers.
All indicators are vectorized with numpy/pandas for backtest performance.
"""

import numpy as np
import pandas as pd
from typing import Optional
from dataclasses import dataclass


@dataclass
class VWAPResult:
    """VWAP calculation results."""
    vwap: np.ndarray
    upper_1: np.ndarray  # +1 std dev
    lower_1: np.ndarray  # -1 std dev
    upper_2: np.ndarray  # +2 std dev
    lower_2: np.ndarray  # -2 std dev
    upper_3: np.ndarray  # +3 std dev
    lower_3: np.ndarray  # -3 std dev
    slope: np.ndarray  # VWAP slope (rate of change)


@dataclass
class VolumeProfileResult:
    """Volume Profile calculation results for each bar."""
    poc: np.ndarray  # Point of Control price
    vah: np.ndarray  # Value Area High
    val: np.ndarray  # Value Area Low
    hvn_prices: list  # High Volume Nodes (list of arrays per bar)
    lvn_prices: list  # Low Volume Nodes


@dataclass
class RegimeResult:
    """Market regime detection results."""
    regime: np.ndarray  # 1=trending_up, -1=trending_down, 0=ranging
    adx: np.ndarray
    volatility: np.ndarray
    regime_strength: np.ndarray  # 0 to 1


def calculate_vwap(
    df: pd.DataFrame,
    session_reset_hour: int = 0,
    dev_1: float = 1.0,
    dev_2: float = 2.0,
    dev_3: float = 3.0,
    slope_period: int = 20,
) -> VWAPResult:
    """
    Calculate session-anchored VWAP with deviation bands.

    VWAP = Cumulative(Typical Price * Volume) / Cumulative(Volume)
    Deviations use rolling standard deviation of (price - VWAP).
    """
    n = len(df)
    typical_price = (df["high"].values + df["low"].values + df["close"].values) / 3.0
    volume = df["volume"].values

    # Identify session boundaries
    hours = pd.to_datetime(df["timestamp"], unit="ms", utc=True).dt.hour.values
    session_starts = np.zeros(n, dtype=bool)
    session_starts[0] = True
    for i in range(1, n):
        if hours[i] == session_reset_hour and hours[i - 1] != session_reset_hour:
            session_starts[i] = True

    # Calculate cumulative VWAP per session
    vwap = np.zeros(n)
    cum_tp_vol = 0.0
    cum_vol = 0.0
    cum_tp_sq_vol = 0.0

    upper_1 = np.zeros(n)
    lower_1 = np.zeros(n)
    upper_2 = np.zeros(n)
    lower_2 = np.zeros(n)
    upper_3 = np.zeros(n)
    lower_3 = np.zeros(n)

    for i in range(n):
        if session_starts[i]:
            cum_tp_vol = 0.0
            cum_vol = 0.0
            cum_tp_sq_vol = 0.0

        tp = typical_price[i]
        v = volume[i]

        cum_tp_vol += tp * v
        cum_vol += v
        cum_tp_sq_vol += tp * tp * v

        if cum_vol > 0:
            vwap[i] = cum_tp_vol / cum_vol
            # Variance = E[X^2] - E[X]^2
            variance = max(0, (cum_tp_sq_vol / cum_vol) - (vwap[i] ** 2))
            std = np.sqrt(variance)
        else:
            vwap[i] = tp
            std = 0.0

        upper_1[i] = vwap[i] + dev_1 * std
        lower_1[i] = vwap[i] - dev_1 * std
        upper_2[i] = vwap[i] + dev_2 * std
        lower_2[i] = vwap[i] - dev_2 * std
        upper_3[i] = vwap[i] + dev_3 * std
        lower_3[i] = vwap[i] - dev_3 * std

    # Calculate VWAP slope
    slope = np.zeros(n)
    if n > slope_period:
        for i in range(slope_period, n):
            if vwap[i - slope_period] != 0:
                slope[i] = (vwap[i] - vwap[i - slope_period]) / (
                    vwap[i - slope_period] * slope_period
                )

    return VWAPResult(
        vwap=vwap,
        upper_1=upper_1,
        lower_1=lower_1,
        upper_2=upper_2,
        lower_2=lower_2,
        upper_3=upper_3,
        lower_3=lower_3,
        slope=slope,
    )


def calculate_volume_profile(
    df: pd.DataFrame,
    lookback_bars: int = 96,
    num_bins: int = 50,
    value_area_pct: float = 0.70,
    volume_avg_period: int = 20,
    hvn_threshold: float = 0.7,
    lvn_threshold: float = 0.3,
) -> VolumeProfileResult:
    """
    Calculate rolling Volume Profile with POC, VAH, VAL.

    For each bar, looks back N bars, bins price by volume,
    finds the Point of Control and Value Area.
    """
    n = len(df)
    high = df["high"].values
    low = df["low"].values
    close = df["close"].values
    volume = df["volume"].values

    poc = np.full(n, np.nan)
    vah = np.full(n, np.nan)
    val = np.full(n, np.nan)
    hvn_prices = [np.array([]) for _ in range(n)]
    lvn_prices = [np.array([]) for _ in range(n)]

    for i in range(lookback_bars, n):
        start = i - lookback_bars
        # Price range for binning
        period_high = np.max(high[start:i + 1])
        period_low = np.min(low[start:i + 1])

        if period_high == period_low:
            poc[i] = close[i]
            vah[i] = close[i]
            val[i] = close[i]
            continue

        # Create price bins
        bin_edges = np.linspace(period_low, period_high, num_bins + 1)
        bin_centers = (bin_edges[:-1] + bin_edges[1:]) / 2
        bin_volumes = np.zeros(num_bins)

        # Distribute volume across bins each bar touches
        for j in range(start, i + 1):
            bar_low = low[j]
            bar_high = high[j]
            bar_vol = volume[j]

            # Find which bins this bar spans
            low_bin = np.searchsorted(bin_edges, bar_low, side="right") - 1
            high_bin = np.searchsorted(bin_edges, bar_high, side="right") - 1
            low_bin = max(0, min(low_bin, num_bins - 1))
            high_bin = max(0, min(high_bin, num_bins - 1))

            # Distribute volume evenly across spanned bins
            num_spanned = high_bin - low_bin + 1
            if num_spanned > 0:
                vol_per_bin = bar_vol / num_spanned
                bin_volumes[low_bin:high_bin + 1] += vol_per_bin

        # POC = price bin with highest volume
        poc_idx = np.argmax(bin_volumes)
        poc[i] = bin_centers[poc_idx]

        # Value Area: expand outward from POC until value_area_pct of total volume
        total_vol = np.sum(bin_volumes)
        if total_vol == 0:
            vah[i] = period_high
            val[i] = period_low
            continue

        va_vol = bin_volumes[poc_idx]
        va_low_idx = poc_idx
        va_high_idx = poc_idx

        while va_vol / total_vol < value_area_pct:
            # Expand in direction of higher volume
            can_go_up = va_high_idx < num_bins - 1
            can_go_down = va_low_idx > 0

            if not can_go_up and not can_go_down:
                break

            up_vol = bin_volumes[va_high_idx + 1] if can_go_up else 0
            down_vol = bin_volumes[va_low_idx - 1] if can_go_down else 0

            if up_vol >= down_vol and can_go_up:
                va_high_idx += 1
                va_vol += bin_volumes[va_high_idx]
            elif can_go_down:
                va_low_idx -= 1
                va_vol += bin_volumes[va_low_idx]
            else:
                va_high_idx += 1
                va_vol += bin_volumes[va_high_idx]

        vah[i] = bin_centers[min(va_high_idx, num_bins - 1)]
        val[i] = bin_centers[max(va_low_idx, 0)]

        # Identify HVN and LVN
        max_bin_vol = np.max(bin_volumes)
        if max_bin_vol > 0:
            norm_vols = bin_volumes / max_bin_vol
            hvn_mask = norm_vols >= hvn_threshold
            lvn_mask = (norm_vols <= lvn_threshold) & (norm_vols > 0)
            hvn_prices[i] = bin_centers[hvn_mask]
            lvn_prices[i] = bin_centers[lvn_mask]

    return VolumeProfileResult(
        poc=poc, vah=vah, val=val,
        hvn_prices=hvn_prices, lvn_prices=lvn_prices,
    )


def calculate_atr(
    df: pd.DataFrame, period: int = 14
) -> np.ndarray:
    """Calculate Average True Range."""
    high = df["high"].values
    low = df["low"].values
    close = df["close"].values
    n = len(df)

    tr = np.zeros(n)
    tr[0] = high[0] - low[0]
    for i in range(1, n):
        tr[i] = max(
            high[i] - low[i],
            abs(high[i] - close[i - 1]),
            abs(low[i] - close[i - 1]),
        )

    atr = np.zeros(n)
    # SMA for initial value
    if n >= period:
        atr[period - 1] = np.mean(tr[:period])
        # EMA-style smoothing
        for i in range(period, n):
            atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period
    return atr


def calculate_adx(df: pd.DataFrame, period: int = 14) -> np.ndarray:
    """Calculate Average Directional Index."""
    high = df["high"].values
    low = df["low"].values
    close = df["close"].values
    n = len(df)

    plus_dm = np.zeros(n)
    minus_dm = np.zeros(n)
    tr = np.zeros(n)

    for i in range(1, n):
        up_move = high[i] - high[i - 1]
        down_move = low[i - 1] - low[i]

        plus_dm[i] = up_move if (up_move > down_move and up_move > 0) else 0
        minus_dm[i] = down_move if (down_move > up_move and down_move > 0) else 0

        tr[i] = max(
            high[i] - low[i],
            abs(high[i] - close[i - 1]),
            abs(low[i] - close[i - 1]),
        )

    # Smooth with Wilder's method
    smoothed_tr = np.zeros(n)
    smoothed_plus = np.zeros(n)
    smoothed_minus = np.zeros(n)

    if n > period:
        smoothed_tr[period] = np.sum(tr[1:period + 1])
        smoothed_plus[period] = np.sum(plus_dm[1:period + 1])
        smoothed_minus[period] = np.sum(minus_dm[1:period + 1])

        for i in range(period + 1, n):
            smoothed_tr[i] = smoothed_tr[i - 1] - (smoothed_tr[i - 1] / period) + tr[i]
            smoothed_plus[i] = smoothed_plus[i - 1] - (smoothed_plus[i - 1] / period) + plus_dm[i]
            smoothed_minus[i] = smoothed_minus[i - 1] - (smoothed_minus[i - 1] / period) + minus_dm[i]

    # DI+ and DI-
    plus_di = np.zeros(n)
    minus_di = np.zeros(n)
    dx = np.zeros(n)

    for i in range(period, n):
        if smoothed_tr[i] > 0:
            plus_di[i] = 100 * smoothed_plus[i] / smoothed_tr[i]
            minus_di[i] = 100 * smoothed_minus[i] / smoothed_tr[i]
        di_sum = plus_di[i] + minus_di[i]
        if di_sum > 0:
            dx[i] = 100 * abs(plus_di[i] - minus_di[i]) / di_sum

    # ADX = smoothed DX
    adx = np.zeros(n)
    start = 2 * period
    if n > start:
        adx[start] = np.mean(dx[period:start + 1])
        for i in range(start + 1, n):
            adx[i] = (adx[i - 1] * (period - 1) + dx[i]) / period

    return adx


def calculate_bollinger_width(
    df: pd.DataFrame, period: int = 20, std_mult: float = 2.0
) -> np.ndarray:
    """Calculate Bollinger Band width (upper - lower) / middle."""
    close = df["close"].values
    n = len(close)
    width = np.zeros(n)

    for i in range(period - 1, n):
        window = close[i - period + 1:i + 1]
        mean = np.mean(window)
        std = np.std(window, ddof=1)
        if mean > 0:
            upper = mean + std_mult * std
            lower = mean - std_mult * std
            width[i] = (upper - lower) / mean

    return width


def detect_regime(
    df: pd.DataFrame,
    vwap_result: VWAPResult,
    adx_period: int = 14,
    adx_trend_threshold: float = 25.0,
    volatility_period: int = 20,
    bb_width_ranging: float = 0.03,
    bb_width_trending: float = 0.06,
    smoothing_bars: int = 4,
) -> RegimeResult:
    """
    Detect market regime using multiple confirmations:
    1. ADX for trend strength
    2. Bollinger Band width for volatility
    3. VWAP slope for direction

    Returns: regime (1=trending_up, -1=trending_down, 0=ranging)
    """
    n = len(df)
    close = df["close"].values

    adx = calculate_adx(df, adx_period)
    bb_width = calculate_bollinger_width(df, volatility_period)

    raw_regime = np.zeros(n, dtype=int)
    regime_strength = np.zeros(n)

    for i in range(max(adx_period * 2, volatility_period), n):
        is_trending_adx = adx[i] > adx_trend_threshold
        is_trending_vol = bb_width[i] > bb_width_trending
        is_ranging_vol = bb_width[i] < bb_width_ranging

        # Trend direction from VWAP slope and price position
        vwap_slope = vwap_result.slope[i]
        price_above_vwap = close[i] > vwap_result.vwap[i]

        if is_trending_adx and (is_trending_vol or not is_ranging_vol):
            if vwap_slope > 0 and price_above_vwap:
                raw_regime[i] = 1  # Trending up
            elif vwap_slope < 0 and not price_above_vwap:
                raw_regime[i] = -1  # Trending down
            else:
                raw_regime[i] = 0  # Ambiguous -> ranging
        else:
            raw_regime[i] = 0  # Ranging

        # Regime strength (0-1)
        adx_strength = min(adx[i] / 50.0, 1.0)
        vol_strength = min(bb_width[i] / 0.10, 1.0)
        regime_strength[i] = (adx_strength + vol_strength) / 2.0

    # Smooth regime to prevent whipsawing
    regime = np.zeros(n, dtype=int)
    current_regime = 0
    regime_count = 0

    for i in range(n):
        if raw_regime[i] == current_regime:
            regime_count += 1
        else:
            regime_count = 1

        if regime_count >= smoothing_bars:
            current_regime = raw_regime[i]

        regime[i] = current_regime

    return RegimeResult(
        regime=regime,
        adx=adx,
        volatility=bb_width,
        regime_strength=regime_strength,
    )


def calculate_volume_metrics(
    df: pd.DataFrame, avg_period: int = 20
) -> dict[str, np.ndarray]:
    """Calculate volume-related metrics."""
    volume = df["volume"].values
    n = len(volume)

    # Rolling average volume
    vol_avg = np.zeros(n)
    for i in range(avg_period, n):
        vol_avg[i] = np.mean(volume[i - avg_period:i])

    # Volume ratio (current / average)
    vol_ratio = np.zeros(n)
    for i in range(avg_period, n):
        if vol_avg[i] > 0:
            vol_ratio[i] = volume[i] / vol_avg[i]

    # Volume delta approximation (using close vs open as proxy)
    close = df["close"].values
    open_ = df["open"].values
    vol_delta = np.zeros(n)
    for i in range(n):
        if close[i] >= open_[i]:
            # Bullish bar: estimate more buying volume
            bar_range = df["high"].values[i] - df["low"].values[i]
            if bar_range > 0:
                buy_pct = (close[i] - df["low"].values[i]) / bar_range
            else:
                buy_pct = 0.5
            vol_delta[i] = volume[i] * (2 * buy_pct - 1)
        else:
            bar_range = df["high"].values[i] - df["low"].values[i]
            if bar_range > 0:
                buy_pct = (close[i] - df["low"].values[i]) / bar_range
            else:
                buy_pct = 0.5
            vol_delta[i] = volume[i] * (2 * buy_pct - 1)

    # Cumulative volume delta
    cum_vol_delta = np.cumsum(vol_delta)

    return {
        "vol_avg": vol_avg,
        "vol_ratio": vol_ratio,
        "vol_delta": vol_delta,
        "cum_vol_delta": cum_vol_delta,
    }
