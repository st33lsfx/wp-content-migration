"""
Data fetching module using ccxt for Binance futures data.
Handles historical OHLCV data download with rate limiting and caching.
"""

import os
import time
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

import ccxt
import pandas as pd
import numpy as np

logger = logging.getLogger(__name__)


class DataFetcher:
    """Fetches and manages OHLCV data from Binance via ccxt."""

    # ccxt timeframe to milliseconds mapping
    TIMEFRAME_MS = {
        "1m": 60_000,
        "3m": 180_000,
        "5m": 300_000,
        "15m": 900_000,
        "30m": 1_800_000,
        "1h": 3_600_000,
        "4h": 14_400_000,
        "1d": 86_400_000,
    }

    def __init__(self, config):
        self.config = config
        self.data_dir = config.data.data_dir
        os.makedirs(self.data_dir, exist_ok=True)

        exchange_class = getattr(ccxt, config.data.exchange)
        exchange_params = {"enableRateLimit": True}
        if config.data.market_type == "future":
            exchange_params["options"] = {"defaultType": "future"}
        if config.execution.api_key:
            exchange_params["apiKey"] = config.execution.api_key
            exchange_params["secret"] = config.execution.api_secret

        self.exchange = exchange_class(exchange_params)

    def _cache_path(self, symbol: str, timeframe: str) -> str:
        safe_symbol = symbol.replace("/", "_").replace(":", "_")
        return os.path.join(self.data_dir, f"{safe_symbol}_{timeframe}.parquet")

    def fetch_ohlcv(
        self,
        symbol: Optional[str] = None,
        timeframe: Optional[str] = None,
        since_days: Optional[int] = None,
        use_cache: bool = True,
    ) -> pd.DataFrame:
        """
        Fetch OHLCV data. Uses parquet cache to avoid re-downloading.

        Returns DataFrame with columns:
            timestamp, open, high, low, close, volume
        """
        symbol = symbol or self.config.data.symbol
        timeframe = timeframe or self.config.data.timeframe
        since_days = since_days or self.config.data.lookback_days

        cache_path = self._cache_path(symbol, timeframe)

        # Try loading from cache
        cached_df = None
        if use_cache and os.path.exists(cache_path):
            try:
                cached_df = pd.read_parquet(cache_path)
                last_ts = cached_df["timestamp"].iloc[-1]
                now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
                tf_ms = self.TIMEFRAME_MS.get(timeframe, 900_000)

                # If cache is fresh enough, return it
                if (now_ms - last_ts) < tf_ms * 2:
                    logger.info(
                        f"Cache hit: {len(cached_df)} bars from {cache_path}"
                    )
                    return cached_df

                # Otherwise fetch only new data
                since_ms = int(last_ts)
                logger.info(f"Cache partial: fetching new data since {last_ts}")
            except Exception as e:
                logger.warning(f"Cache read failed: {e}, fetching full dataset")
                cached_df = None

        # Calculate start time
        if cached_df is None:
            since_dt = datetime.now(timezone.utc) - timedelta(days=since_days)
            since_ms = int(since_dt.timestamp() * 1000)

        all_ohlcv = []
        tf_ms = self.TIMEFRAME_MS.get(timeframe, 900_000)
        limit = 1000  # Binance max per request
        current_since = since_ms

        logger.info(
            f"Fetching {symbol} {timeframe} data from "
            f"{datetime.fromtimestamp(since_ms / 1000, tz=timezone.utc)}"
        )

        while True:
            try:
                ohlcv = self.exchange.fetch_ohlcv(
                    symbol, timeframe, since=current_since, limit=limit
                )
            except ccxt.RateLimitExceeded:
                logger.warning("Rate limited, waiting 10s...")
                time.sleep(10)
                continue
            except ccxt.NetworkError as e:
                logger.warning(f"Network error: {e}, retrying in 5s...")
                time.sleep(5)
                continue

            if not ohlcv:
                break

            all_ohlcv.extend(ohlcv)
            last_candle_ts = ohlcv[-1][0]

            # Progress logging
            if len(all_ohlcv) % 10000 == 0:
                dt = datetime.fromtimestamp(
                    last_candle_ts / 1000, tz=timezone.utc
                )
                logger.info(f"  Fetched {len(all_ohlcv)} bars, up to {dt}")

            # Move to next batch
            current_since = last_candle_ts + tf_ms

            now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
            if current_since >= now_ms:
                break

            if len(ohlcv) < limit:
                break

            # Respect rate limits
            time.sleep(self.exchange.rateLimit / 1000)

        if not all_ohlcv:
            if cached_df is not None:
                return cached_df
            raise ValueError(f"No data fetched for {symbol} {timeframe}")

        # Build DataFrame
        new_df = pd.DataFrame(
            all_ohlcv,
            columns=["timestamp", "open", "high", "low", "close", "volume"],
        )

        # Merge with cache if applicable
        if cached_df is not None:
            df = pd.concat([cached_df, new_df]).drop_duplicates(
                subset=["timestamp"]
            )
        else:
            df = new_df.drop_duplicates(subset=["timestamp"])

        df = df.sort_values("timestamp").reset_index(drop=True)

        # Convert types
        for col in ["open", "high", "low", "close", "volume"]:
            df[col] = df[col].astype(float)
        df["timestamp"] = df["timestamp"].astype(np.int64)

        # Add datetime column
        df["datetime"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True)

        # Save cache
        try:
            df.to_parquet(cache_path, index=False)
            logger.info(f"Cached {len(df)} bars to {cache_path}")
        except Exception as e:
            logger.warning(f"Cache write failed: {e}")

        logger.info(
            f"Total: {len(df)} bars from "
            f"{df['datetime'].iloc[0]} to {df['datetime'].iloc[-1]}"
        )
        return df

    def fetch_multi_timeframe(
        self, timeframes: list[str], **kwargs
    ) -> dict[str, pd.DataFrame]:
        """Fetch data for multiple timeframes."""
        result = {}
        for tf in timeframes:
            result[tf] = self.fetch_ohlcv(timeframe=tf, **kwargs)
        return result
