"""
Entry point for running the trading bot as a module.

Usage:
    python -m trading_bot backtest [--mode full|quick]
    python -m trading_bot trade [--mode paper|live]
"""

import sys


def main():
    if len(sys.argv) < 2:
        print("Adaptive VWAP + Volume Profile Trading System")
        print("")
        print("Usage:")
        print("  python -m trading_bot backtest [options]   Run backtest")
        print("  python -m trading_bot trade [options]      Run live/paper trading")
        print("")
        print("Backtest options:")
        print("  --mode full|quick|wfo-only    Backtest mode (default: quick)")
        print("  --symbol BTC/USDT             Trading pair")
        print("  --timeframe 15m               Timeframe")
        print("  --lookback-days 365           Historical data days")
        print("  --capital 10000               Initial capital")
        print("  --data-file path.parquet      Load data from file")
        print("")
        print("Trade options:")
        print("  --mode paper|live             Trading mode (default: paper)")
        print("  --api-key KEY                 Binance API key")
        print("  --api-secret SECRET           Binance API secret")
        print("  --webhook-url URL             Webhook URL for alerts")
        print("  --tv-webhook-url URL          TradingView webhook URL")
        sys.exit(0)

    command = sys.argv[1]
    # Remove the command from argv so argparse works correctly
    sys.argv = [sys.argv[0]] + sys.argv[2:]

    if command == "backtest":
        from .run_backtest import main as backtest_main
        backtest_main()
    elif command == "trade":
        from .run_live import main as live_main
        live_main()
    else:
        print(f"Unknown command: {command}")
        print("Use 'backtest' or 'trade'")
        sys.exit(1)


if __name__ == "__main__":
    main()
