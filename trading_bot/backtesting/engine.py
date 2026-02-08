"""
Backtesting Engine

Full event-driven backtester with:
- Realistic fee and slippage simulation
- Equity curve tracking
- Comprehensive metrics calculation
- Monte Carlo simulation
"""

import numpy as np
import pandas as pd
import logging
from dataclasses import dataclass, field
from typing import Optional

from ..config.settings import SystemConfig
from ..strategies.vwap_vp_adaptive import (
    AdaptiveVWAPVPStrategy,
    Signal,
    SignalType,
    IndicatorState,
)
from ..risk.risk_manager import RiskManager, TradeResult

logger = logging.getLogger(__name__)


@dataclass
class BacktestMetrics:
    """Comprehensive backtest performance metrics."""
    # Returns
    total_return_pct: float = 0.0
    annualized_return_pct: float = 0.0
    # Risk
    max_drawdown_pct: float = 0.0
    avg_drawdown_pct: float = 0.0
    max_drawdown_duration_bars: int = 0
    # Risk-adjusted
    sharpe_ratio: float = 0.0
    sortino_ratio: float = 0.0
    calmar_ratio: float = 0.0
    # Trade statistics
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    win_rate: float = 0.0
    profit_factor: float = 0.0
    expectancy: float = 0.0
    expectancy_ratio: float = 0.0
    avg_win: float = 0.0
    avg_loss: float = 0.0
    largest_win: float = 0.0
    largest_loss: float = 0.0
    avg_bars_held: float = 0.0
    # Regime breakdown
    trending_trades: int = 0
    ranging_trades: int = 0
    trending_win_rate: float = 0.0
    ranging_win_rate: float = 0.0
    # Recovery
    recovery_factor: float = 0.0
    # Equity
    final_equity: float = 0.0
    peak_equity: float = 0.0


@dataclass
class BacktestResult:
    """Complete backtest results."""
    metrics: BacktestMetrics
    trades: list[TradeResult]
    equity_curve: np.ndarray
    drawdown_curve: np.ndarray
    signals: list[Signal]
    config: SystemConfig


class BacktestEngine:
    """Event-driven backtesting engine."""

    def __init__(self, config: SystemConfig):
        self.config = config

    def run(
        self,
        df: pd.DataFrame,
        indicators: Optional[IndicatorState] = None,
        start_idx: Optional[int] = None,
        end_idx: Optional[int] = None,
    ) -> BacktestResult:
        """
        Run a full backtest on the provided data.

        Args:
            df: OHLCV DataFrame
            indicators: Pre-computed indicators (optional, will compute if None)
            start_idx: Start bar index (default: 0)
            end_idx: End bar index (default: len(df))

        Returns:
            BacktestResult with metrics, trades, equity curve
        """
        strategy = AdaptiveVWAPVPStrategy(self.config)

        # Compute indicators if not provided
        if indicators is None:
            indicators = strategy.compute_indicators(df)

        risk_mgr = RiskManager(self.config)
        risk_mgr.reset()

        n = len(df)
        start_idx = start_idx or 0
        end_idx = end_idx or n

        close = df["close"].values
        high = df["high"].values
        low = df["low"].values
        timestamps = df["timestamp"].values

        # Fee configuration
        fee_pct = self.config.backtest.taker_fee_pct
        slippage_pct = self.config.backtest.slippage_pct

        # Generate signals
        signals = strategy.generate_signals(df, indicators)

        # Build signal lookup by bar index
        signal_map = {}
        for sig in signals:
            if start_idx <= sig.bar_index < end_idx:
                signal_map[sig.bar_index] = sig

        # Equity tracking
        equity_curve = np.zeros(end_idx - start_idx)
        drawdown_curve = np.zeros(end_idx - start_idx)

        # Simulate bar by bar
        for i in range(start_idx, end_idx):
            idx = i - start_idx

            # Determine day for daily limits
            bar_day = int(timestamps[i] // 86_400_000)

            # Update existing positions (check SL/TP/trailing)
            atr_val = indicators.atr[i] if i < len(indicators.atr) else 0
            risk_mgr.update_positions(
                bar_index=i,
                high=high[i],
                low=low[i],
                close=close[i],
                atr=atr_val,
                fee_pct=fee_pct + slippage_pct,
                bar_day=bar_day,
            )

            # Check for new signals
            if i in signal_map and len(risk_mgr.state.positions) == 0:
                sig = signal_map[i]
                # Apply slippage to entry price
                if sig.signal_type == SignalType.LONG:
                    sig.entry_price *= (1 + slippage_pct)
                else:
                    sig.entry_price *= (1 - slippage_pct)

                risk_mgr.open_position(sig, bar_day, fee_pct + slippage_pct)

            # Record equity
            # Mark-to-market for open positions
            mtm_equity = risk_mgr.state.equity
            for pos in risk_mgr.state.positions:
                if pos.direction == 1:
                    mtm_equity += (close[i] - pos.entry_price) * pos.size
                else:
                    mtm_equity += (pos.entry_price - close[i]) * pos.size

            equity_curve[idx] = mtm_equity

            # Drawdown
            peak = np.max(equity_curve[:idx + 1]) if idx > 0 else equity_curve[0]
            if peak > 0:
                drawdown_curve[idx] = (peak - mtm_equity) / peak
            else:
                drawdown_curve[idx] = 0

        # Force close any remaining positions
        if risk_mgr.state.positions:
            risk_mgr.force_close_all(
                end_idx - 1, close[end_idx - 1],
                fee_pct + slippage_pct, "End of backtest"
            )

        # Calculate metrics
        metrics = self._calculate_metrics(
            risk_mgr.trades, equity_curve, drawdown_curve,
            self.config.risk.initial_capital,
            signals,
        )

        return BacktestResult(
            metrics=metrics,
            trades=risk_mgr.trades,
            equity_curve=equity_curve,
            drawdown_curve=drawdown_curve,
            signals=signals,
            config=self.config,
        )

    def _calculate_metrics(
        self,
        trades: list[TradeResult],
        equity_curve: np.ndarray,
        drawdown_curve: np.ndarray,
        initial_capital: float,
        signals: list[Signal],
    ) -> BacktestMetrics:
        """Calculate comprehensive performance metrics."""
        metrics = BacktestMetrics()

        if len(trades) == 0:
            metrics.final_equity = initial_capital
            return metrics

        # Basic stats
        metrics.total_trades = len(trades)
        pnls = np.array([t.pnl for t in trades])
        pnl_pcts = np.array([t.pnl_pct for t in trades])

        wins = pnls[pnls > 0]
        losses = pnls[pnls <= 0]

        metrics.winning_trades = len(wins)
        metrics.losing_trades = len(losses)
        metrics.win_rate = len(wins) / len(trades) if trades else 0

        # Returns
        metrics.final_equity = equity_curve[-1] if len(equity_curve) > 0 else initial_capital
        metrics.peak_equity = np.max(equity_curve) if len(equity_curve) > 0 else initial_capital
        metrics.total_return_pct = (
            (metrics.final_equity - initial_capital) / initial_capital
        )

        # Annualize (assuming 15m bars, ~35040 bars/year)
        num_bars = len(equity_curve)
        bars_per_year = 365.25 * 24 * 4  # 15-minute bars
        years = num_bars / bars_per_year if bars_per_year > 0 else 1
        if years > 0 and metrics.final_equity > 0 and initial_capital > 0:
            metrics.annualized_return_pct = (
                (metrics.final_equity / initial_capital) ** (1 / years) - 1
            )
        else:
            metrics.annualized_return_pct = 0

        # Drawdown
        metrics.max_drawdown_pct = np.max(drawdown_curve) if len(drawdown_curve) > 0 else 0
        metrics.avg_drawdown_pct = np.mean(drawdown_curve[drawdown_curve > 0]) if np.any(drawdown_curve > 0) else 0

        # Max drawdown duration
        in_dd = drawdown_curve > 0
        max_dd_dur = 0
        current_dur = 0
        for v in in_dd:
            if v:
                current_dur += 1
                max_dd_dur = max(max_dd_dur, current_dur)
            else:
                current_dur = 0
        metrics.max_drawdown_duration_bars = max_dd_dur

        # Sharpe Ratio (annualized)
        if len(pnl_pcts) > 1:
            # Per-trade returns, annualized
            avg_return = np.mean(pnl_pcts)
            std_return = np.std(pnl_pcts, ddof=1)
            trades_per_year = metrics.total_trades / years if years > 0 else 0
            if std_return > 0 and trades_per_year > 0:
                metrics.sharpe_ratio = (
                    avg_return * trades_per_year
                ) / (std_return * np.sqrt(trades_per_year))
            else:
                metrics.sharpe_ratio = 0
        else:
            metrics.sharpe_ratio = 0

        # Sortino Ratio
        downside_returns = pnl_pcts[pnl_pcts < 0]
        if len(downside_returns) > 1:
            downside_std = np.std(downside_returns, ddof=1)
            avg_return = np.mean(pnl_pcts)
            trades_per_year = metrics.total_trades / years if years > 0 else 0
            if downside_std > 0 and trades_per_year > 0:
                metrics.sortino_ratio = (
                    avg_return * trades_per_year
                ) / (downside_std * np.sqrt(trades_per_year))
        else:
            metrics.sortino_ratio = metrics.sharpe_ratio

        # Calmar Ratio
        if metrics.max_drawdown_pct > 0:
            metrics.calmar_ratio = metrics.annualized_return_pct / metrics.max_drawdown_pct

        # Profit Factor
        gross_profit = np.sum(wins) if len(wins) > 0 else 0
        gross_loss = abs(np.sum(losses)) if len(losses) > 0 else 0
        metrics.profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")

        # Expectancy
        metrics.avg_win = np.mean(wins) if len(wins) > 0 else 0
        metrics.avg_loss = np.mean(losses) if len(losses) > 0 else 0
        metrics.expectancy = np.mean(pnls)

        # Expectancy ratio (R-multiple)
        if metrics.avg_loss != 0:
            metrics.expectancy_ratio = metrics.expectancy / abs(metrics.avg_loss)
        else:
            metrics.expectancy_ratio = 0

        metrics.largest_win = np.max(pnls) if len(pnls) > 0 else 0
        metrics.largest_loss = np.min(pnls) if len(pnls) > 0 else 0

        # Average bars held
        metrics.avg_bars_held = np.mean([t.bars_held for t in trades])

        # Recovery factor
        total_profit = np.sum(pnls)
        if metrics.max_drawdown_pct > 0:
            max_dd_abs = metrics.max_drawdown_pct * metrics.peak_equity
            metrics.recovery_factor = total_profit / max_dd_abs if max_dd_abs > 0 else 0

        return metrics

    @staticmethod
    def monte_carlo_simulation(
        trades: list[TradeResult],
        initial_capital: float,
        num_simulations: int = 1000,
        confidence_level: float = 0.95,
    ) -> dict:
        """
        Monte Carlo simulation by randomly shuffling trade order.

        Returns distribution of key metrics across simulations.
        """
        if len(trades) == 0:
            return {
                "median_return": 0, "worst_return": 0, "best_return": 0,
                "median_max_dd": 0, "worst_max_dd": 0,
                "prob_profitable": 0, "confidence_return": 0,
                "confidence_max_dd": 0,
            }

        pnls = np.array([t.pnl for t in trades])
        n_trades = len(pnls)

        final_returns = np.zeros(num_simulations)
        max_drawdowns = np.zeros(num_simulations)

        rng = np.random.default_rng(42)

        for sim in range(num_simulations):
            # Shuffle trade order
            shuffled_pnls = rng.permutation(pnls)

            # Build equity curve
            equity = np.zeros(n_trades + 1)
            equity[0] = initial_capital
            for i, pnl in enumerate(shuffled_pnls):
                equity[i + 1] = equity[i] + pnl

            # Final return
            final_returns[sim] = (equity[-1] - initial_capital) / initial_capital

            # Max drawdown
            peak = np.maximum.accumulate(equity)
            dd = (peak - equity) / np.where(peak > 0, peak, 1)
            max_drawdowns[sim] = np.max(dd)

        # Sort for percentile calculations
        final_returns.sort()
        max_drawdowns.sort()

        ci_idx = int((1 - confidence_level) * num_simulations)
        ci_upper_idx = int(confidence_level * num_simulations)

        return {
            "median_return": float(np.median(final_returns)),
            "mean_return": float(np.mean(final_returns)),
            "worst_return": float(final_returns[0]),
            "best_return": float(final_returns[-1]),
            "std_return": float(np.std(final_returns)),
            "median_max_dd": float(np.median(max_drawdowns)),
            "worst_max_dd": float(max_drawdowns[-1]),
            "best_max_dd": float(max_drawdowns[0]),
            "prob_profitable": float(np.mean(final_returns > 0)),
            "confidence_return_lower": float(final_returns[ci_idx]),
            "confidence_return_upper": float(final_returns[ci_upper_idx]),
            "confidence_max_dd": float(max_drawdowns[ci_upper_idx]),
            "return_percentiles": {
                "5th": float(np.percentile(final_returns, 5)),
                "25th": float(np.percentile(final_returns, 25)),
                "50th": float(np.percentile(final_returns, 50)),
                "75th": float(np.percentile(final_returns, 75)),
                "95th": float(np.percentile(final_returns, 95)),
            },
            "dd_percentiles": {
                "5th": float(np.percentile(max_drawdowns, 5)),
                "25th": float(np.percentile(max_drawdowns, 25)),
                "50th": float(np.percentile(max_drawdowns, 50)),
                "75th": float(np.percentile(max_drawdowns, 75)),
                "95th": float(np.percentile(max_drawdowns, 95)),
            },
        }

    @staticmethod
    def format_results(result: "BacktestResult", mc_results: Optional[dict] = None) -> str:
        """Format backtest results as a readable report."""
        m = result.metrics
        lines = [
            "=" * 70,
            "  BACKTEST RESULTS - Adaptive VWAP + Volume Profile Strategy",
            "=" * 70,
            "",
            "--- Performance ---",
            f"  Initial Capital:       ${result.config.risk.initial_capital:,.2f}",
            f"  Final Equity:          ${m.final_equity:,.2f}",
            f"  Total Return:          {m.total_return_pct:+.2%}",
            f"  Annualized Return:     {m.annualized_return_pct:+.2%}",
            f"  Peak Equity:           ${m.peak_equity:,.2f}",
            "",
            "--- Risk Metrics ---",
            f"  Max Drawdown:          {m.max_drawdown_pct:.2%}",
            f"  Avg Drawdown:          {m.avg_drawdown_pct:.2%}",
            f"  Max DD Duration:       {m.max_drawdown_duration_bars} bars",
            f"  Sharpe Ratio:          {m.sharpe_ratio:.3f}",
            f"  Sortino Ratio:         {m.sortino_ratio:.3f}",
            f"  Calmar Ratio:          {m.calmar_ratio:.3f}",
            f"  Recovery Factor:       {m.recovery_factor:.2f}",
            "",
            "--- Trade Statistics ---",
            f"  Total Trades:          {m.total_trades}",
            f"  Winning Trades:        {m.winning_trades} ({m.win_rate:.1%})",
            f"  Losing Trades:         {m.losing_trades}",
            f"  Profit Factor:         {m.profit_factor:.2f}",
            f"  Expectancy/Trade:      ${m.expectancy:,.2f}",
            f"  Expectancy Ratio:      {m.expectancy_ratio:.2f}R",
            f"  Avg Win:               ${m.avg_win:,.2f}",
            f"  Avg Loss:              ${m.avg_loss:,.2f}",
            f"  Largest Win:           ${m.largest_win:,.2f}",
            f"  Largest Loss:          ${m.largest_loss:,.2f}",
            f"  Avg Bars Held:         {m.avg_bars_held:.1f}",
            "",
        ]

        if mc_results:
            lines.extend([
                "--- Monte Carlo Simulation ---",
                f"  Simulations:           {1000}",
                f"  Prob. Profitable:      {mc_results['prob_profitable']:.1%}",
                f"  Median Return:         {mc_results['median_return']:+.2%}",
                f"  Mean Return:           {mc_results['mean_return']:+.2%}",
                f"  Worst Case Return:     {mc_results['worst_return']:+.2%}",
                f"  Best Case Return:      {mc_results['best_return']:+.2%}",
                f"  95% CI Return:         [{mc_results['confidence_return_lower']:+.2%}, "
                f"{mc_results['confidence_return_upper']:+.2%}]",
                f"  Median Max DD:         {mc_results['median_max_dd']:.2%}",
                f"  95th %ile Max DD:      {mc_results['confidence_max_dd']:.2%}",
                f"  Worst Case Max DD:     {mc_results['worst_max_dd']:.2%}",
                "",
                "  Return Distribution:",
                f"    5th percentile:      {mc_results['return_percentiles']['5th']:+.2%}",
                f"    25th percentile:     {mc_results['return_percentiles']['25th']:+.2%}",
                f"    50th percentile:     {mc_results['return_percentiles']['50th']:+.2%}",
                f"    75th percentile:     {mc_results['return_percentiles']['75th']:+.2%}",
                f"    95th percentile:     {mc_results['return_percentiles']['95th']:+.2%}",
                "",
            ])

        lines.extend([
            "=" * 70,
            "  DISCLAIMER: Past performance does not guarantee future results.",
            "  Live trading involves additional risks from slippage, execution",
            "  delays, and changing market conditions. Start with paper trading.",
            "=" * 70,
        ])

        return "\n".join(lines)
