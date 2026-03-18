# Real-Time Bitget Futures OBI Indicator with Order Flow Analytics

## 1. Executive Summary

This project is a full-stack market microstructure dashboard for Bitget USDT Futures.

It does the following end-to-end:
- Subscribes to Bitget public **`books5` (depth) + `trade`** streams over WebSocket.
- Maintains a local top-of-book state with sequence validation.
- Calculates **Order Book Imbalance (OBI)**:
  - Real-time (latest tick)
  - 5-minute weighted average (exponential decay)
  - 1-hour rolling average
- Calculates **Order Flow Analytics**:
  - Cumulative Volume Delta (CVD) — running total of buy vs sell volume
  - Trade Imbalance (5m) — rolling ratio of aggressive buys vs sells
  - VWAP — Volume-Weighted Average Price
  - Session volume metrics (buy/sell breakdowns)
- Broadcasts normalized payloads to browser clients at a throttled 2 Hz.
- Renders a trading-terminal UI with:
  - Connection state
  - Intraday latency and lag warnings
  - 5M cross alerts
  - Price + OBI chart with VWAP overlay
  - CVD histogram chart
  - Professional DOM-style price ladder with cumulative volume
  - Order flow metrics panel
  - Compact metrics panel

No API keys are used; all data is public.

---

## 2. Project Structure

```text
ob/
├── backend/
│   ├── aggregator.py
│   ├── bitget_ws.py
│   ├── main.py
│   ├── models.py
│   └── requirements.txt
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── postcss.config.js
│   ├── tailwind.config.js
│   ├── vite.config.js
│   └── src/
│       ├── App.jsx
│       ├── index.css
│       ├── main.jsx
│       ├── components/
│       │   ├── CVDChart.jsx
│       │   ├── OrderFlowMetrics.jsx
│       │   ├── OrderBookLadder.jsx              # DOM-style price ladder
│       │   ├── CompactMetrics.jsx
│       │   ├── DepthPanel.jsx
│       │   ├── Header.jsx
│       │   ├── MetricsCards.jsx
│       │   └── PriceChart.jsx
│       └── hooks/
│           └── useOrderBookWS.js
├── docs/
│   └── END_TO_END_PROJECT_GUIDE.md
└── README.md
```

---

## 3. Data Flow (System-Level)

```mermaid
flowchart LR
  A[Bitget Public WS\nwss://ws.bitget.com/v2/ws/public] --> B[backend/bitget_ws.py\nbooks5 + trade subscription]
  B --> C1[Local Book State\nTop-5 Bids/Asks]
  B --> C2[Trade Stream\nprice/size/side/ts]
  C1 --> D[backend/aggregator.py\nOBI + CVD + VWAP + Trade Imbalance]
  C2 --> D
  D --> E[backend/main.py\nBroadcast loop @ 500ms]
  E --> F[FastAPI WS /ws]
  F --> G[frontend hook\nuseOrderBookWS]
  G --> H1[Header]
  G --> H2[PriceChart + VWAP]
  G --> H3[CVDChart]
  G --> H4[OrderBookLadder]
  G --> H5[OrderFlowMetrics]
  G --> H6[CompactMetrics]
```

Pipeline cadence:
- Ingress: as fast as Bitget pushes depth updates.
- Compute: on every parsed depth update.
- Egress to frontend: capped at 2 Hz (`await asyncio.sleep(0.5)`).

---

## 4. Backend Deep Dive

### 4.1 Typed Contracts (`backend/models.py`)

Core model definitions:

```python
class BookLevel(BaseModel):
    price: float
    size: float

class DepthSnapshot(BaseModel):
    asks: List[BookLevel]
    bids: List[BookLevel]
    checksum: Optional[int] = None
    seq: Optional[int] = None
    ts: int
```

Outbound payload contract:

```python
class BroadcastPayload(BaseModel):
    timestamp: int
    price: float
    obi_realtime: float
    obi_5m: float
    obi_1h: float
    latency: float
    is_low_latency: bool
    cvd: float = 0.0
    trade_imbalance: float = 0.0
    vwap: float = 0.0
    buy_volume_5m: float = 0.0
    sell_volume_5m: float = 0.0
    depth: DepthData
```

Depth snapshot note:
- `DepthSnapshot` now includes `recv_ts` (backend local receipt timestamp in ms) for accurate processing-latency measurement.

Health endpoint model:

```python
class HealthResponse(BaseModel):
    status: str
    last_seq: Optional[int] = None
    symbol: str = "BTCUSDT"
    uptime_seconds: float = 0.0
```

Why this matters:
- Keeps API and internal semantics explicit.
- Simplifies frontend expectations.
- Reduces payload drift as code evolves.

---

### 4.2 OBI Computation and Rolling Windows (`backend/aggregator.py`)

Formula:

```python
OBI = (Bid_Vol - Ask_Vol) / (Bid_Vol + Ask_Vol)
```

Implementation excerpt:

```python
@staticmethod
def calculate_obi(bids: List[BookLevel], asks: List[BookLevel]) -> float:
    bid_vol = sum(b.size for b in bids)
    ask_vol = sum(a.size for a in asks)
    total = bid_vol + ask_vol
    if total == 0:
        return 0.0
    return (bid_vol - ask_vol) / total
```

Rolling windows use a `deque[(timestamp_ms, obi)]` and prune to max horizon (1h):

```python
def record(self, ts_ms: int, obi: float) -> None:
    self._history.append((ts_ms, obi))
    self._prune(ts_ms)

def _prune(self, now_ms: int) -> None:
    cutoff = now_ms - self.WINDOW_1H
    while self._history and self._history[0][0] < cutoff:
        self._history.popleft()
```

Computed views:
- `realtime()` returns latest OBI.
- `avg_5m()` returns simple mean over last 5 min.
- `avg_5m_weighted()` returns exponential-decay weighted mean over 5 min.
- `avg_1h()` returns mean over last 60 min.

Weighted 5-minute formula:

```python
weight = exp(-age_minutes / 2.5)
```

#### Order Flow Extensions

The aggregator also maintains session-based order flow metrics:

**Session state (resets at UTC midnight):**
- `cvd`: Cumulative Volume Delta
- `buy_volume` / `sell_volume`: Total buy/sell volumes
- `vwap_num` / `vwap_den`: VWAP accumulators

**Rolling window state (5-minute):**
- `_trade_history`: deque of `(timestamp_ms, size, side)` tuples

**Methods:**

```python
def process_trade(self, ts_ms: int, price: float, size: float, side: str) -> None:
    """Ingest a single trade and update all order-flow accumulators."""
    self._maybe_reset_session()
    if side == "buy":
        self.cvd += size
        self.buy_volume += size
    else:
        self.cvd -= size
        self.sell_volume += size
    self.vwap_num += price * size
    self.vwap_den += size
    self._trade_history.append((ts_ms, size, side))
    self._prune_trades(ts_ms)

def get_trade_imbalance_5m(self) -> float:
    """5-min rolling trade imbalance: (buy - sell) / (buy + sell). Range [-1, +1]."""
    buy_vol = sum(size for _, size, side in self._trade_history if side == "buy")
    sell_vol = sum(size for _, size, side in self._trade_history if side == "sell")
    total = buy_vol + sell_vol
    return (buy_vol - sell_vol) / total if total > 0 else 0.0

def get_vwap(self) -> float:
    """Session VWAP = Σ(price × volume) / Σ(volume)."""
    return self.vwap_num / self.vwap_den if self.vwap_den > 0 else 0.0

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
        self._last_reset_date = today
```

**Why session reset?** CVD loses meaning if it accumulates indefinitely. A daily reset provides a clean "daily delta" view critical for intraday trading.

---

### 4.3 Bitget WS Client (`backend/bitget_ws.py`)

#### Connection + subscription

The client now subscribes to **both** `books5` (depth) and `trade` (executions) channels:

```python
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
```

#### Heartbeat

```python
async def _heartbeat(self, ws):
    while True:
        await asyncio.sleep(HEARTBEAT_INTERVAL)  # 30s
        await ws.send("ping")
```

#### Exponential backoff reconnect

```python
wait = min(self._backoff, MAX_BACKOFF)
await asyncio.sleep(wait)
self._backoff = min(self._backoff * 2, MAX_BACKOFF)
```

Backoff progression: `1s -> 2s -> 4s -> 8s ... -> 60s cap`.

#### Snapshot vs update handling

Snapshot (`action == "snapshot"`):
- Replaces full local raw state for bids/asks.

Update (`action != "snapshot"`):
- Validates sequence continuity.
- Applies deltas:
  - size `0` = remove level
  - else upsert level

#### Sequence integrity

```python
if self._last_seq is not None and prev_seq is not None and int(prev_seq) != self._last_seq:
    raise RuntimeError("Sequence gap detected")
```

This catches dropped/out-of-order updates and triggers a clean reconnect.

#### CRC32 checksum (Bitget signed int)

Checksum payload interleaves bid/ask levels:

```python
def _bitget_crc32(bids: list[tuple[str, str]], asks: list[tuple[str, str]]) -> int:
    parts = []
    for i in range(max(len(bids), len(asks))):
        if i < len(bids):
            parts.append(f"{bids[i][0]}:{bids[i][1]}")
        if i < len(asks):
            parts.append(f"{asks[i][0]}:{asks[i][1]}")
    payload = ":".join(parts)
    crc = zlib.crc32(payload.encode("utf-8"))
    return struct.unpack("i", struct.pack("I", crc & 0xFFFFFFFF))[0]
```

Important production note:
- Some Bitget messages on this stream may carry `checksum = 0`.
- Current logic skips strict mismatch rejection for `0` and validates when non-zero.

```python
if checksum is not None:
    server_crc = int(checksum)
    if server_crc != 0:
        local_crc = _bitget_crc32(sorted_bids_raw, sorted_asks_raw)
        if local_crc != server_crc:
            raise RuntimeError("CRC32 checksum mismatch")
```

#### Trade message parsing

Trade messages arrive with a different structure. Bitget USDT-Futures uses `price`/`size` fields (with `px`/`sz` fallback for compatibility):

```python
def _handle_trade_data(self, data_list: list) -> None:
    """Parse incoming trade messages and invoke the trade callback."""
    for trade in data_list:
        try:
            # Robust field detection: try 'price'/'size' first, fallback to 'px'/'sz'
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
            side = str(raw_side).lower()  # "buy" or "sell"
            ts = int(raw_ts)
            
            if self._on_trade:
                self._on_trade(price, size, side, ts)
                self.trades_processed += 1
                self.last_trade_ts = ts
        except (KeyError, ValueError, TypeError) as exc:
            logger.warning("Failed to parse trade: %s", trade)
```

**Field detection strategy:** Bitget USDT-Futures uses `price`/`size` field names (not `px`/`sz`). The parser tries both patterns for robustness. Trade counters (`trades_received`, `trades_processed`, `last_trade_ts`) enable health monitoring.

---

### 4.4 FastAPI Bridge (`backend/main.py`)

#### Lifecycle

On startup:
- Starts Bitget WS client task.
- Starts broadcaster task.

```python
@asynccontextmanager
async def lifespan(app: FastAPI):
    _bitget = BitgetWSClient(
        symbol=_current_symbol,
        on_depth=_on_depth,
        on_trade=_on_trade  # NEW: trade callback
    )
    bitget_task = asyncio.create_task(_bitget.start())
    broadcast_task = asyncio.create_task(_broadcaster())
    yield
    await _bitget.stop()
    broadcast_task.cancel()
    bitget_task.cancel()
```

Trade callback implementation:

```python
def _on_trade(price: float, size: float, side: str, ts: int) -> None:
    """Called synchronously from the Bitget trade handler."""
    _aggregator.process_trade(ts, price, size, side)
```

#### Broadcast throttling (2Hz)

```python
while True:
    await asyncio.sleep(0.5)
    ...
    await ws.send_text(payload_json)
```

#### Mid-price and latency

```python
mid = (best_bid + best_ask) / 2
latency_ms = max(0.0, now_ms - snap.recv_ts)
```

Intraday latency gate:

```python
INTRADAY_LATENCY_THRESHOLD_MS = 200
is_low_latency = latency_ms <= INTRADAY_LATENCY_THRESHOLD_MS
```

#### Endpoints

- `WS /ws`
  - Pushes processed payload to connected frontend clients.
- `GET /health`
  - Returns backend connectivity + last sequence.
- `POST /symbol?symbol=ETHUSDT`
  - Stops current Bitget client and starts new symbol stream.

---

## 5. Frontend Deep Dive

### 5.1 App shell (`frontend/src/App.jsx`)

Layout:
- Top: Header (status + controls).
- Left column (60%):
  - Price/OBI chart (flex-1).
  - CVD histogram chart (fixed 250px height).
- Center column (25%): professional DOM-style price ladder with cumulative volume and full-row depth bars.
- Right column (15%, scrollable):
  - Order flow metrics panel.
  - Compact metrics panel.

Symbol switch calls backend hot-swap endpoint:

```jsx
const handleSymbolChange = useCallback(async (newSymbol) => {
  setSymbol(newSymbol);
  await fetch(`/symbol?symbol=${newSymbol}`, { method: 'POST' });
}, []);
```

---

### 5.2 WS hook (`frontend/src/hooks/useOrderBookWS.js`)

Responsibilities:
- Open socket to same-origin backend-proxied `/ws`.
- Parse payloads and store latest data.
- Track connection status.
- Auto-reconnect with exponential backoff.
- Flag intraday data lag when timestamp skew exceeds 500ms.
- Detect 5M OBI threshold crosses and raise alerts.

Reconnect snippet:

```jsx
ws.onclose = () => {
  setConnected(false);
  const wait = backoffRef.current;
  backoffRef.current = Math.min(backoffRef.current * 2, 30000);
  setTimeout(connect, wait);
};
```

Lag detection snippet:

```jsx
const diff = Date.now() - payload.timestamp;
setDataLag(Math.abs(diff) > 500);
```

---

### 5.3 Header (`frontend/src/components/Header.jsx`)

Shows:
- Symbol selector dropdown.
- Connection indicator (green/red dot).
- Latency counter in ms.
- Pulsing HIGH LATENCY warning badge.
- Inline intraday cross alert message.

This gives immediate operational confidence for stream quality.

---

### 5.4 Price + OBI chart (`frontend/src/components/PriceChart.jsx`)

Uses `lightweight-charts`:
- Price line (`Mid Price`) on default scale.
- OBI histogram on separate `obi` scale.
- **VWAP overlay** (dashed blue line, only renders when `vwap > 0`).
- Timeframe toggle controls selected OBI stream (`realtime`, `5m`, `1h`).

VWAP series setup:

```jsx
const vwapSeries = chart.addLineSeries({
  color: '#60a5fa',
  lineWidth: 1,
  lineStyle: 2,  // dashed
  title: 'VWAP',
  lastValueVisible: true,
  priceLineVisible: true,
  priceScaleId: 'right',
});
```

Render optimization:

```jsx
requestAnimationFrame(() => {
  priceSeriesRef.current.update({ time: ts, value: data.price });
  obiSeriesRef.current.update({ time: ts, value: obiValue, color });
});
```

This avoids synchronous UI pressure from high-frequency updates.

---

### 5.5 Order Book Ladder (`frontend/src/components/OrderBookLadder.jsx`)

The intraday UI uses a **professional DOM-style price ladder** matching institutional trading terminals:

**Layout (per row):**
- Column 1: **Cumulative volume** (far left, left-aligned) — running total from best bid/ask, orange highlight for values > 3× average
- Column 2: **Size** (center-left) — volume at this specific price level
- Column 3: **Depth bar** (full-row background) — semi-transparent red (asks) or green (bids), opacity scales 15%-40% with volume
- Column 4: **Price** (far right, right-aligned) — monospace formatting

**Visual design:**
- Asks on top (red background gradient, red-300 text)
- Mid-price separator in center (blue highlight with spread display)
- Bids on bottom (green background gradient, green-300 text)
- Compact 20px row height with 11px text for high information density
- Displays up to 25 levels per side
- Hover effect: `brightness-125` for row highlighting

**Performance optimizations:**
- Row rendering is memoized (`React.memo`) with custom comparator to prevent unnecessary re-renders
- All calculations use `useMemo` (cumulative volumes, max volume scaling, highlight thresholds)
- Auto-scroll that re-centers around the mid-price line on updates

**Grid layout:** `grid-cols-[80px_60px_1fr_80px]` — fixed widths for cumulative and price, flexible depth bar center.

### 5.6 Compact Metrics (`frontend/src/components/CompactMetrics.jsx`)

Dense side panel showing:
- Bid/Ask ratio
- OBI 5M and OBI RT
- **OBI Percentile chip** (under OBI 5M card): Shows percentile rank vs 1-hour window, blue highlight for extreme values (>80 or <20)
- Spread
- Latency and low-latency state
- Bid/Ask volume summary

### 5.7 CVD Chart (`frontend/src/components/CVDChart.jsx`)

Histogram visualization of Cumulative Volume Delta:
- Green bars for positive CVD (net buying).
- Red bars for negative CVD (net selling).
- Fixed 250px height below the main price chart.
- Uses TradingView Lightweight Charts `addHistogramSeries` with per-bar dynamic coloring.

```jsx
seriesRef.current.update({
  time: ts,
  value: cvd,
  color: cvd >= 0 ? 'rgba(38, 166, 154, 0.7)' : 'rgba(239, 83, 80, 0.7)',
});
```

### 5.8 Order Flow Metrics (`frontend/src/components/OrderFlowMetrics.jsx`)

Compact panel showing 4 order-flow cards:

1. **CVD (Session)**: Current cumulative volume delta with green/red coloring.
   - **CVD Slope chip** (under CVD card): 15-minute slope indicator (↑/↓/→ x.x/min) with green/red/gray color coding
2. **Trade Imbalance (5m)**: Rolling 5-minute trade balance with buy/sell volume breakdown.
3. **VWAP**: Session volume-weighted average price (shows "N/A" if `vwap === 0`).
4. **Volume Summary (5m)**: Buy/sell volume bars and ratio visualization.
   - **Volume Regime chip** (under Volume card): Shows ratio vs session average (x.x× Avg), green for >1.5, red for <0.5

All values update at 2Hz alongside the rest of the dashboard.

### 5.9 Legacy Components

`DepthPanel.jsx` and `MetricsCards.jsx` are kept in the repo as fallback components but are no longer used in the primary layout.

---

## 6. API Contracts

### 6.1 Health response

`GET /health`

```json
{
  "status": "Connected",
  "last_seq": 191206031386,
  "trades_received": 840,
  "trades_processed": 840,
  "last_trade_ts": 1772873865433,
  "symbol": "BTCUSDT",
  "uptime_seconds": 115.3
}
```

**Trade counters** (added for diagnostics):
- `trades_received`: Total trade messages received from Bitget
- `trades_processed`: Total trades successfully parsed and processed
- `last_trade_ts`: Timestamp (ms) of most recent trade

### 6.2 WS payload

`WS /ws`

```json
{
  "timestamp": 1709736000000,
  "price": 67123.45,
  "obi_realtime": 0.0312,
  "obi_5m": 0.0287,
  "obi_1h": 0.0154,
  "latency": 42.0,
  "is_low_latency": true,
  "cvd": 123.45,
  "trade_imbalance": 0.1234,
  "vwap": 67100.23,
  "buy_volume_5m": 45.67,
  "sell_volume_5m": 32.89,
  "obi_5m_percentile": 78.5,
  "cvd_slope_15m": -12.3,
  "volume_regime": 1.42,
  "depth": {
    "bids": [{ "price": 67120.0, "size": 1.234 }],
    "asks": [{ "price": 67125.0, "size": 0.987 }]
  }
}
```

**Order Flow Fields:**
- `cvd`: Cumulative Volume Delta (session-based, resets at UTC midnight).
- `trade_imbalance`: 5-minute rolling trade balance. Range: [-1.0, +1.0]. Formula: `(buy_vol - sell_vol) / (buy_vol + sell_vol)`.
- `vwap`: Volume-Weighted Average Price for the session. Formula: `Σ(price × volume) / Σ(volume)`.
- `buy_volume_5m`: Total buy-initiated trade volume in last 5 minutes.
- `sell_volume_5m`: Total sell-initiated trade volume in last 5 minutes.

**Statistical Context Chips:**
- `obi_5m_percentile`: Percentile rank of current 5M OBI vs 1-hour window [0-100]. Provides context for "how extreme is this OBI reading?"
- `cvd_slope_15m`: 15-minute CVD slope (units per minute). Positive = accelerating buying, negative = accelerating selling.
- `volume_regime`: Current 5M volume / session average 5M volume ratio. 1.0 = baseline, >1.5 = high activity, <0.5 = low activity.

---

## 7. Operational Runbook

### 7.1 Start backend

From project root:

```bash
python backend/main.py
```

### 7.2 Start frontend

```bash
cd frontend
npm install
npm run dev
```

### 7.3 Open app

- `http://localhost:5173`

### 7.4 Verify live health

```bash
python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8000/health').read().decode())"
```

Expected:
- `status` should become `Connected`.
- `last_seq` should be non-null and continuously advance.

---

## 8. Testing and Validation Checklist

### A. Checksum behavior
- Confirm non-zero checksum messages pass strict validation.
- Confirm checksum mismatches force reconnect.
- Confirm `checksum=0` does not trigger reconnect storms.

### B. Sequence integrity
- Ensure `prevSeqId` mismatch triggers reconnect.
- Ensure monotonically increasing `seqId` accepted.

### C. Latency and lag indicator
- Verify `latency` field updates in header.
- Verify `is_low_latency` switches false above backend 200ms threshold.
- Verify `HIGH LATENCY` badge appears when `is_low_latency=false` OR `payload.latency > 500ms`.
- Note: Frontend uses backend-reported latency only (not client clock comparison) to avoid clock skew false positives.

### C1. Negative latency regression check
- Probe live WS payloads and confirm `latency >= 0` across sampled messages.
- Expected after fix: non-negative values only.

### D. Intraday OBI cross alerts
- Trigger threshold crossings around +/-0.15 in `obi_5m`.
- Confirm alert banner and browser notification behavior.

### E. Broadcast throttle
- Confirm frontend receives updates at about 2 updates/sec (not tick-for-tick Bitget rate).

### F. Symbol switching
- Switch dropdown symbol.
- Verify backend `/symbol` call succeeds.
- Confirm new stream starts and metrics update.

### G. Order Flow Analytics
- **CVD chart**: Verify histogram renders with green (positive) / red (negative) bars.
- **Trade Imbalance**: Confirm value stays within [-1.0, +1.0] range.
- **VWAP**: Verify VWAP line appears on price chart and tracks price movement.
- **Session reset**: Verify CVD/VWAP reset to 0 at UTC midnight (requires multi-hour test).
- **Volume accuracy**: Cross-check `buy_volume_5m + sell_volume_5m` against total trade flow.

### H. Statistical Context Chips
- **OBI Percentile** (`obi_5m_percentile`):
  - Must stay in `[0.0, 100.0]`.
  - Validate manual rank against a captured 1h sample of 5m OBI values.
- **CVD Slope 15m** (`cvd_slope_15m`):
  - Positive when CVD trend rises; negative when CVD trend falls.
  - Units are per-minute and should evolve smoothly, not flicker randomly.
- **Volume Regime** (`volume_regime`):
  - Around `1.0` at baseline.
  - Tends above `1.5` in high activity and below `0.5` in quiet periods.

Manual formulas:

```text
OBI percentile = count(window_values < current) / N * 100
CVD slope      = (cvd_end - cvd_start) / delta_minutes
Volume regime  = current_5m_volume / session_avg_5m_volume
```

---

## 9. Security and Reliability Notes

- Public market data only; no API keys or secrets.
- Network/JSON errors are handled defensively.
- Reconnect logic uses bounded exponential backoff.
- Frontend auto-reconnect avoids permanent disconnected state.
- Payloads are schema-driven with Pydantic.

---

## 9.1 Debug Checklist (Trade Stream + Latency)

Use this checklist when CVD/Order Flow is flat or HIGH LATENCY appears unexpectedly.

1. Start backend with DEBUG logging:

```bash
python -c "import logging; logging.basicConfig(level=logging.DEBUG); import main; import uvicorn; uvicorn.run(main.app, host='0.0.0.0', port=8000)"
```

2. Verify subscribe path:
- Confirm log line with full payload sent to Bitget.
- Confirm two ACK events are received: `books5` and `trade`.
- If you see `channel=trades` with code `30016 Param error`, channel name is wrong.

3. Verify health counters move:

```bash
curl http://localhost:8000/health
```

Expected (sample):

```json
{
  "status": "Connected",
  "last_seq": 194136942406,
  "trades_received": 152,
  "trades_processed": 152,
  "last_trade_ts": 1772870560400,
  "symbol": "BTCUSDT",
  "uptime_seconds": 17.9
}
```

4. Verify WS payload fields are non-zero and changing:
- `cvd`
- `trade_imbalance`
- `vwap`
- `buy_volume_5m`
- `sell_volume_5m`

5. Verify latency behavior:
- Backend logs should show `processing_latency_ms >= 0`.
- Frontend HIGH LATENCY should be driven primarily by `is_low_latency` and only secondarily by positive client skew.

### Expected Healthy Logs

```text
INFO bitget_ws: Initialized BitgetWSClient symbol=BTCUSDT on_depth=True on_trade=True
INFO bitget_ws: Sent subscription: {"op": "subscribe", "args": [{"channel": "books5"}, {"channel": "trade"}]}
INFO bitget_ws: Event: {'event': 'subscribe', 'arg': {'channel': 'books5', ...}}
INFO bitget_ws: Event: {'event': 'subscribe', 'arg': {'channel': 'trade', ...}}
DEBUG bitget_ws: Received trade message: {'ts': '...', 'price': '...', 'size': '...', 'side': 'buy', ...}
DEBUG bitget_ws: Parsed trade: price=..., size=..., side=buy, ts=...
DEBUG bitget_ws: Invoked trade callback for BTCUSDT
DEBUG server: Latency calc: now_ms=..., recv_ts=..., processing_latency_ms=...
```

---

## 10. Known Limitations and Practical Improvements

Current implementation is functional and stable, but production hardening could include:
- Persisting time-series to Redis/TimescaleDB for historical analytics.
- Using exact decimal arithmetic for full precision parity.
- Adding dedicated `/candles` REST endpoint for historical chart candles.
- Auth/rate limiting for public API hardening.
- Structured metrics export (Prometheus) and alerting on reconnect frequency.

Statistical chips performance note:
- Current implementation is in-memory and window-bounded (no DB).
- Additional CPU/memory overhead is expected to be negligible for 2Hz broadcast.
- If future symbol fanout increases, chip computations can be cached on a 1s interval.

---

## 11. File-by-File Responsibilities

- `backend/bitget_ws.py`
  - External market data ingress, validation, reconnection.
- `backend/aggregator.py`
  - OBI math and rolling windows.
- `backend/main.py`
  - Runtime orchestration and client broadcast.
- `backend/models.py`
  - Typed contracts for internal and external payloads.
- `frontend/src/hooks/useOrderBookWS.js`
  - Browser stream transport and resilience.
- `frontend/src/components/PriceChart.jsx`
  - Time-series visualization (price + OBI + VWAP overlay).
- `frontend/src/components/CVDChart.jsx`
  - CVD histogram chart (green/red bars for buy/sell pressure).
- `frontend/src/components/OrderFlowMetrics.jsx`
  - Order flow analytics panel (CVD, trade imbalance, VWAP, volume summary) with statistical context chips (CVD slope 15m, volume regime).
- `frontend/src/components/OrderBookLadder.jsx`
  - Professional DOM-style price ladder with cumulative volume column, full-row depth bars (15-40% opacity scaling), orange highlight for large cumulative values, and compact 20px rows. Grid layout: `[80px_60px_1fr_80px]` for Cumulative | Size | Depth | Price columns.
- `frontend/src/components/CompactMetrics.jsx`
  - Dense intraday metrics panel with OBI percentile chip (1-hour window context).
- `frontend/src/components/Header.jsx`
  - Operator controls + latency telemetry + intraday alert badge.

---

## 12. End-to-End Sequence (Narrative)

1. Backend starts FastAPI lifespan tasks.
2. Bitget client connects and subscribes to **`books5` + `trade`** for selected symbol.
3. Incoming depth snapshot initializes local top-book state.
4. Incremental depth updates mutate raw state with sequence checks.
5. Top 5 bids/asks are sorted and validated with CRC (when checksum usable).
6. Depth callback computes OBI and stores it in rolling window deque.
7. **Trade messages** parsed and processed via `_on_trade()` callback:
   - CVD updated (+=buy, -=sell).
   - VWAP accumulators updated.
   - Trade history deque appended (5-min window).
   - Session reset checked (UTC midnight boundary).
8. Broadcaster wakes every 500ms, builds normalized payload (OBI + order flow), pushes to WS clients.
9. Frontend hook receives payload, updates state, computes lag status.
10. Chart, CVD chart, ladder, order flow metrics, and compact metrics re-render from latest state.
11. On transport failure, both backend and frontend perform controlled reconnects.

This is the complete closed loop from exchange feed to browser visualization.
