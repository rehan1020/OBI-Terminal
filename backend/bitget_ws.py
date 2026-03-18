"""
Bitget public WebSocket client for USDT-Futures order book and trades.

Responsibilities:
  - Connect, subscribe, maintain heartbeat.
  - CRC32 checksum validation (Bitget signed-int convention).
  - Sequence tracking with gap detection.
  - Exponential-backoff reconnection.
    - Push parsed DepthSnapshot to a callback.
    - Push parsed trade ticks to a callback.
"""

from __future__ import annotations

import asyncio
import json
import logging
import struct
import time
import zlib
from typing import Callable, List, Optional

import websockets
from websockets.exceptions import ConnectionClosed

from models import BookLevel, DepthSnapshot

logger = logging.getLogger("bitget_ws")

# ── Constants ──────────────────────────────────────────────────────────────

BITGET_WS_URL = "wss://ws.bitget.com/v2/ws/public"
HEARTBEAT_INTERVAL = 30  # seconds
MAX_BACKOFF = 60  # seconds


# ── CRC32 helper (Bitget convention: signed 32-bit int) ────────────────────

def _bitget_crc32(bids: list[tuple[str, str]], asks: list[tuple[str, str]]) -> int:
    """
    Bitget CRC32 checksum for books5:
      Interleave bid/ask levels → "price:size" pairs joined by ":"
      Run zlib.crc32 → interpret as *signed* 32-bit integer.

    Bitget interleaves: bid[0].price:bid[0].size:ask[0].price:ask[0].size:...
    """
    parts: list[str] = []
    max_len = max(len(bids), len(asks))
    for i in range(max_len):
        if i < len(bids):
            parts.append(f"{bids[i][0]}:{bids[i][1]}")
        if i < len(asks):
            parts.append(f"{asks[i][0]}:{asks[i][1]}")
    payload = ":".join(parts)
    crc = zlib.crc32(payload.encode("utf-8"))
    # Convert unsigned → signed 32-bit
    return struct.unpack("i", struct.pack("I", crc & 0xFFFFFFFF))[0]


# ── Client class ───────────────────────────────────────────────────────────

class BitgetWSClient:
    """Async Bitget public WebSocket client."""

    def __init__(
        self,
        symbol: str = "BTCUSDT",
        on_depth: Optional[Callable[[DepthSnapshot], None]] = None,
        on_trade: Optional[Callable[[float, float, str, int], None]] = None,
    ) -> None:
        self.symbol = symbol
        self._on_depth = on_depth
        self._on_trade = on_trade
        self._ws: Optional[websockets.WebSocketClientProtocol] = None
        self._running = False
        self._last_seq: Optional[int] = None
        self._backoff = 1  # current backoff seconds

        # Local book state (string values kept for exact checksum payload parity)
        self._bids_raw: dict[str, str] = {}
        self._asks_raw: dict[str, str] = {}

        # Status
        self.connected = False
        self.last_seq: Optional[int] = None
        self.trades_received: int = 0
        self.trades_processed: int = 0
        self.last_trade_ts: Optional[int] = None

        logger.info(
            "Initialized BitgetWSClient symbol=%s on_depth=%s on_trade=%s",
            self.symbol,
            self._on_depth is not None,
            self._on_trade is not None,
        )

    # ── lifecycle ──────────────────────────────────────────────────────────

    async def start(self) -> None:
        """Run the connection loop (reconnects on error)."""
        self._running = True
        while self._running:
            try:
                await self._connect_and_listen()
            except Exception as exc:
                logger.error("Connection error: %s", exc)
            finally:
                self.connected = False

            if not self._running:
                break
            wait = min(self._backoff, MAX_BACKOFF)
            logger.info("Reconnecting in %ss …", wait)
            await asyncio.sleep(wait)
            self._backoff = min(self._backoff * 2, MAX_BACKOFF)

    async def stop(self) -> None:
        self._running = False
        if self._ws:
            await self._ws.close()

    # ── internal ──────────────────────────────────────────────────────────

    async def _connect_and_listen(self) -> None:
        async with websockets.connect(BITGET_WS_URL, ping_interval=None) as ws:
            self._ws = ws
            self.connected = True
            self._backoff = 1  # reset backoff on success
            logger.info("Connected to Bitget WS")

            # Subscribe
            sub_msg = {
                "op": "subscribe",
                "args": [
                    {
                        "instType": "USDT-FUTURES",
                        "channel": "books5",
                        "instId": self.symbol,
                    },
                    {
                        "instType": "USDT-FUTURES",
                        "channel": "trade",
                        "instId": self.symbol,
                    },
                ],
            }
            await ws.send(json.dumps(sub_msg))
            logger.info("Sent subscription: %s", json.dumps(sub_msg))
            logger.info("Subscribed to books5 + trade / %s", self.symbol)

            # Launch heartbeat task
            hb_task = asyncio.create_task(self._heartbeat(ws))

            try:
                async for raw in ws:
                    self._handle_message(raw)
            except ConnectionClosed:
                logger.warning("WebSocket connection closed")
            finally:
                hb_task.cancel()

    async def _heartbeat(self, ws: websockets.WebSocketClientProtocol) -> None:
        """Send ping every HEARTBEAT_INTERVAL seconds."""
        try:
            while True:
                await asyncio.sleep(HEARTBEAT_INTERVAL)
                await ws.send("ping")
                logger.debug("Sent ping")
        except asyncio.CancelledError:
            pass

    # ── message handling ──────────────────────────────────────────────────

    def _handle_message(self, raw: str) -> None:
        if raw == "pong":
            logger.debug("Received pong")
            return

        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            logger.error("Failed to parse JSON: %s", raw[:200])
            return

        # Subscription ack / error
        if "event" in msg:
            if msg.get("event") == "error":
                logger.error("Subscription/Event error: %s", msg)
            else:
                logger.info("Event: %s", msg)
            return

        action = msg.get("action")  # "snapshot" or "update"
        data_list = msg.get("data")
        if not data_list:
            return

        channel = msg.get("arg", {}).get("channel")
        if channel in {"trade", "trades"}:
            self._handle_trade_data(data_list)
        else:
            for entry in data_list:
                self._process_book_entry(action, entry)

    def _process_book_entry(self, action: str | None, entry: dict) -> None:
        recv_ts = int(time.time() * 1000)
        raw_asks = entry.get("asks", [])
        raw_bids = entry.get("bids", [])
        checksum = entry.get("checksum")
        seq = entry.get("seqId") or entry.get("seq")
        prev_seq = entry.get("prevSeqId")
        ts = int(entry.get("ts", 0))

        if action == "snapshot":
            # Full replacement
            self._asks_raw = {str(a[0]): str(a[1]) for a in raw_asks}
            self._bids_raw = {str(b[0]): str(b[1]) for b in raw_bids}
            self._last_seq = int(seq) if seq is not None else None
        else:
            # Incremental update — seq validation
            if self._last_seq is not None and prev_seq is not None and int(prev_seq) != self._last_seq:
                logger.warning(
                    "Sequence gap detected: prevSeqId=%s expected=%s",
                    prev_seq,
                    self._last_seq,
                )
                raise RuntimeError("Sequence gap detected")

            if seq is not None:
                new_seq = int(seq)
                if self._last_seq is not None and new_seq <= self._last_seq:
                    logger.warning("Out-of-order seq: got %s, last %s", new_seq, self._last_seq)
                    raise RuntimeError("Sequence gap detected")
                self._last_seq = new_seq

            # Apply deltas
            for a in raw_asks:
                price = str(a[0])
                size = str(a[1])
                if float(size) == 0.0:
                    self._asks_raw.pop(price, None)
                else:
                    self._asks_raw[price] = size

            for b in raw_bids:
                price = str(b[0])
                size = str(b[1])
                if float(size) == 0.0:
                    self._bids_raw.pop(price, None)
                else:
                    self._bids_raw[price] = size

        # Build sorted top-5 from raw state
        sorted_bids_raw = sorted(self._bids_raw.items(), key=lambda x: float(x[0]), reverse=True)[:5]
        sorted_asks_raw = sorted(self._asks_raw.items(), key=lambda x: float(x[0]))[:5]
        sorted_bids = [BookLevel(price=float(p), size=float(s)) for p, s in sorted_bids_raw]
        sorted_asks = [BookLevel(price=float(p), size=float(s)) for p, s in sorted_asks_raw]

        # CRC32 validation
        if checksum is not None:
            server_crc = int(checksum)
            # Bitget sometimes sends 0 for checksum on this channel; skip strict validation in that case.
            if server_crc != 0:
                local_crc = _bitget_crc32(sorted_bids_raw, sorted_asks_raw)
                if local_crc != server_crc:
                    logger.error(
                        "CRC32 mismatch! local=%s server=%s – triggering reconnect",
                        local_crc,
                        server_crc,
                    )
                    # Reset book state and reconnect
                    self._bids_raw.clear()
                    self._asks_raw.clear()
                    raise RuntimeError("CRC32 checksum mismatch")
            else:
                logger.debug("Received checksum=0 from Bitget; skipped strict CRC validation")

        # Update public state
        self.last_seq = self._last_seq

        # Emit snapshot to callback
        snapshot = DepthSnapshot(
            bids=sorted_bids,
            asks=sorted_asks,
            checksum=int(checksum) if checksum is not None else None,
            seq=self._last_seq,
            ts=ts,
            recv_ts=recv_ts,
        )
        if self._on_depth:
            self._on_depth(snapshot)

    def _handle_trade_data(self, data_list: list) -> None:
        """Parse incoming trade messages and invoke the trade callback."""
        for trade in data_list:
            self.trades_received += 1
            logger.debug("Received trade message: %s", trade)
            try:
                if isinstance(trade, dict):
                    raw_price = trade.get("price", trade.get("px"))
                    raw_size = trade.get("size", trade.get("sz"))
                    raw_side = trade.get("side")
                    raw_ts = trade.get("ts")
                elif isinstance(trade, (list, tuple)) and len(trade) >= 4:
                    raw_ts, raw_price, raw_size, raw_side = trade[0], trade[1], trade[2], trade[3]
                else:
                    raise TypeError("Unsupported trade payload shape")

                price = float(raw_price)
                size = float(raw_size)
                side = str(raw_side).lower()
                ts = int(raw_ts)

                if side not in {"buy", "sell"}:
                    raise ValueError(f"Unexpected trade side={side}")

                logger.debug("Parsed trade: price=%s, size=%s, side=%s, ts=%s", price, size, side, ts)

                if self._on_trade is None:
                    logger.error("Trade callback is not registered; dropping trade")
                    continue

                self._on_trade(price, size, side, ts)
                self.trades_processed += 1
                self.last_trade_ts = ts
                logger.debug("Invoked trade callback for %s", self.symbol)
            except (KeyError, ValueError, TypeError) as exc:
                logger.warning("Failed to parse trade: %s - %s", trade, exc)
            except Exception as exc:
                logger.exception("Trade callback failed for payload %s: %s", trade, exc)
