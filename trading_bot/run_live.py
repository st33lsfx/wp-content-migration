#!/usr/bin/env python3
"""
Live/Paper Trading Runner

Usage:
    # Paper trading (default):
    python -m trading_bot.run_live

    # Live trading (requires API keys in config or environment):
    python -m trading_bot.run_live --mode live

    # With custom settings:
    python -m trading_bot.run_live --symbol BTC/USDT --timeframe 15m --capital 10000
"""

import os
import sys
import logging
import argparse

from .config.settings import SystemConfig
from .execution.live_trader import LiveTrader

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


def main():
    parser = argparse.ArgumentParser(
        description="Adaptive VWAP-VP Trading Bot - Live/Paper Trader"
    )
    parser.add_argument(
        "--mode", choices=["paper", "live"], default="paper",
        help="Trading mode (paper or live)",
    )
    parser.add_argument("--symbol", default="BTC/USDT", help="Trading pair")
    parser.add_argument("--timeframe", default="15m", help="Timeframe")
    parser.add_argument("--capital", type=float, default=10000, help="Initial capital")
    parser.add_argument("--api-key", default=None, help="Exchange API key")
    parser.add_argument("--api-secret", default=None, help="Exchange API secret")
    parser.add_argument("--webhook-url", default=None, help="Webhook URL for alerts")
    parser.add_argument("--tv-webhook-url", default=None, help="TradingView webhook URL")
    args = parser.parse_args()

    config = SystemConfig()
    config.data.symbol = args.symbol
    config.data.timeframe = args.timeframe
    config.risk.initial_capital = args.capital
    config.execution.mode = args.mode

    # API keys from args or environment
    config.execution.api_key = (
        args.api_key
        or os.environ.get("BINANCE_API_KEY", "")
    )
    config.execution.api_secret = (
        args.api_secret
        or os.environ.get("BINANCE_API_SECRET", "")
    )

    # Webhooks
    if args.webhook_url:
        config.execution.webhook_enabled = True
        config.execution.webhook_url = args.webhook_url
    if args.tv_webhook_url:
        config.execution.tv_alerts_enabled = True
        config.execution.tv_webhook_url = args.tv_webhook_url

    # Safety check for live mode
    if args.mode == "live":
        if not config.execution.api_key or not config.execution.api_secret:
            logger.error("Live mode requires API key and secret!")
            logger.error("Set via --api-key/--api-secret or BINANCE_API_KEY/BINANCE_API_SECRET env vars")
            sys.exit(1)

        print("\n" + "=" * 60)
        print("  !! WARNING: LIVE TRADING MODE !!")
        print("  This will execute REAL trades with REAL money.")
        print(f"  Symbol:  {args.symbol}")
        print(f"  Capital: ${args.capital:,.2f}")
        print("  Max leverage: 5x")
        print("  Max drawdown limit: 15%")
        print("=" * 60)
        confirm = input("\nType 'YES' to confirm live trading: ")
        if confirm != "YES":
            print("Aborted.")
            sys.exit(0)

    print("\n" + "=" * 60)
    print(f"  Adaptive VWAP + Volume Profile Trading Bot")
    print(f"  Mode:    {'PAPER' if args.mode == 'paper' else 'LIVE'}")
    print(f"  Symbol:  {args.symbol} ({args.timeframe})")
    print(f"  Capital: ${args.capital:,.2f}")
    print("=" * 60 + "\n")

    print("  DISCLAIMER: No strategy guarantees profits.")
    print("  Past backtest performance != future results.")
    print("  Use at your own risk.\n")

    trader = LiveTrader(config)
    trader.run()


if __name__ == "__main__":
    main()
