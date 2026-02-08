"""
Live/Paper Trading Execution Module

Handles:
- Real-time data streaming
- Order execution via ccxt
- Paper trading simulation
- Webhook alerts (TradingView integration)
- State persistence
- Graceful shutdown
"""

import os
import json
import time
import signal
import logging
import requests
from datetime import datetime, timezone
from typing import Optional

import ccxt
import pandas as pd
import numpy as np

from ..config.settings import SystemConfig
from ..core.data_fetcher import DataFetcher
from ..strategies.vwap_vp_adaptive import (
    AdaptiveVWAPVPStrategy,
    SignalType,
)
from ..risk.risk_manager import RiskManager

logger = logging.getLogger(__name__)


class LiveTrader:
    """
    Live/paper trading execution engine.

    Polls for new candles, computes indicators, generates signals,
    and executes orders.
    """

    STATE_FILE = "trader_state.json"

    def __init__(self, config: SystemConfig):
        self.config = config
        self.data_fetcher = DataFetcher(config)
        self.strategy = AdaptiveVWAPVPStrategy(config)
        self.risk_mgr = RiskManager(config)
        self.running = False

        # State persistence directory
        self.state_dir = os.path.join(config.data.data_dir, "state")
        os.makedirs(self.state_dir, exist_ok=True)

        # Setup exchange for live trading
        if config.execution.mode == "live":
            self.exchange = self.data_fetcher.exchange
        else:
            self.exchange = None

        # Logging setup
        self._setup_logging()

    def _setup_logging(self):
        cfg = self.config.execution
        handler = logging.FileHandler(
            os.path.join(self.state_dir, cfg.log_file)
        )
        handler.setLevel(getattr(logging, cfg.log_level))
        formatter = logging.Formatter(
            "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
        )
        handler.setFormatter(formatter)
        logging.getLogger("trading_bot").addHandler(handler)

    def _save_state(self):
        """Save current state to disk for crash recovery."""
        state = {
            "equity": self.risk_mgr.state.equity,
            "peak_equity": self.risk_mgr.state.peak_equity,
            "positions": [
                {
                    "entry_bar": p.entry_bar,
                    "entry_price": p.entry_price,
                    "direction": p.direction,
                    "size": p.size,
                    "stop_loss": p.stop_loss,
                    "take_profit": p.take_profit,
                    "trailing_stop": p.trailing_stop,
                    "trailing_active": p.trailing_active,
                    "reason": p.reason,
                }
                for p in self.risk_mgr.state.positions
            ],
            "daily_pnl": self.risk_mgr.state.daily_pnl,
            "daily_trades": self.risk_mgr.state.daily_trades,
            "last_update": datetime.now(timezone.utc).isoformat(),
        }
        path = os.path.join(self.state_dir, self.STATE_FILE)
        with open(path, "w") as f:
            json.dump(state, f, indent=2)

    def _load_state(self) -> bool:
        """Load state from disk."""
        path = os.path.join(self.state_dir, self.STATE_FILE)
        if not os.path.exists(path):
            return False
        try:
            with open(path) as f:
                state = json.load(f)
            self.risk_mgr.state.equity = state["equity"]
            self.risk_mgr.state.peak_equity = state["peak_equity"]
            self.risk_mgr.state.daily_pnl = state["daily_pnl"]
            self.risk_mgr.state.daily_trades = state["daily_trades"]
            logger.info(f"Loaded state: equity=${state['equity']:,.2f}")
            return True
        except Exception as e:
            logger.error(f"Failed to load state: {e}")
            return False

    def _send_webhook(self, message: str, signal_data: Optional[dict] = None):
        """Send webhook notification."""
        cfg = self.config.execution
        if not cfg.webhook_enabled or not cfg.webhook_url:
            return

        payload = {
            "text": message,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if signal_data:
            payload["signal"] = signal_data

        try:
            resp = requests.post(
                cfg.webhook_url, json=payload, timeout=10
            )
            if resp.status_code != 200:
                logger.warning(f"Webhook failed: {resp.status_code}")
        except Exception as e:
            logger.warning(f"Webhook error: {e}")

    def _send_tv_alert(self, signal_data: dict):
        """Send alert to TradingView webhook for chart overlay."""
        cfg = self.config.execution
        if not cfg.tv_alerts_enabled or not cfg.tv_webhook_url:
            return

        try:
            resp = requests.post(
                cfg.tv_webhook_url, json=signal_data, timeout=10
            )
            logger.info(f"TV alert sent: {resp.status_code}")
        except Exception as e:
            logger.warning(f"TV alert error: {e}")

    def _execute_order(
        self, side: str, size: float, price: float
    ) -> Optional[dict]:
        """Execute an order on the exchange."""
        cfg = self.config
        symbol = cfg.data.symbol

        if cfg.execution.mode == "paper":
            # Paper trading: simulate order fill
            slippage = price * cfg.backtest.slippage_pct
            fill_price = price + slippage if side == "buy" else price - slippage
            order = {
                "id": f"paper_{int(time.time()*1000)}",
                "symbol": symbol,
                "side": side,
                "type": "market",
                "price": fill_price,
                "amount": size,
                "filled": size,
                "status": "closed",
                "timestamp": int(time.time() * 1000),
            }
            logger.info(
                f"PAPER ORDER: {side} {size:.6f} {symbol} @ ${fill_price:,.2f}"
            )
            return order

        # Live trading
        try:
            if cfg.execution.order_type == "market":
                order = self.exchange.create_order(
                    symbol, "market", side, size
                )
            else:
                # Limit order with offset
                offset = price * cfg.execution.limit_offset_pct
                limit_price = (
                    price + offset if side == "buy" else price - offset
                )
                order = self.exchange.create_order(
                    symbol, "limit", side, size, limit_price
                )

                # Wait for fill
                timeout = cfg.execution.order_timeout_seconds
                start = time.time()
                while time.time() - start < timeout:
                    order = self.exchange.fetch_order(order["id"], symbol)
                    if order["status"] == "closed":
                        break
                    time.sleep(1)

                # Cancel if not filled
                if order["status"] != "closed":
                    self.exchange.cancel_order(order["id"], symbol)
                    logger.warning(f"Order timed out, cancelled: {order['id']}")
                    # Fall back to market order
                    order = self.exchange.create_order(
                        symbol, "market", side, size
                    )

            logger.info(
                f"LIVE ORDER: {side} {size:.6f} {symbol} "
                f"@ ${order.get('price', 'N/A')}, "
                f"status={order['status']}"
            )
            return order

        except Exception as e:
            logger.error(f"Order execution failed: {e}")
            self._send_webhook(f"ORDER FAILED: {side} {size} {symbol}: {e}")
            return None

    def run(self):
        """
        Main trading loop. Runs continuously until interrupted.
        """
        logger.info("=" * 60)
        logger.info(
            f"Starting {'PAPER' if self.config.execution.mode == 'paper' else 'LIVE'} "
            f"trading: {self.config.data.symbol} {self.config.data.timeframe}"
        )
        logger.info(f"Initial capital: ${self.config.risk.initial_capital:,.2f}")
        logger.info("=" * 60)

        # Load previous state if available
        self._load_state()

        self.running = True

        # Graceful shutdown handler
        def shutdown(signum, frame):
            logger.info("Shutdown signal received, closing positions...")
            self.running = False

        signal.signal(signal.SIGINT, shutdown)
        signal.signal(signal.SIGTERM, shutdown)

        self._send_webhook(
            f"Bot started in {self.config.execution.mode} mode. "
            f"Capital: ${self.risk_mgr.state.equity:,.2f}"
        )

        # Timeframe to seconds mapping for sleep
        tf_seconds = {
            "1m": 60, "3m": 180, "5m": 300, "15m": 900,
            "30m": 1800, "1h": 3600, "4h": 14400,
        }
        sleep_time = tf_seconds.get(self.config.data.timeframe, 900)

        while self.running:
            try:
                self._trading_cycle()
                self._save_state()

                # Sleep until next candle
                now = time.time()
                next_candle = (int(now / sleep_time) + 1) * sleep_time
                wait = max(1, next_candle - now + 5)  # +5s buffer
                logger.debug(f"Sleeping {wait:.0f}s until next candle")

                # Sleep in chunks for responsive shutdown
                elapsed = 0
                while elapsed < wait and self.running:
                    time.sleep(min(10, wait - elapsed))
                    elapsed += 10

            except Exception as e:
                logger.error(f"Trading cycle error: {e}", exc_info=True)
                self._send_webhook(f"ERROR in trading cycle: {e}")
                time.sleep(60)  # Back off on errors

        # Shutdown: close positions
        if self.risk_mgr.state.positions:
            logger.info("Closing all positions on shutdown...")
            # Get current price
            try:
                df = self.data_fetcher.fetch_ohlcv(since_days=1)
                current_price = df["close"].iloc[-1]
                fee_pct = self.config.backtest.taker_fee_pct
                self.risk_mgr.force_close_all(
                    0, current_price, fee_pct, "Shutdown"
                )
            except Exception as e:
                logger.error(f"Error closing positions: {e}")

        self._save_state()
        logger.info(
            f"Bot stopped. Final equity: ${self.risk_mgr.state.equity:,.2f}"
        )
        self._send_webhook(
            f"Bot stopped. Final equity: ${self.risk_mgr.state.equity:,.2f}"
        )

    def _trading_cycle(self):
        """One iteration of the trading loop."""
        cfg = self.config

        # Fetch recent data (enough for indicator calculation)
        lookback_days = max(
            7,  # Minimum
            cfg.volume_profile.lookback_bars * 15 / (60 * 24) * 2,  # 2x VP lookback
        )
        df = self.data_fetcher.fetch_ohlcv(since_days=int(lookback_days))

        if len(df) < cfg.volume_profile.lookback_bars * 2:
            logger.warning("Not enough data for indicators, skipping cycle")
            return

        # Compute indicators
        indicators = self.strategy.compute_indicators(df)

        # Get latest signal
        signals = self.strategy.generate_signals(df, indicators)

        current_bar = len(df) - 1
        close = df["close"].values[current_bar]
        high = df["high"].values[current_bar]
        low = df["low"].values[current_bar]
        atr = indicators.atr[current_bar]
        bar_day = int(df["timestamp"].values[current_bar] // 86_400_000)

        # Update existing positions
        fee_pct = cfg.backtest.taker_fee_pct + cfg.backtest.slippage_pct
        closed = self.risk_mgr.update_positions(
            current_bar, high, low, close, atr, fee_pct, bar_day
        )
        for trade in closed:
            msg = (
                f"CLOSED {'long' if trade.direction == 1 else 'short'}: "
                f"PnL=${trade.pnl:+,.2f} ({trade.pnl_pct:+.2%}), "
                f"Reason: {trade.reason_exit}"
            )
            logger.info(msg)
            self._send_webhook(msg)

        # Check for new signal on latest bar
        latest_signals = [s for s in signals if s.bar_index == current_bar]

        if latest_signals and len(self.risk_mgr.state.positions) == 0:
            sig = latest_signals[-1]

            # Execute the trade
            can_open, reason = self.risk_mgr.can_open_position(sig, bar_day)
            if can_open:
                size = self.risk_mgr.calculate_position_size(
                    sig, self.risk_mgr.state.equity
                )
                if size > 0:
                    side = "buy" if sig.signal_type == SignalType.LONG else "sell"
                    order = self._execute_order(side, size, sig.entry_price)

                    if order:
                        pos = self.risk_mgr.open_position(sig, bar_day, fee_pct)
                        if pos:
                            msg = (
                                f"OPENED {side.upper()}: {size:.6f} @ "
                                f"${sig.entry_price:,.2f}, "
                                f"SL=${sig.stop_loss:,.2f}, "
                                f"TP=${sig.take_profit:,.2f}, "
                                f"Reason: {sig.reason.value}"
                            )
                            logger.info(msg)
                            self._send_webhook(msg)

                            # TradingView alert
                            self._send_tv_alert({
                                "action": side,
                                "price": sig.entry_price,
                                "sl": sig.stop_loss,
                                "tp": sig.take_profit,
                                "reason": sig.reason.value,
                                "regime": "trending" if sig.regime != 0 else "ranging",
                                "confidence": sig.confidence,
                            })

        # Log status
        equity = self.risk_mgr.state.equity
        positions = len(self.risk_mgr.state.positions)
        regime = indicators.regime.regime[current_bar]
        regime_str = {1: "TREND_UP", -1: "TREND_DOWN", 0: "RANGING"}
        logger.info(
            f"Cycle complete | Price: ${close:,.2f} | "
            f"Equity: ${equity:,.2f} | "
            f"Positions: {positions} | "
            f"Regime: {regime_str.get(regime, 'UNKNOWN')} | "
            f"VWAP: ${indicators.vwap.vwap[current_bar]:,.2f} | "
            f"POC: ${indicators.vp.poc[current_bar]:,.2f}"
        )
