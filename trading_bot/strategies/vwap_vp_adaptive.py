"""
Adaptive VWAP + Volume Profile Strategy

Regime-adaptive strategy that switches between:
- Mean Reversion mode (ranging markets): Enter at VWAP deviations near VP levels
- Breakout mode (trending markets): Enter on VP breakouts with volume confirmation

This is the core signal generation engine.
"""

import numpy as np
import pandas as pd
import logging
from dataclasses import dataclass
from enum import Enum
from typing import Optional

from ..core.indicators import (
    calculate_vwap,
    calculate_volume_profile,
    calculate_atr,
    detect_regime,
    calculate_volume_metrics,
    VWAPResult,
    VolumeProfileResult,
    RegimeResult,
)
from ..config.settings import SystemConfig

logger = logging.getLogger(__name__)


class SignalType(Enum):
    LONG = 1
    SHORT = -1
    FLAT = 0


class SignalReason(Enum):
    MR_VWAP_LOW_BOUNCE = "Mean Reversion: Price at VWAP lower band near VAL/POC"
    MR_VWAP_HIGH_BOUNCE = "Mean Reversion: Price at VWAP upper band near VAH/POC"
    BO_ABOVE_VAH = "Breakout: Price broke above VAH with volume surge"
    BO_BELOW_VAL = "Breakout: Price broke below VAL with volume surge"
    EXIT_SL = "Stop Loss hit"
    EXIT_TP = "Take Profit hit"
    EXIT_TRAILING = "Trailing Stop hit"
    EXIT_REGIME_CHANGE = "Regime changed"
    EXIT_TIME = "Max hold time exceeded"
    NONE = "No signal"


@dataclass
class Signal:
    bar_index: int
    signal_type: SignalType
    reason: SignalReason
    entry_price: float
    stop_loss: float
    take_profit: float
    position_size: float  # In base currency units
    confidence: float  # 0-1
    regime: int  # Current regime
    metadata: dict  # Additional info for logging


@dataclass
class IndicatorState:
    """Pre-computed indicator values for the strategy."""
    vwap: VWAPResult
    vp: VolumeProfileResult
    regime: RegimeResult
    atr: np.ndarray
    vol_metrics: dict


class AdaptiveVWAPVPStrategy:
    """
    The main strategy class. Generates entry/exit signals based on
    VWAP, Volume Profile, and market regime.
    """

    def __init__(self, config: SystemConfig):
        self.config = config

    def compute_indicators(self, df: pd.DataFrame) -> IndicatorState:
        """Pre-compute all indicators for the entire dataset."""
        cfg = self.config

        vwap = calculate_vwap(
            df,
            session_reset_hour=cfg.vwap.session_reset_hour_utc,
            dev_1=cfg.vwap.dev_1,
            dev_2=cfg.vwap.dev_2,
            dev_3=cfg.vwap.dev_3,
            slope_period=cfg.vwap.slope_period,
        )

        vp = calculate_volume_profile(
            df,
            lookback_bars=cfg.volume_profile.lookback_bars,
            num_bins=cfg.volume_profile.num_bins,
            value_area_pct=cfg.volume_profile.value_area_pct,
            volume_avg_period=cfg.volume_profile.volume_avg_period,
            hvn_threshold=cfg.volume_profile.hvn_threshold,
            lvn_threshold=cfg.volume_profile.lvn_threshold,
        )

        regime = detect_regime(
            df,
            vwap,
            adx_period=cfg.regime.adx_period,
            adx_trend_threshold=cfg.regime.adx_trend_threshold,
            volatility_period=cfg.regime.volatility_period,
            bb_width_ranging=cfg.regime.bb_width_ranging_threshold,
            bb_width_trending=cfg.regime.bb_width_trending_threshold,
            smoothing_bars=cfg.regime.regime_smoothing_bars,
        )

        atr = calculate_atr(df, cfg.risk.atr_period)

        vol_metrics = calculate_volume_metrics(
            df, cfg.volume_profile.volume_avg_period
        )

        return IndicatorState(
            vwap=vwap, vp=vp, regime=regime, atr=atr, vol_metrics=vol_metrics
        )

    def generate_signals(
        self, df: pd.DataFrame, indicators: Optional[IndicatorState] = None
    ) -> list[Signal]:
        """
        Generate trading signals for the entire dataset.
        Returns a list of Signal objects.
        """
        if indicators is None:
            indicators = self.compute_indicators(df)

        cfg = self.config
        n = len(df)
        close = df["close"].values
        high = df["high"].values
        low = df["low"].values
        volume = df["volume"].values

        signals = []
        last_signal_bar = -cfg.entry.min_bars_between_trades

        # Warmup period
        warmup = max(
            cfg.volume_profile.lookback_bars,
            cfg.regime.adx_period * 3,
            cfg.vwap.slope_period * 2,
            cfg.risk.atr_period * 2,
        )

        for i in range(warmup, n):
            # Skip if too soon after last signal
            if i - last_signal_bar < cfg.entry.min_bars_between_trades:
                continue

            # Skip if indicators not ready
            if np.isnan(indicators.vp.poc[i]) or indicators.atr[i] == 0:
                continue

            regime = indicators.regime.regime[i]
            atr_val = indicators.atr[i]
            vwap_val = indicators.vwap.vwap[i]
            poc_val = indicators.vp.poc[i]
            vah_val = indicators.vp.vah[i]
            val_val = indicators.vp.val[i]
            vol_ratio = indicators.vol_metrics["vol_ratio"][i]
            vol_delta = indicators.vol_metrics["vol_delta"][i]

            signal = None

            if regime == 0:
                # RANGING: Mean Reversion mode
                signal = self._check_mean_reversion(
                    i, close, low, high, indicators, atr_val,
                    vwap_val, poc_val, vah_val, val_val,
                    vol_ratio, vol_delta,
                )
            else:
                # TRENDING: Breakout mode
                signal = self._check_breakout(
                    i, close, high, low, indicators, atr_val,
                    vwap_val, poc_val, vah_val, val_val,
                    vol_ratio, vol_delta, regime,
                )

            if signal is not None:
                signal.regime = regime
                signals.append(signal)
                last_signal_bar = i

        logger.info(
            f"Generated {len(signals)} signals "
            f"({sum(1 for s in signals if s.signal_type == SignalType.LONG)} long, "
            f"{sum(1 for s in signals if s.signal_type == SignalType.SHORT)} short)"
        )
        return signals

    def _check_mean_reversion(
        self, i, close, low, high, ind, atr, vwap, poc, vah, val,
        vol_ratio, vol_delta,
    ) -> Optional[Signal]:
        """Check for mean reversion entry signals in ranging market."""
        cfg = self.config
        price = close[i]

        # --- LONG: Price near VWAP lower band AND near VAL or POC ---
        near_vwap_low = price <= ind.vwap.lower_1[i]
        near_val = abs(price - val) / price < cfg.entry.mr_vp_proximity_pct
        near_poc_low = (
            abs(price - poc) / price < cfg.entry.mr_vp_proximity_pct
            and price < poc
        )
        volume_ok = vol_ratio >= cfg.entry.mr_volume_confirm
        # Volume delta should be turning positive (buyers stepping in)
        delta_positive = vol_delta > 0

        if near_vwap_low and (near_val or near_poc_low) and volume_ok:
            sl = price - cfg.risk.sl_atr_multiplier * atr
            tp = price + cfg.risk.tp_atr_multiplier * atr
            confidence = min(
                0.3
                + (0.2 if near_val else 0)
                + (0.2 if near_poc_low else 0)
                + (0.15 if delta_positive else 0)
                + (0.15 if vol_ratio > 1.5 else 0),
                1.0,
            )
            return Signal(
                bar_index=i,
                signal_type=SignalType.LONG,
                reason=SignalReason.MR_VWAP_LOW_BOUNCE,
                entry_price=price,
                stop_loss=sl,
                take_profit=tp,
                position_size=0,  # Calculated by risk manager
                confidence=confidence,
                regime=0,
                metadata={
                    "vwap": vwap, "poc": poc, "val": val,
                    "vol_ratio": vol_ratio, "vol_delta": vol_delta,
                    "atr": atr,
                },
            )

        # --- SHORT: Price near VWAP upper band AND near VAH or POC ---
        near_vwap_high = price >= ind.vwap.upper_1[i]
        near_vah = abs(price - vah) / price < cfg.entry.mr_vp_proximity_pct
        near_poc_high = (
            abs(price - poc) / price < cfg.entry.mr_vp_proximity_pct
            and price > poc
        )
        delta_negative = vol_delta < 0

        if near_vwap_high and (near_vah or near_poc_high) and volume_ok:
            sl = price + cfg.risk.sl_atr_multiplier * atr
            tp = price - cfg.risk.tp_atr_multiplier * atr
            confidence = min(
                0.3
                + (0.2 if near_vah else 0)
                + (0.2 if near_poc_high else 0)
                + (0.15 if delta_negative else 0)
                + (0.15 if vol_ratio > 1.5 else 0),
                1.0,
            )
            return Signal(
                bar_index=i,
                signal_type=SignalType.SHORT,
                reason=SignalReason.MR_VWAP_HIGH_BOUNCE,
                entry_price=price,
                stop_loss=sl,
                take_profit=tp,
                position_size=0,
                confidence=confidence,
                regime=0,
                metadata={
                    "vwap": vwap, "poc": poc, "vah": vah,
                    "vol_ratio": vol_ratio, "vol_delta": vol_delta,
                    "atr": atr,
                },
            )

        return None

    def _check_breakout(
        self, i, close, high, low, ind, atr, vwap, poc, vah, val,
        vol_ratio, vol_delta, regime,
    ) -> Optional[Signal]:
        """Check for breakout entry signals in trending market."""
        cfg = self.config
        price = close[i]

        # --- LONG BREAKOUT: Price above VAH + volume surge + uptrend ---
        if regime == 1:  # Trending up
            price_above_vah = price > vah
            volume_surge = vol_ratio >= cfg.entry.bo_volume_surge
            vwap_confirms = (
                not cfg.entry.bo_require_vwap_slope
                or ind.vwap.slope[i] > cfg.vwap.slope_trend_threshold
            )
            price_above_vwap = price > vwap

            # Confirmation: check previous bars also closed above VAH
            confirmed = True
            for j in range(1, cfg.entry.bo_confirm_bars + 1):
                if i - j >= 0 and close[i - j] <= ind.vp.vah[i - j]:
                    confirmed = False
                    break

            if (
                price_above_vah
                and volume_surge
                and vwap_confirms
                and price_above_vwap
                and confirmed
            ):
                sl = price - cfg.risk.sl_atr_multiplier * atr
                tp = price + cfg.risk.tp_atr_multiplier * atr
                confidence = min(
                    0.3
                    + (0.2 if volume_surge else 0)
                    + (0.2 if vwap_confirms else 0)
                    + (0.15 if vol_delta > 0 else 0)
                    + (0.15 if ind.regime.regime_strength[i] > 0.6 else 0),
                    1.0,
                )
                return Signal(
                    bar_index=i,
                    signal_type=SignalType.LONG,
                    reason=SignalReason.BO_ABOVE_VAH,
                    entry_price=price,
                    stop_loss=sl,
                    take_profit=tp,
                    position_size=0,
                    confidence=confidence,
                    regime=regime,
                    metadata={
                        "vwap": vwap, "poc": poc, "vah": vah,
                        "vol_ratio": vol_ratio, "vol_delta": vol_delta,
                        "atr": atr, "regime_strength": ind.regime.regime_strength[i],
                    },
                )

        # --- SHORT BREAKOUT: Price below VAL + volume surge + downtrend ---
        elif regime == -1:  # Trending down
            price_below_val = price < val
            volume_surge = vol_ratio >= cfg.entry.bo_volume_surge
            vwap_confirms = (
                not cfg.entry.bo_require_vwap_slope
                or ind.vwap.slope[i] < -cfg.vwap.slope_trend_threshold
            )
            price_below_vwap = price < vwap

            confirmed = True
            for j in range(1, cfg.entry.bo_confirm_bars + 1):
                if i - j >= 0 and close[i - j] >= ind.vp.val[i - j]:
                    confirmed = False
                    break

            if (
                price_below_val
                and volume_surge
                and vwap_confirms
                and price_below_vwap
                and confirmed
            ):
                sl = price + cfg.risk.sl_atr_multiplier * atr
                tp = price - cfg.risk.tp_atr_multiplier * atr
                confidence = min(
                    0.3
                    + (0.2 if volume_surge else 0)
                    + (0.2 if vwap_confirms else 0)
                    + (0.15 if vol_delta < 0 else 0)
                    + (0.15 if ind.regime.regime_strength[i] > 0.6 else 0),
                    1.0,
                )
                return Signal(
                    bar_index=i,
                    signal_type=SignalType.SHORT,
                    reason=SignalReason.BO_BELOW_VAL,
                    entry_price=price,
                    stop_loss=sl,
                    take_profit=tp,
                    position_size=0,
                    confidence=confidence,
                    regime=regime,
                    metadata={
                        "vwap": vwap, "poc": poc, "val": val,
                        "vol_ratio": vol_ratio, "vol_delta": vol_delta,
                        "atr": atr, "regime_strength": ind.regime.regime_strength[i],
                    },
                )

        return None
