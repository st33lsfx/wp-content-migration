"""
Risk Management Module

Handles:
- Position sizing (volatility-based, Kelly criterion optional)
- Stop loss / take profit management
- Trailing stops
- Daily loss limits
- Drawdown circuit breaker
- Position limits
"""

import numpy as np
import logging
from dataclasses import dataclass, field
from typing import Optional

from ..config.settings import SystemConfig
from ..strategies.vwap_vp_adaptive import Signal, SignalType

logger = logging.getLogger(__name__)


@dataclass
class Position:
    """Represents an open position."""
    entry_bar: int
    entry_price: float
    direction: int  # 1=long, -1=short
    size: float  # Position size in base currency
    stop_loss: float
    take_profit: float
    trailing_stop: Optional[float] = None
    trailing_active: bool = False
    highest_pnl: float = 0.0
    reason: str = ""
    entry_cost: float = 0.0  # Fees paid on entry


@dataclass
class TradeResult:
    """Completed trade record."""
    entry_bar: int
    exit_bar: int
    entry_price: float
    exit_price: float
    direction: int
    size: float
    pnl: float  # Net P&L after fees
    pnl_pct: float  # P&L as percentage of equity at entry
    fees: float
    reason_entry: str
    reason_exit: str
    bars_held: int
    max_favorable: float  # Maximum favorable excursion
    max_adverse: float  # Maximum adverse excursion


@dataclass
class RiskState:
    """Current risk management state."""
    equity: float
    peak_equity: float
    drawdown_pct: float
    daily_pnl: float
    daily_trades: int
    current_day: int  # Day index
    is_halted: bool = False
    halt_reason: str = ""
    positions: list = field(default_factory=list)


class RiskManager:
    """
    Comprehensive risk management system.
    """

    def __init__(self, config: SystemConfig):
        self.config = config
        self.state = RiskState(
            equity=config.risk.initial_capital,
            peak_equity=config.risk.initial_capital,
            drawdown_pct=0.0,
            daily_pnl=0.0,
            daily_trades=0,
            current_day=-1,
        )
        self.trades: list[TradeResult] = []

    def reset(self):
        """Reset risk state for new backtest."""
        self.state = RiskState(
            equity=self.config.risk.initial_capital,
            peak_equity=self.config.risk.initial_capital,
            drawdown_pct=0.0,
            daily_pnl=0.0,
            daily_trades=0,
            current_day=-1,
        )
        self.trades = []

    def calculate_position_size(
        self, signal: Signal, current_equity: float
    ) -> float:
        """
        Calculate position size using volatility-based sizing.

        Size = (Equity * Risk%) / (Entry - StopLoss)
        Capped by max position percentage and leverage limits.
        """
        cfg = self.config.risk
        risk_amount = current_equity * cfg.risk_per_trade_pct

        # Distance to stop loss
        if signal.signal_type == SignalType.LONG:
            sl_distance = signal.entry_price - signal.stop_loss
        else:
            sl_distance = signal.stop_loss - signal.entry_price

        if sl_distance <= 0:
            return 0.0

        # Base position size from risk
        position_value = risk_amount / (sl_distance / signal.entry_price)

        # Cap by max position percentage
        max_position_value = current_equity * cfg.max_position_pct * cfg.max_leverage
        position_value = min(position_value, max_position_value)

        # Convert to base currency units
        position_size = position_value / signal.entry_price

        # Scale by confidence
        position_size *= signal.confidence

        return max(0.0, position_size)

    def can_open_position(self, signal: Signal, bar_day: int) -> tuple[bool, str]:
        """Check if we're allowed to open a new position."""
        cfg = self.config.risk

        # Reset daily counters
        if bar_day != self.state.current_day:
            self.state.daily_pnl = 0.0
            self.state.daily_trades = 0
            self.state.current_day = bar_day

        # Check circuit breaker
        if self.state.is_halted:
            return False, f"Trading halted: {self.state.halt_reason}"

        # Check max positions
        if len(self.state.positions) >= cfg.max_position_pct:
            return False, "Max positions reached"

        # Check daily trade limit
        if self.state.daily_trades >= cfg.max_daily_trades:
            return False, "Daily trade limit reached"

        # Check daily loss limit
        if self.state.daily_pnl <= -self.state.equity * cfg.max_daily_loss_pct:
            return False, "Daily loss limit reached"

        # Check max drawdown
        if self.state.drawdown_pct >= cfg.max_drawdown_pct:
            self.state.is_halted = True
            self.state.halt_reason = (
                f"Max drawdown {self.state.drawdown_pct:.2%} exceeded "
                f"limit {cfg.max_drawdown_pct:.2%}"
            )
            return False, self.state.halt_reason

        return True, "OK"

    def open_position(
        self, signal: Signal, bar_day: int, fee_pct: float
    ) -> Optional[Position]:
        """Open a new position if risk checks pass."""
        can_open, reason = self.can_open_position(signal, bar_day)
        if not can_open:
            return None

        size = self.calculate_position_size(signal, self.state.equity)
        if size <= 0:
            return None

        # Calculate entry fees
        entry_cost = size * signal.entry_price * fee_pct

        position = Position(
            entry_bar=signal.bar_index,
            entry_price=signal.entry_price,
            direction=signal.signal_type.value,
            size=size,
            stop_loss=signal.stop_loss,
            take_profit=signal.take_profit,
            reason=signal.reason.value,
            entry_cost=entry_cost,
        )

        self.state.positions.append(position)
        self.state.equity -= entry_cost
        self.state.daily_trades += 1

        return position

    def update_positions(
        self,
        bar_index: int,
        high: float,
        low: float,
        close: float,
        atr: float,
        fee_pct: float,
        bar_day: int,
    ) -> list[TradeResult]:
        """
        Update all open positions: check SL/TP/trailing, close if triggered.
        Returns list of closed trade results.
        """
        cfg = self.config.risk
        closed_trades = []
        remaining_positions = []

        for pos in self.state.positions:
            exit_price = None
            exit_reason = ""

            # Calculate current P&L
            if pos.direction == 1:  # Long
                unrealized_pnl = (close - pos.entry_price) * pos.size
                max_price = high
                min_price = low
            else:  # Short
                unrealized_pnl = (pos.entry_price - close) * pos.size
                max_price = low  # Favorable for shorts
                min_price = high  # Adverse for shorts

            # Track highest P&L for trailing stop
            pnl_per_unit = unrealized_pnl / pos.size if pos.size > 0 else 0
            pos.highest_pnl = max(pos.highest_pnl, pnl_per_unit)

            # --- Check Stop Loss ---
            if pos.direction == 1 and low <= pos.stop_loss:
                exit_price = pos.stop_loss
                exit_reason = "Stop Loss"
            elif pos.direction == -1 and high >= pos.stop_loss:
                exit_price = pos.stop_loss
                exit_reason = "Stop Loss"

            # --- Check Take Profit ---
            if exit_price is None:
                if pos.direction == 1 and high >= pos.take_profit:
                    exit_price = pos.take_profit
                    exit_reason = "Take Profit"
                elif pos.direction == -1 and low <= pos.take_profit:
                    exit_price = pos.take_profit
                    exit_reason = "Take Profit"

            # --- Trailing Stop ---
            if exit_price is None and cfg.trailing_stop_enabled and atr > 0:
                activation_dist = cfg.trailing_stop_activation_atr * atr
                trail_dist = cfg.trailing_stop_distance_atr * atr

                if pos.direction == 1:
                    if high - pos.entry_price >= activation_dist:
                        pos.trailing_active = True
                    if pos.trailing_active:
                        new_trail = high - trail_dist
                        if pos.trailing_stop is None or new_trail > pos.trailing_stop:
                            pos.trailing_stop = new_trail
                        if low <= pos.trailing_stop:
                            exit_price = pos.trailing_stop
                            exit_reason = "Trailing Stop"
                else:
                    if pos.entry_price - low >= activation_dist:
                        pos.trailing_active = True
                    if pos.trailing_active:
                        new_trail = low + trail_dist
                        if pos.trailing_stop is None or new_trail < pos.trailing_stop:
                            pos.trailing_stop = new_trail
                        if high >= pos.trailing_stop:
                            exit_price = pos.trailing_stop
                            exit_reason = "Trailing Stop"

            # --- Close position if triggered ---
            if exit_price is not None:
                exit_cost = pos.size * exit_price * fee_pct
                if pos.direction == 1:
                    gross_pnl = (exit_price - pos.entry_price) * pos.size
                else:
                    gross_pnl = (pos.entry_price - exit_price) * pos.size

                net_pnl = gross_pnl - pos.entry_cost - exit_cost

                trade = TradeResult(
                    entry_bar=pos.entry_bar,
                    exit_bar=bar_index,
                    entry_price=pos.entry_price,
                    exit_price=exit_price,
                    direction=pos.direction,
                    size=pos.size,
                    pnl=net_pnl,
                    pnl_pct=net_pnl / self.state.equity if self.state.equity > 0 else 0,
                    fees=pos.entry_cost + exit_cost,
                    reason_entry=pos.reason,
                    reason_exit=exit_reason,
                    bars_held=bar_index - pos.entry_bar,
                    max_favorable=pos.highest_pnl,
                    max_adverse=0,  # Simplified
                )

                self.state.equity += net_pnl
                self.state.daily_pnl += net_pnl

                # Update peak equity and drawdown
                if self.state.equity > self.state.peak_equity:
                    self.state.peak_equity = self.state.equity
                self.state.drawdown_pct = (
                    1.0 - self.state.equity / self.state.peak_equity
                    if self.state.peak_equity > 0
                    else 0.0
                )

                closed_trades.append(trade)
                self.trades.append(trade)
            else:
                remaining_positions.append(pos)

        self.state.positions = remaining_positions

        # Reset daily counters if new day
        if bar_day != self.state.current_day:
            self.state.daily_pnl = 0.0
            self.state.daily_trades = 0
            self.state.current_day = bar_day

        return closed_trades

    def force_close_all(
        self, bar_index: int, close: float, fee_pct: float, reason: str = "Force close"
    ) -> list[TradeResult]:
        """Force close all positions (end of backtest, etc)."""
        closed = []
        for pos in self.state.positions:
            exit_cost = pos.size * close * fee_pct
            if pos.direction == 1:
                gross_pnl = (close - pos.entry_price) * pos.size
            else:
                gross_pnl = (pos.entry_price - close) * pos.size

            net_pnl = gross_pnl - pos.entry_cost - exit_cost

            trade = TradeResult(
                entry_bar=pos.entry_bar,
                exit_bar=bar_index,
                entry_price=pos.entry_price,
                exit_price=close,
                direction=pos.direction,
                size=pos.size,
                pnl=net_pnl,
                pnl_pct=net_pnl / self.state.equity if self.state.equity > 0 else 0,
                fees=pos.entry_cost + exit_cost,
                reason_entry=pos.reason,
                reason_exit=reason,
                bars_held=bar_index - pos.entry_bar,
                max_favorable=pos.highest_pnl,
                max_adverse=0,
            )
            self.state.equity += net_pnl
            closed.append(trade)
            self.trades.append(trade)

        self.state.positions = []
        return closed
