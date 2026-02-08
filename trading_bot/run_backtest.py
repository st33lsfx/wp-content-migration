#!/usr/bin/env python3
"""
Main Backtest Runner

Runs the complete backtest pipeline:
1. Fetch historical data
2. Run walk-forward optimization
3. Run full backtest with optimized parameters
4. Monte Carlo simulation
5. Sensitivity analysis
6. Generate report

Usage:
    python -m trading_bot.run_backtest [--mode full|quick|wfo-only]
"""

import sys
import os
import json
import logging
import argparse
import time
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from .config.settings import SystemConfig
from .core.data_fetcher import DataFetcher
from .backtesting.engine import BacktestEngine, BacktestResult
from .optimization.walk_forward import WalkForwardOptimizer
from .strategies.vwap_vp_adaptive import AdaptiveVWAPVPStrategy

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler("backtest_results.log"),
    ],
)
logger = logging.getLogger(__name__)


def generate_ascii_equity_curve(equity_curve: np.ndarray, width: int = 70, height: int = 20) -> str:
    """Generate an ASCII art equity curve for terminal display."""
    if len(equity_curve) == 0:
        return "No data"

    # Downsample to width
    step = max(1, len(equity_curve) // width)
    sampled = equity_curve[::step][:width]
    n = len(sampled)

    min_val = np.min(sampled)
    max_val = np.max(sampled)
    val_range = max_val - min_val if max_val != min_val else 1

    lines = []
    for row in range(height, -1, -1):
        threshold = min_val + (row / height) * val_range
        line = ""
        for col in range(n):
            if abs(sampled[col] - threshold) / val_range < 0.5 / height:
                line += "█"
            elif sampled[col] >= threshold:
                line += "█"
            else:
                line += " "
        # Y-axis label
        val = min_val + (row / height) * val_range
        lines.append(f"${val:>10,.0f} │{line}")

    # X-axis
    lines.append(" " * 12 + "└" + "─" * n)
    lines.append(" " * 12 + "0" + " " * (n // 2 - 1) + "50%" + " " * (n - n // 2 - 4) + "100%")

    return "\n".join(lines)


def generate_drawdown_chart(drawdown_curve: np.ndarray, width: int = 70, height: int = 10) -> str:
    """Generate ASCII drawdown chart."""
    if len(drawdown_curve) == 0:
        return "No data"

    step = max(1, len(drawdown_curve) // width)
    sampled = drawdown_curve[::step][:width]
    n = len(sampled)

    max_dd = np.max(sampled)
    if max_dd == 0:
        return "No drawdown"

    lines = []
    for row in range(height, -1, -1):
        threshold = (row / height) * max_dd
        line = ""
        for col in range(n):
            if sampled[col] >= threshold:
                line += "▓"
            else:
                line += " "
        val = (row / height) * max_dd * 100
        lines.append(f"  {val:>5.1f}% │{line}")

    lines.append(" " * 9 + "└" + "─" * n)
    return "\n".join(lines)


def run_full_backtest(config: SystemConfig, data: pd.DataFrame):
    """Run complete backtest pipeline."""

    # ─── Phase 1: Default Parameters Backtest ───
    logger.info("\n" + "=" * 70)
    logger.info("PHASE 1: Baseline Backtest (Default Parameters)")
    logger.info("=" * 70)

    engine = BacktestEngine(config)
    baseline_result = engine.run(data)
    baseline_mc = engine.monte_carlo_simulation(
        baseline_result.trades,
        config.risk.initial_capital,
        num_simulations=config.backtest.mc_simulations,
    )

    print("\n" + BacktestEngine.format_results(baseline_result, baseline_mc))

    print("\n--- Equity Curve (Baseline) ---")
    print(generate_ascii_equity_curve(baseline_result.equity_curve))
    print("\n--- Drawdown Chart (Baseline) ---")
    print(generate_drawdown_chart(baseline_result.drawdown_curve))

    # ─── Phase 2: Walk-Forward Optimization ───
    logger.info("\n" + "=" * 70)
    logger.info("PHASE 2: Walk-Forward Optimization")
    logger.info("=" * 70)

    optimizer = WalkForwardOptimizer(config)
    wfo_results = optimizer.run_walk_forward(
        data,
        max_iter=30,  # Reduced for reasonable runtime
        pop_size=10,
    )

    if wfo_results["oos_results"]:
        combined = wfo_results["combined_metrics"]
        print("\n" + "=" * 70)
        print("  WALK-FORWARD OPTIMIZATION - Combined Out-of-Sample Results")
        print("=" * 70)
        print(f"  Windows Tested:        {len(wfo_results['oos_results'])}")
        print(f"  WFO Efficiency:        {wfo_results['efficiency_ratio']:.2%}")
        print(f"  OOS Total Return:      {combined.total_return_pct:+.2%}")
        print(f"  OOS Sharpe Ratio:      {combined.sharpe_ratio:.3f}")
        print(f"  OOS Max Drawdown:      {combined.max_drawdown_pct:.2%}")
        print(f"  OOS Win Rate:          {combined.win_rate:.1%}")
        print(f"  OOS Profit Factor:     {combined.profit_factor:.2f}")
        print(f"  OOS Total Trades:      {combined.total_trades}")
        print(f"  OOS Expectancy:        ${combined.expectancy:,.2f}")

        # Per-window breakdown
        print("\n  Per-Window Results:")
        print(f"  {'Window':>8} {'IS Sharpe':>10} {'OOS Sharpe':>11} {'OOS Return':>11} {'OOS MaxDD':>10} {'Trades':>7}")
        print("  " + "-" * 60)
        for i, (is_r, oos_r) in enumerate(
            zip(wfo_results["is_results"], wfo_results["oos_results"])
        ):
            print(
                f"  {i+1:>8} {is_r.metrics.sharpe_ratio:>10.3f} "
                f"{oos_r.metrics.sharpe_ratio:>11.3f} "
                f"{oos_r.metrics.total_return_pct:>+11.2%} "
                f"{oos_r.metrics.max_drawdown_pct:>10.2%} "
                f"{oos_r.metrics.total_trades:>7}"
            )

        # Monte Carlo on OOS trades
        if wfo_results["all_oos_trades"]:
            oos_mc = engine.monte_carlo_simulation(
                wfo_results["all_oos_trades"],
                config.risk.initial_capital,
                num_simulations=config.backtest.mc_simulations,
            )
            print("\n  Monte Carlo (OOS Trades):")
            print(f"    Prob. Profitable:    {oos_mc['prob_profitable']:.1%}")
            print(f"    95% CI Return:       [{oos_mc['confidence_return_lower']:+.2%}, "
                  f"{oos_mc['confidence_return_upper']:+.2%}]")
            print(f"    95th %ile Max DD:    {oos_mc['confidence_max_dd']:.2%}")

        # Equity curve for OOS
        if len(wfo_results.get("combined_equity", [])) > 0:
            print("\n--- Equity Curve (Walk-Forward OOS) ---")
            print(generate_ascii_equity_curve(wfo_results["combined_equity"]))

    # ─── Phase 3: Sensitivity Analysis ───
    logger.info("\n" + "=" * 70)
    logger.info("PHASE 3: Sensitivity Analysis")
    logger.info("=" * 70)

    if wfo_results["window_params"]:
        # Use the latest optimized parameters
        best_params = wfo_results["window_params"][-1]
        sensitivities = optimizer.sensitivity_analysis(
            data, best_params,
            perturbation_pct=0.15,
            num_samples=20,
        )

        print("\n" + "=" * 70)
        print("  SENSITIVITY ANALYSIS")
        print("  (Lower sensitivity = more robust)")
        print("=" * 70)
        print(f"  {'Parameter':<40} {'Sensitivity':>12} {'Sharpe Range':>20}")
        print("  " + "-" * 75)
        for name, data_s in sensitivities.items():
            robustness = (
                "ROBUST" if data_s["sensitivity_score"] < 0.3
                else "OK" if data_s["sensitivity_score"] < 0.6
                else "FRAGILE"
            )
            print(
                f"  {name:<40} {data_s['sensitivity_score']:>12.3f} "
                f"[{data_s['min_sharpe']:>6.3f}, {data_s['max_sharpe']:>6.3f}]  "
                f"{robustness}"
            )

    # ─── Summary ───
    print("\n" + "=" * 70)
    print("  FINAL SUMMARY")
    print("=" * 70)
    print(f"  Strategy: Adaptive VWAP + Volume Profile")
    print(f"  Market:   {config.data.symbol} ({config.data.timeframe})")
    print(f"  Data:     {len(data)} bars")
    print(f"")
    print(f"  Baseline (default params):")
    print(f"    Return: {baseline_result.metrics.total_return_pct:+.2%}, "
          f"Sharpe: {baseline_result.metrics.sharpe_ratio:.3f}, "
          f"MaxDD: {baseline_result.metrics.max_drawdown_pct:.2%}")
    if wfo_results["oos_results"]:
        c = wfo_results["combined_metrics"]
        print(f"  Walk-Forward OOS (unbiased):")
        print(f"    Return: {c.total_return_pct:+.2%}, "
              f"Sharpe: {c.sharpe_ratio:.3f}, "
              f"MaxDD: {c.max_drawdown_pct:.2%}")
    print(f"")
    print("  ⚠  DISCLAIMER: These are simulated results. Real trading")
    print("     involves additional risks. Start with paper trading.")
    print("=" * 70)


def run_quick_backtest(config: SystemConfig, data: pd.DataFrame):
    """Run a quick backtest with default parameters only."""
    engine = BacktestEngine(config)
    result = engine.run(data)
    mc = engine.monte_carlo_simulation(
        result.trades, config.risk.initial_capital, num_simulations=500,
    )
    print(BacktestEngine.format_results(result, mc))
    print("\n--- Equity Curve ---")
    print(generate_ascii_equity_curve(result.equity_curve))


def main():
    parser = argparse.ArgumentParser(description="Adaptive VWAP-VP Trading Bot Backtest")
    parser.add_argument(
        "--mode", choices=["full", "quick", "wfo-only"],
        default="quick", help="Backtest mode"
    )
    parser.add_argument("--symbol", default="BTC/USDT", help="Trading pair")
    parser.add_argument("--timeframe", default="15m", help="Timeframe")
    parser.add_argument("--lookback-days", type=int, default=365, help="Historical data days")
    parser.add_argument("--capital", type=float, default=10000, help="Initial capital")
    parser.add_argument("--data-file", default=None, help="Load data from CSV/parquet file")
    args = parser.parse_args()

    config = SystemConfig()
    config.data.symbol = args.symbol
    config.data.timeframe = args.timeframe
    config.data.lookback_days = args.lookback_days
    config.risk.initial_capital = args.capital

    print("=" * 70)
    print("  Adaptive VWAP + Volume Profile Trading System - Backtest")
    print(f"  Symbol: {args.symbol} | Timeframe: {args.timeframe}")
    print(f"  Mode: {args.mode} | Capital: ${args.capital:,.2f}")
    print("=" * 70)

    # Load data
    if args.data_file:
        logger.info(f"Loading data from {args.data_file}")
        if args.data_file.endswith(".parquet"):
            data = pd.read_parquet(args.data_file)
        else:
            data = pd.read_csv(args.data_file)
        if "datetime" not in data.columns and "timestamp" in data.columns:
            data["datetime"] = pd.to_datetime(data["timestamp"], unit="ms", utc=True)
    else:
        logger.info("Fetching data from exchange...")
        fetcher = DataFetcher(config)
        data = fetcher.fetch_ohlcv()

    logger.info(f"Data loaded: {len(data)} bars from {data['datetime'].iloc[0]} to {data['datetime'].iloc[-1]}")

    start_time = time.time()

    if args.mode == "quick":
        run_quick_backtest(config, data)
    elif args.mode == "full":
        run_full_backtest(config, data)
    elif args.mode == "wfo-only":
        optimizer = WalkForwardOptimizer(config)
        wfo = optimizer.run_walk_forward(data)
        if wfo["combined_metrics"]:
            m = wfo["combined_metrics"]
            print(f"\nWFO OOS Results: Return={m.total_return_pct:+.2%}, "
                  f"Sharpe={m.sharpe_ratio:.3f}, MaxDD={m.max_drawdown_pct:.2%}")

    elapsed = time.time() - start_time
    logger.info(f"Backtest completed in {elapsed:.1f}s")


if __name__ == "__main__":
    main()
