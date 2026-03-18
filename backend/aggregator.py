"""OBI (Order Book Imbalance) calculator and rolling-window aggregator."""

from __future__ import annotations

import datetime
import math
from collections import deque
from dataclasses import dataclass, field
from typing import Deque, List, Tuple

from models import BookLevel


@dataclass
class OBIAggregator:
    """Maintains rolling windows of OBI values for real-time, 5m, and 1h."""

    # Internal storage: deque of (timestamp_ms, obi_value)
    _history: Deque[Tuple[int, float]] = field(default_factory=deque)

    # Window durations in milliseconds
    WINDOW_5M: int = 5 * 60 * 1_000
    WINDOW_1H: int = 60 * 60 * 1_000

    # ── Order flow state (session-based, resets at UTC midnight) ───────────
    cvd: float = 0.0
    buy_volume: float = 0.0
    sell_volume: float = 0.0
    vwap_num: float = 0.0
    vwap_den: float = 0.0
    _trade_history: Deque[Tuple[int, float, str]] = field(default_factory=deque)
    _obi_5m_history: Deque[Tuple[int, float]] = field(default_factory=deque)
    _cvd_history: Deque[Tuple[int, float]] = field(default_factory=deque)
    _last_reset_date: datetime.date | None = None
    _session_start_ts_ms: int | None = None

    # ── public API ─────────────────────────────────────────────────────────

    @staticmethod
    def calculate_obi(bids: List[BookLevel], asks: List[BookLevel]) -> float:
        """
        OBI = (Bid_Vol - Ask_Vol) / (Bid_Vol + Ask_Vol)
        Returns 0.0 when total volume is zero.
        """
        bid_vol = sum(b.size for b in bids)
        ask_vol = sum(a.size for a in asks)
        total = bid_vol + ask_vol
        if total == 0:
            return 0.0
        return (bid_vol - ask_vol) / total

    def record(self, ts_ms: int, obi: float) -> None:
        """Append a new OBI observation and prune stale entries."""
        self._history.append((ts_ms, obi))
        self._prune(ts_ms)

        # Capture rolling 5m OBI snapshots for percentile context chips.
        obi_5m_now = self.avg_5m_weighted()
        self._obi_5m_history.append((ts_ms, obi_5m_now))
        self._prune_obi_5m(ts_ms)

    def realtime(self) -> float:
        """Most recent OBI value."""
        if not self._history:
            return 0.0
        return self._history[-1][1]

    def avg_5m(self) -> float:
        """Average OBI over the last 5 minutes."""
        return self._window_avg(self.WINDOW_5M)

    def avg_5m_weighted(self) -> float:
        """
        Weighted 5-minute OBI average using exponential decay.

        weight = exp(-age_minutes / 2.5)
        Half-life is approximately 2.5 minutes, so recent observations dominate.
        """
        if not self._history:
            return 0.0

        now_ms = self._history[-1][0]
        cutoff = now_ms - self.WINDOW_5M
        weighted_sum = 0.0
        weight_total = 0.0

        for ts_ms, obi in self._history:
            if ts_ms < cutoff:
                continue
            age_minutes = max(0.0, (now_ms - ts_ms) / 60_000)
            weight = math.exp(-age_minutes / 2.5)
            weighted_sum += obi * weight
            weight_total += weight

        if weight_total == 0:
            return 0.0
        return weighted_sum / weight_total

    def avg_1h(self) -> float:
        """Average OBI over the last 1 hour."""
        return self._window_avg(self.WINDOW_1H)

    # ── internals ──────────────────────────────────────────────────────────

    def _window_avg(self, window_ms: int) -> float:
        if not self._history:
            return 0.0
        now = self._history[-1][0]
        cutoff = now - window_ms
        vals = [v for t, v in self._history if t >= cutoff]
        if not vals:
            return 0.0
        return sum(vals) / len(vals)

    def _prune(self, now_ms: int) -> None:
        """Remove entries older than 1 hour (the largest window we need)."""
        cutoff = now_ms - self.WINDOW_1H
        while self._history and self._history[0][0] < cutoff:
            self._history.popleft()

    def _prune_obi_5m(self, now_ms: int) -> None:
        """Remove stored 5m OBI snapshots older than 1 hour."""
        cutoff = now_ms - self.WINDOW_1H
        while self._obi_5m_history and self._obi_5m_history[0][0] < cutoff:
            self._obi_5m_history.popleft()

    # ── Order flow methods ─────────────────────────────────────────────────

    def process_trade(self, ts_ms: int, price: float, size: float, side: str) -> None:
        """Ingest a single trade and update all order-flow accumulators."""
        self._maybe_reset_session()
        if self._session_start_ts_ms is None:
            self._session_start_ts_ms = ts_ms

        if side == "buy":
            self.cvd += size
            self.buy_volume += size
        else:
            self.cvd -= size
            self.sell_volume += size
        self.vwap_num += price * size
        self.vwap_den += size
        self._trade_history.append((ts_ms, size, side))
        self._cvd_history.append((ts_ms, self.cvd))
        self._prune_trades(ts_ms)

    def get_obi_percentile_5m(self, window_minutes: int = 60) -> float:
        """
        Percentile rank of current 5m OBI versus last N minutes.

        percentile = (count(values < current) / total_count) * 100
        Returns neutral 50.0 when history is too short.
        """
        if not self._obi_5m_history:
            return 50.0

        now_ms = self._obi_5m_history[-1][0]
        cutoff = now_ms - (window_minutes * 60_000)
        vals = [v for ts, v in self._obi_5m_history if ts >= cutoff]
        if len(vals) < 10:
            return 50.0

        current = vals[-1]
        below = sum(1 for v in vals if v < current)
        percentile = (below / len(vals)) * 100.0
        return max(0.0, min(100.0, percentile))

    def get_cvd_slope_15m(self) -> float:
        """
        CVD slope over last 15 minutes in units/min.

        Uses two-point slope (oldest/newest in window) for stable lightweight trend context.
        """
        if len(self._cvd_history) < 2:
            return 0.0

        now_ms = self._cvd_history[-1][0]
        cutoff = now_ms - (15 * 60_000)
        start_idx = 0
        for i, (ts, _) in enumerate(self._cvd_history):
            if ts >= cutoff:
                start_idx = i
                break

        ts_start, cvd_start = self._cvd_history[start_idx]
        ts_end, cvd_end = self._cvd_history[-1]
        delta_minutes = (ts_end - ts_start) / 60_000
        if delta_minutes <= 0:
            return 0.0
        return (cvd_end - cvd_start) / delta_minutes

    def get_volume_regime(self) -> float:
        """
        Current 5m volume intensity versus session-average 5m volume.

        ratio = current_5m_volume / session_avg_5m_volume
        """
        total_session_volume = self.buy_volume + self.sell_volume
        if total_session_volume <= 0 or self._session_start_ts_ms is None:
            return 1.0

        now_ms = self._cvd_history[-1][0] if self._cvd_history else self._session_start_ts_ms
        elapsed_ms = max(1, now_ms - self._session_start_ts_ms)
        intervals = max(1.0, elapsed_ms / self.WINDOW_5M)
        session_avg_5m = total_session_volume / intervals
        if session_avg_5m <= 0:
            return 1.0

        current_5m_volume = self.get_buy_volume_5m() + self.get_sell_volume_5m()
        return max(0.0, current_5m_volume / session_avg_5m)

    def _prune_trades(self, now_ms: int) -> None:
        """Remove trades older than 5 minutes from the rolling window."""
        cutoff = now_ms - self.WINDOW_5M
        while self._trade_history and self._trade_history[0][0] < cutoff:
            self._trade_history.popleft()

        # Keep CVD history only as long as needed for 15m slope + margin.
        cvd_cutoff = now_ms - (16 * 60_000)
        while self._cvd_history and self._cvd_history[0][0] < cvd_cutoff:
            self._cvd_history.popleft()

    def get_trade_imbalance_5m(self) -> float:
        """5-min rolling trade imbalance: (buy - sell) / (buy + sell). Range [-1, +1]."""
        buy_vol = 0.0
        sell_vol = 0.0
        for _, size, side in self._trade_history:
            if side == "buy":
                buy_vol += size
            else:
                sell_vol += size
        total = buy_vol + sell_vol
        if total == 0:
            return 0.0
        return (buy_vol - sell_vol) / total

    def get_vwap(self) -> float:
        """Session VWAP = \u03a3(price \u00d7 volume) / \u03a3(volume)."""
        if self.vwap_den == 0:
            return 0.0
        return self.vwap_num / self.vwap_den

    def get_buy_volume_5m(self) -> float:
        """Sum of buy-initiated trade sizes in last 5 minutes."""
        return sum(size for _, size, side in self._trade_history if side == "buy")

    def get_sell_volume_5m(self) -> float:
        """Sum of sell-initiated trade sizes in last 5 minutes."""
        return sum(size for _, size, side in self._trade_history if side == "sell")

    def _maybe_reset_session(self) -> None:
        """Reset session accumulators at UTC midnight."""
        today = datetime.datetime.now(datetime.timezone.utc).date()
        if self._last_reset_date is None:
            self._last_reset_date = today
            return
        if today != self._last_reset_date:
            self.cvd = 0.0
            self.buy_volume = 0.0
            self.sell_volume = 0.0
            self.vwap_num = 0.0
            self.vwap_den = 0.0
            self._session_start_ts_ms = None
            self._last_reset_date = today
