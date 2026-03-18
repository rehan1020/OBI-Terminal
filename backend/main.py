"""
FastAPI server — acts as a bridge between Bitget and the React frontend.

* Ingests order-book data via BitgetWSClient.
* Calculates OBI (Order Book Imbalance) with rolling aggregation.
* Broadcasts processed payloads to all connected frontend clients at ≤ 2 Hz.
* Exposes GET /health for operational monitoring.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from contextlib import asynccontextmanager
from typing import List, Set

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Query
from fastapi.middleware.cors import CORSMiddleware

from aggregator import OBIAggregator
from bitget_ws import BitgetWSClient
from models import (
    BroadcastPayload,
    DepthData,
    DepthLevel,
    DepthSnapshot,
    HealthResponse,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("server")

# Intraday mode: latency budget for fast 5-minute trading reactions.
INTRADAY_LATENCY_THRESHOLD_MS = 200

# ── Shared state ──────────────────────────────────────────────────────────

# All connected frontend WebSocket clients
_clients: Set[WebSocket] = set()

# Latest snapshot (written by Bitget callback, read by broadcaster)
_latest_snapshot: DepthSnapshot | None = None
_snapshot_lock = asyncio.Lock()

# Aggregator
_aggregator = OBIAggregator()

# Bitget client reference (set in lifespan)
_bitget: BitgetWSClient | None = None

# Server start time
_start_time: float = 0.0

# Configurable symbol (default BTCUSDT)
_current_symbol: str = "BTCUSDT"


# ── Callbacks & broadcast ────────────────────────────────────────────────

def _on_depth(snapshot: DepthSnapshot) -> None:
    """Called synchronously from the Bitget message handler."""
    global _latest_snapshot
    _latest_snapshot = snapshot

    # Compute OBI and record
    obi = OBIAggregator.calculate_obi(snapshot.bids, snapshot.asks)
    _aggregator.record(snapshot.ts, obi)


def _on_trade(price: float, size: float, side: str, ts: int) -> None:
    """Called synchronously from the Bitget trade handler."""
    _aggregator.process_trade(ts, price, size, side)


async def _broadcaster() -> None:
    """Broadcast the latest data to all frontend clients at ≤ 2 Hz (500 ms)."""
    global _latest_snapshot
    while True:
        await asyncio.sleep(0.5)

        snap = _latest_snapshot
        if snap is None or not _clients:
            continue

        # Build mid-price
        if snap.bids and snap.asks:
            mid = (snap.bids[0].price + snap.asks[0].price) / 2
        elif snap.bids:
            mid = snap.bids[0].price
        elif snap.asks:
            mid = snap.asks[0].price
        else:
            mid = 0.0

        now_ms = int(time.time() * 1000)

        # True processing latency should be measured from backend receipt time,
        # not exchange event time (which can be ahead/behind local clock).
        processing_latency_ms = round(max(0.0, now_ms - snap.recv_ts), 1)
        logger.debug(
            "Latency calc: now_ms=%s recv_ts=%s processing_latency_ms=%s",
            now_ms,
            snap.recv_ts,
            processing_latency_ms,
        )

        payload = BroadcastPayload(
            timestamp=snap.ts,
            price=round(mid, 2),
            obi_realtime=round(_aggregator.realtime(), 6),
            obi_5m=round(_aggregator.avg_5m_weighted(), 6),
            obi_1h=round(_aggregator.avg_1h(), 6),
            latency=processing_latency_ms,
            is_low_latency=processing_latency_ms <= INTRADAY_LATENCY_THRESHOLD_MS,
            cvd=round(_aggregator.cvd, 4),
            trade_imbalance=round(_aggregator.get_trade_imbalance_5m(), 4),
            vwap=round(_aggregator.get_vwap(), 2),
            buy_volume_5m=round(_aggregator.get_buy_volume_5m(), 4),
            sell_volume_5m=round(_aggregator.get_sell_volume_5m(), 4),
            obi_5m_percentile=round(_aggregator.get_obi_percentile_5m(), 2),
            cvd_slope_15m=round(_aggregator.get_cvd_slope_15m(), 4),
            volume_regime=round(_aggregator.get_volume_regime(), 4),
            depth=DepthData(
                bids=[DepthLevel(price=b.price, size=b.size) for b in snap.bids],
                asks=[DepthLevel(price=a.price, size=a.size) for a in snap.asks],
            ),
        )
        data = payload.model_dump_json()

        dead: list[WebSocket] = []
        for ws in list(_clients):
            try:
                await ws.send_text(data)
            except Exception:
                dead.append(ws)
        for ws in dead:
            _clients.discard(ws)


# ── Lifespan ──────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    global _bitget, _start_time, _current_symbol
    _start_time = time.time()

    _bitget = BitgetWSClient(symbol=_current_symbol, on_depth=_on_depth, on_trade=_on_trade)
    bitget_task = asyncio.create_task(_bitget.start())
    broadcast_task = asyncio.create_task(_broadcaster())

    logger.info("Started Bitget WS client and broadcaster")
    yield

    await _bitget.stop()
    broadcast_task.cancel()
    bitget_task.cancel()
    logger.info("Shutdown complete")


# ── App ───────────────────────────────────────────────────────────────────

app = FastAPI(title="Order Book Imbalance", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    _clients.add(ws)
    logger.info("Frontend client connected (%d total)", len(_clients))
    try:
        while True:
            # Keep connection alive – read client messages (ignored)
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        _clients.discard(ws)
        logger.info("Frontend client disconnected (%d total)", len(_clients))


@app.get("/health", response_model=HealthResponse)
async def health():
    connected = _bitget.connected if _bitget else False
    seq = _bitget.last_seq if _bitget else None
    trades_received = _bitget.trades_received if _bitget else 0
    trades_processed = _bitget.trades_processed if _bitget else 0
    last_trade_ts = _bitget.last_trade_ts if _bitget else None
    return HealthResponse(
        status="Connected" if connected else "Disconnected",
        last_seq=seq,
        trades_received=trades_received,
        trades_processed=trades_processed,
        last_trade_ts=last_trade_ts,
        symbol=_current_symbol,
        uptime_seconds=round(time.time() - _start_time, 1),
    )


@app.post("/symbol")
async def change_symbol(symbol: str = Query(...)):
    """Hot-swap the subscribed symbol (restarts Bitget WS)."""
    global _bitget, _current_symbol, _latest_snapshot
    _current_symbol = symbol.upper()
    _latest_snapshot = None

    if _bitget:
        await _bitget.stop()
    _bitget = BitgetWSClient(symbol=_current_symbol, on_depth=_on_depth, on_trade=_on_trade)
    asyncio.create_task(_bitget.start())
    return {"symbol": _current_symbol}


# ── Entrypoint ────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=False)
