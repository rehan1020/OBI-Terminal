"""Pydantic models for data structures used throughout the backend."""

from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


# ── Bitget WebSocket messages ──────────────────────────────────────────────

class BookLevel(BaseModel):
    """Single price level in the order book."""
    price: float
    size: float


class DepthSnapshot(BaseModel):
    """Parsed depth snapshot / update from Bitget."""
    asks: List[BookLevel]
    bids: List[BookLevel]
    checksum: Optional[int] = None
    seq: Optional[int] = None
    ts: int  # Bitget server timestamp (ms)
    recv_ts: int  # Backend receipt timestamp (ms)


# ── Frontend broadcast payload ─────────────────────────────────────────────

class DepthLevel(BaseModel):
    """Single depth level sent to the frontend."""
    price: float
    size: float


class BroadcastPayload(BaseModel):
    """JSON payload pushed over WS to every connected frontend."""
    timestamp: int = Field(..., description="Bitget server timestamp (ms)")
    price: float = Field(..., description="Mid-price")
    obi_realtime: float = Field(..., description="Instantaneous OBI")
    obi_5m: float = Field(..., description="5-minute rolling average OBI")
    obi_1h: float = Field(..., description="1-hour rolling average OBI")
    latency: float = Field(..., description="Processing latency (ms)")
    is_low_latency: bool = Field(..., description="True when backend latency is within intraday threshold")
    cvd: float = Field(0.0, description="Cumulative Volume Delta (session)")
    trade_imbalance: float = Field(0.0, description="5-min rolling trade imbalance [-1, +1]")
    vwap: float = Field(0.0, description="Session VWAP")
    buy_volume_5m: float = Field(0.0, description="Buy volume in last 5 minutes")
    sell_volume_5m: float = Field(0.0, description="Sell volume in last 5 minutes")
    obi_5m_percentile: float = Field(50.0, ge=0.0, le=100.0, description="Current 5m OBI percentile vs 1h context")
    cvd_slope_15m: float = Field(0.0, description="CVD trend slope over 15 minutes (units/min)")
    volume_regime: float = Field(1.0, ge=0.0, description="Current 5m volume intensity vs session average")
    depth: DepthData


class DepthData(BaseModel):
    """Top-5 bids & asks forwarded to the frontend."""
    bids: List[DepthLevel]
    asks: List[DepthLevel]


# Re-declare BroadcastPayload.depth after DepthData is defined
BroadcastPayload.model_rebuild()


# ── Health endpoint ────────────────────────────────────────────────────────

class HealthResponse(BaseModel):
    status: str = Field(..., description="Connected | Disconnected")
    last_seq: Optional[int] = None
    trades_received: int = 0
    trades_processed: int = 0
    last_trade_ts: Optional[int] = None
    symbol: str = "BTCUSDT"
    uptime_seconds: float = 0.0
