"""
Configuration settings for the Adaptive VWAP-VP Trading System.
All parameters are designed for walk-forward optimization.
"""

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class DataConfig:
    """Data source configuration."""
    exchange: str = "binance"
    symbol: str = "BTC/USDT"
    market_type: str = "future"  # 'spot' or 'future'
    timeframe: str = "15m"
    tick_timeframe: str = "1m"  # For volume profile granularity
    lookback_days: int = 1825  # ~5 years
    data_dir: str = "data"


@dataclass
class VWAPConfig:
    """VWAP indicator parameters (optimizable)."""
    # Session anchoring
    session_reset_hour_utc: int = 0  # Daily VWAP reset at midnight UTC
    # Deviation bands (standard deviations)
    dev_1: float = 1.0
    dev_2: float = 2.0
    dev_3: float = 3.0
    # Slope calculation period (bars)
    slope_period: int = 20
    # VWAP slope threshold for trend detection
    slope_trend_threshold: float = 0.0002


@dataclass
class VolumeProfileConfig:
    """Volume Profile parameters (optimizable)."""
    # Profile lookback period (bars for fixed-range VP)
    lookback_bars: int = 96  # 96 * 15min = 24 hours
    # Number of price bins for volume distribution
    num_bins: int = 50
    # Value Area percentage (standard is 70%)
    value_area_pct: float = 0.70
    # Volume spike multiplier (vs rolling average)
    volume_spike_multiplier: float = 2.0
    # Rolling volume average period
    volume_avg_period: int = 20
    # High Volume Node threshold (% of max bin volume)
    hvn_threshold: float = 0.7
    # Low Volume Node threshold
    lvn_threshold: float = 0.3


@dataclass
class RegimeConfig:
    """Market regime detection parameters (optimizable)."""
    # ADX period for trend strength
    adx_period: int = 14
    # ADX threshold: above = trending, below = ranging
    adx_trend_threshold: float = 25.0
    # Volatility lookback for regime detection
    volatility_period: int = 20
    # Bollinger Band width threshold for volatility regime
    bb_width_ranging_threshold: float = 0.03
    bb_width_trending_threshold: float = 0.06
    # Regime smoothing (minimum bars before switching)
    regime_smoothing_bars: int = 4


@dataclass
class EntryConfig:
    """Entry signal parameters (optimizable)."""
    # --- Mean Reversion (Ranging Regime) ---
    # Enter long at VWAP - N deviations
    mr_long_dev: float = 1.0
    # Enter short at VWAP + N deviations
    mr_short_dev: float = 1.0
    # Require price near VP support (within N% of VAL/POC)
    mr_vp_proximity_pct: float = 0.005  # 0.5%
    # Minimum volume confirmation multiplier
    mr_volume_confirm: float = 1.2

    # --- Breakout (Trending Regime) ---
    # Breakout above VAH for long
    bo_volume_surge: float = 2.0  # Volume must be 2x average
    # Breakout confirmation bars
    bo_confirm_bars: int = 2
    # VWAP slope must confirm direction
    bo_require_vwap_slope: bool = True

    # --- Common ---
    # Minimum bars between trades (prevent overtrading)
    min_bars_between_trades: int = 4
    # Maximum concurrent positions
    max_positions: int = 1


@dataclass
class RiskConfig:
    """Risk management parameters."""
    # Capital
    initial_capital: float = 10000.0
    # Per-trade risk
    risk_per_trade_pct: float = 0.01  # 1% of equity per trade
    max_risk_per_trade_pct: float = 0.02  # Hard cap at 2%
    # Position sizing
    max_position_pct: float = 0.25  # Max 25% of capital in one position
    max_leverage: float = 5.0  # Max 5x leverage
    # Stop loss / Take profit
    atr_period: int = 14
    sl_atr_multiplier: float = 2.0
    tp_atr_multiplier: float = 3.0  # 1.5:1 R:R minimum
    # Trailing stop
    trailing_stop_enabled: bool = True
    trailing_stop_activation_atr: float = 1.5  # Activate after 1.5 ATR profit
    trailing_stop_distance_atr: float = 1.0
    # Daily limits
    max_daily_loss_pct: float = 0.03  # 3% daily loss limit
    max_daily_trades: int = 10
    # Drawdown circuit breaker
    max_drawdown_pct: float = 0.15  # 15% max drawdown -> halt trading
    drawdown_cooldown_hours: int = 24


@dataclass
class BacktestConfig:
    """Backtesting parameters."""
    # Fees
    maker_fee_pct: float = 0.0002  # 0.02% Binance futures maker
    taker_fee_pct: float = 0.0004  # 0.04% taker
    # Slippage simulation
    slippage_pct: float = 0.0001  # 0.01% average slippage
    # Walk-forward optimization
    wfo_train_months: int = 6
    wfo_test_months: int = 2
    wfo_step_months: int = 2  # Rolling window step
    # Monte Carlo
    mc_simulations: int = 1000
    mc_confidence_level: float = 0.95
    # Optimization
    optimization_metric: str = "sharpe_ratio"  # Target metric
    optimization_method: str = "differential_evolution"


@dataclass
class ExecutionConfig:
    """Live/paper trading execution config."""
    mode: str = "paper"  # 'paper' or 'live'
    api_key: str = ""
    api_secret: str = ""
    # Order execution
    order_type: str = "limit"  # 'limit' or 'market'
    limit_offset_pct: float = 0.0001  # Limit order offset from signal price
    order_timeout_seconds: int = 30
    # Webhook
    webhook_enabled: bool = False
    webhook_url: str = ""
    # Logging
    log_level: str = "INFO"
    log_file: str = "trading_bot.log"
    # TradingView alerts
    tv_alerts_enabled: bool = False
    tv_webhook_url: str = ""


@dataclass
class SystemConfig:
    """Master configuration combining all sub-configs."""
    data: DataConfig = field(default_factory=DataConfig)
    vwap: VWAPConfig = field(default_factory=VWAPConfig)
    volume_profile: VolumeProfileConfig = field(default_factory=VolumeProfileConfig)
    regime: RegimeConfig = field(default_factory=RegimeConfig)
    entry: EntryConfig = field(default_factory=EntryConfig)
    risk: RiskConfig = field(default_factory=RiskConfig)
    backtest: BacktestConfig = field(default_factory=BacktestConfig)
    execution: ExecutionConfig = field(default_factory=ExecutionConfig)


# Optimizable parameter ranges for walk-forward optimization
OPTIMIZATION_RANGES = {
    "vwap.slope_period": (10, 40),
    "vwap.slope_trend_threshold": (0.00005, 0.001),
    "vwap.dev_1": (0.5, 2.0),
    "volume_profile.lookback_bars": (48, 192),
    "volume_profile.num_bins": (30, 100),
    "volume_profile.value_area_pct": (0.60, 0.80),
    "volume_profile.volume_spike_multiplier": (1.5, 3.0),
    "regime.adx_trend_threshold": (18.0, 35.0),
    "regime.bb_width_ranging_threshold": (0.015, 0.05),
    "entry.mr_long_dev": (0.5, 2.0),
    "entry.mr_short_dev": (0.5, 2.0),
    "entry.mr_vp_proximity_pct": (0.002, 0.01),
    "entry.bo_volume_surge": (1.5, 3.5),
    "entry.bo_confirm_bars": (1, 4),
    "risk.sl_atr_multiplier": (1.0, 3.5),
    "risk.tp_atr_multiplier": (2.0, 5.0),
    "risk.trailing_stop_activation_atr": (1.0, 2.5),
    "risk.trailing_stop_distance_atr": (0.5, 1.5),
}
