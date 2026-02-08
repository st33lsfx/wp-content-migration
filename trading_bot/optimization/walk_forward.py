"""
Walk-Forward Optimization Engine

Implements rolling walk-forward analysis:
1. Train on N months of data, optimize parameters
2. Test on next M months with optimized parameters
3. Roll forward and repeat
4. Combine out-of-sample results for unbiased performance estimate

Uses scipy differential_evolution for global optimization.
"""

import copy
import logging
import numpy as np
import pandas as pd
from datetime import timedelta
from typing import Optional
from scipy.optimize import differential_evolution

from ..config.settings import SystemConfig, OPTIMIZATION_RANGES
from ..backtesting.engine import BacktestEngine, BacktestResult, BacktestMetrics
from ..strategies.vwap_vp_adaptive import AdaptiveVWAPVPStrategy

logger = logging.getLogger(__name__)


def _set_nested_attr(config: SystemConfig, path: str, value):
    """Set a nested attribute like 'vwap.slope_period' on config."""
    parts = path.split(".")
    obj = config
    for part in parts[:-1]:
        obj = getattr(obj, part)
    # Convert to int if the original is int
    orig = getattr(obj, parts[-1])
    if isinstance(orig, int):
        value = int(round(value))
    setattr(obj, parts[-1], value)


def _get_nested_attr(config: SystemConfig, path: str):
    """Get a nested attribute from config."""
    parts = path.split(".")
    obj = config
    for part in parts:
        obj = getattr(obj, part)
    return obj


class WalkForwardOptimizer:
    """
    Walk-forward optimization with rolling windows.
    """

    def __init__(
        self,
        base_config: SystemConfig,
        param_ranges: Optional[dict] = None,
    ):
        self.base_config = base_config
        self.param_ranges = param_ranges or OPTIMIZATION_RANGES
        self.param_names = list(self.param_ranges.keys())
        self.bounds = [self.param_ranges[name] for name in self.param_names]

    def _config_from_params(self, params: np.ndarray) -> SystemConfig:
        """Create a config with the given parameter values."""
        config = copy.deepcopy(self.base_config)
        for name, value in zip(self.param_names, params):
            _set_nested_attr(config, name, value)
        return config

    def _objective(
        self,
        params: np.ndarray,
        df: pd.DataFrame,
        start_idx: int,
        end_idx: int,
    ) -> float:
        """
        Objective function for optimization.
        Minimizes negative of the target metric.
        """
        config = self._config_from_params(params)
        engine = BacktestEngine(config)

        try:
            result = engine.run(df, start_idx=start_idx, end_idx=end_idx)
        except Exception as e:
            logger.debug(f"Backtest failed with params: {e}")
            return 1e6  # Penalty for failed runs

        metrics = result.metrics
        target = self.base_config.backtest.optimization_metric

        if target == "sharpe_ratio":
            score = -metrics.sharpe_ratio
        elif target == "profit_factor":
            score = -metrics.profit_factor if metrics.profit_factor < 100 else 0
        elif target == "expectancy":
            score = -metrics.expectancy
        elif target == "calmar_ratio":
            score = -metrics.calmar_ratio
        elif target == "total_return":
            score = -metrics.total_return_pct
        else:
            score = -metrics.sharpe_ratio

        # Penalty for excessive drawdown
        if metrics.max_drawdown_pct > self.base_config.risk.max_drawdown_pct:
            score += 10 * (
                metrics.max_drawdown_pct - self.base_config.risk.max_drawdown_pct
            )

        # Penalty for too few trades (might be overfitting to avoid trading)
        min_trades = max(5, (end_idx - start_idx) / 1000)
        if metrics.total_trades < min_trades:
            score += 5 * (min_trades - metrics.total_trades)

        return score

    def optimize_window(
        self,
        df: pd.DataFrame,
        train_start: int,
        train_end: int,
        max_iter: int = 50,
        pop_size: int = 15,
        seed: int = 42,
    ) -> tuple[np.ndarray, float]:
        """
        Optimize parameters on a training window.

        Returns:
            (best_params, best_score)
        """
        logger.info(
            f"Optimizing on bars [{train_start}:{train_end}] "
            f"({train_end - train_start} bars)"
        )

        result = differential_evolution(
            self._objective,
            bounds=self.bounds,
            args=(df, train_start, train_end),
            maxiter=max_iter,
            popsize=pop_size,
            seed=seed,
            tol=0.01,
            disp=False,
            workers=1,  # Thread safety
        )

        logger.info(
            f"Optimization complete: score={-result.fun:.4f}, "
            f"converged={result.success}"
        )

        return result.x, -result.fun

    def run_walk_forward(
        self,
        df: pd.DataFrame,
        train_months: Optional[int] = None,
        test_months: Optional[int] = None,
        step_months: Optional[int] = None,
        max_iter: int = 50,
        pop_size: int = 15,
    ) -> dict:
        """
        Run full walk-forward optimization.

        Returns dict with:
            - oos_results: list of out-of-sample BacktestResult
            - is_results: list of in-sample BacktestResult
            - combined_metrics: aggregate out-of-sample metrics
            - window_params: optimized params for each window
            - efficiency_ratio: OOS/IS performance ratio
        """
        cfg = self.base_config.backtest
        train_months = train_months or cfg.wfo_train_months
        test_months = test_months or cfg.wfo_test_months
        step_months = step_months or cfg.wfo_step_months

        timestamps = df["timestamp"].values
        total_bars = len(df)

        # Calculate bar counts from months
        # Approximate: 15min bars, ~2880 bars/month (30 days)
        bars_per_month = 30 * 24 * 4
        train_bars = train_months * bars_per_month
        test_bars = test_months * bars_per_month
        step_bars = step_months * bars_per_month

        oos_results = []
        is_results = []
        window_params = []
        window_configs = []

        window_start = 0
        window_num = 0

        while window_start + train_bars + test_bars <= total_bars:
            train_start = window_start
            train_end = window_start + train_bars
            test_start = train_end
            test_end = min(train_end + test_bars, total_bars)

            logger.info(
                f"\n{'='*50}\n"
                f"Walk-Forward Window {window_num + 1}:\n"
                f"  Train: bars [{train_start}:{train_end}]\n"
                f"  Test:  bars [{test_start}:{test_end}]\n"
                f"{'='*50}"
            )

            # Optimize on training data
            best_params, train_score = self.optimize_window(
                df, train_start, train_end, max_iter, pop_size,
                seed=42 + window_num,
            )

            window_params.append(best_params)
            optimized_config = self._config_from_params(best_params)
            window_configs.append(optimized_config)

            # Run in-sample backtest with optimized params
            is_engine = BacktestEngine(optimized_config)
            is_result = is_engine.run(df, start_idx=train_start, end_idx=train_end)
            is_results.append(is_result)

            # Run out-of-sample backtest
            oos_engine = BacktestEngine(optimized_config)
            oos_result = oos_engine.run(df, start_idx=test_start, end_idx=test_end)
            oos_results.append(oos_result)

            logger.info(
                f"Window {window_num + 1} Results:\n"
                f"  IS  Sharpe: {is_result.metrics.sharpe_ratio:.3f}, "
                f"Return: {is_result.metrics.total_return_pct:+.2%}, "
                f"Trades: {is_result.metrics.total_trades}\n"
                f"  OOS Sharpe: {oos_result.metrics.sharpe_ratio:.3f}, "
                f"Return: {oos_result.metrics.total_return_pct:+.2%}, "
                f"Trades: {oos_result.metrics.total_trades}"
            )

            window_start += step_bars
            window_num += 1

        if not oos_results:
            logger.warning("Not enough data for walk-forward optimization")
            return {
                "oos_results": [],
                "is_results": [],
                "combined_metrics": BacktestMetrics(),
                "window_params": [],
                "efficiency_ratio": 0,
            }

        # Combine OOS results
        all_oos_trades = []
        for r in oos_results:
            all_oos_trades.extend(r.trades)

        # Combined equity curve
        combined_equity = np.concatenate([r.equity_curve for r in oos_results])
        combined_dd = np.concatenate([r.drawdown_curve for r in oos_results])

        # Calculate combined metrics
        engine = BacktestEngine(self.base_config)
        combined_metrics = engine._calculate_metrics(
            all_oos_trades, combined_equity, combined_dd,
            self.base_config.risk.initial_capital,
            [],
        )

        # Efficiency ratio: OOS / IS performance
        avg_is_sharpe = np.mean([r.metrics.sharpe_ratio for r in is_results])
        avg_oos_sharpe = np.mean([r.metrics.sharpe_ratio for r in oos_results])
        efficiency = avg_oos_sharpe / avg_is_sharpe if avg_is_sharpe != 0 else 0

        summary = {
            "oos_results": oos_results,
            "is_results": is_results,
            "combined_metrics": combined_metrics,
            "window_params": window_params,
            "window_configs": window_configs,
            "efficiency_ratio": efficiency,
            "all_oos_trades": all_oos_trades,
            "combined_equity": combined_equity,
            "combined_drawdown": combined_dd,
        }

        logger.info(
            f"\nWalk-Forward Summary:\n"
            f"  Windows: {len(oos_results)}\n"
            f"  Combined OOS Sharpe: {combined_metrics.sharpe_ratio:.3f}\n"
            f"  Combined OOS Return: {combined_metrics.total_return_pct:+.2%}\n"
            f"  Combined OOS Max DD: {combined_metrics.max_drawdown_pct:.2%}\n"
            f"  WFO Efficiency: {efficiency:.2%}\n"
            f"  Total OOS Trades: {combined_metrics.total_trades}\n"
            f"  OOS Win Rate: {combined_metrics.win_rate:.1%}"
        )

        return summary

    def sensitivity_analysis(
        self,
        df: pd.DataFrame,
        best_params: np.ndarray,
        start_idx: int = 0,
        end_idx: Optional[int] = None,
        perturbation_pct: float = 0.20,
        num_samples: int = 50,
    ) -> dict:
        """
        Test parameter sensitivity by perturbing each parameter.

        Returns dict with sensitivity scores per parameter.
        A robust strategy shows low sensitivity (small metric changes
        with parameter perturbation).
        """
        end_idx = end_idx or len(df)

        # Baseline performance
        base_config = self._config_from_params(best_params)
        base_engine = BacktestEngine(base_config)
        base_result = base_engine.run(df, start_idx=start_idx, end_idx=end_idx)
        base_sharpe = base_result.metrics.sharpe_ratio

        rng = np.random.default_rng(42)
        sensitivities = {}

        for idx, (name, (lo, hi)) in enumerate(
            zip(self.param_names, self.bounds)
        ):
            sharpes = []
            for _ in range(num_samples):
                perturbed = best_params.copy()
                # Random perturbation within +/- perturbation_pct
                delta = (hi - lo) * perturbation_pct
                perturbed[idx] = np.clip(
                    perturbed[idx] + rng.uniform(-delta, delta), lo, hi
                )

                config = self._config_from_params(perturbed)
                engine = BacktestEngine(config)
                try:
                    result = engine.run(df, start_idx=start_idx, end_idx=end_idx)
                    sharpes.append(result.metrics.sharpe_ratio)
                except Exception:
                    sharpes.append(0)

            # Sensitivity = std of metric changes / base metric
            sharpe_std = np.std(sharpes)
            sensitivity = sharpe_std / abs(base_sharpe) if base_sharpe != 0 else sharpe_std

            sensitivities[name] = {
                "sensitivity_score": float(sensitivity),
                "mean_sharpe": float(np.mean(sharpes)),
                "std_sharpe": float(sharpe_std),
                "min_sharpe": float(np.min(sharpes)),
                "max_sharpe": float(np.max(sharpes)),
                "base_sharpe": float(base_sharpe),
            }

            logger.info(
                f"  {name}: sensitivity={sensitivity:.3f}, "
                f"sharpe range=[{np.min(sharpes):.3f}, {np.max(sharpes):.3f}]"
            )

        # Sort by sensitivity (most sensitive first)
        sorted_sens = dict(
            sorted(
                sensitivities.items(),
                key=lambda x: x[1]["sensitivity_score"],
                reverse=True,
            )
        )

        return sorted_sens
