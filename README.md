# Real-Time Bitget Futures Order Book Imbalance Indicator

A full-stack application that streams **USDT-Futures order book data** from Bitget's public WebSocket API, computes an **Order Book Imbalance (OBI)** metric in real time, and visualises it in a dense intraday trading UI with a **professional DOM-style price ladder**.

---

## Project Structure

```
ob/
├── backend/
│   ├── main.py              # FastAPI server (WS broadcast, /health, /symbol)
│   ├── bitget_ws.py          # Bitget public WebSocket client
│   ├── aggregator.py         # OBI calculator & rolling-window aggregator
│   ├── models.py             # Pydantic data models
│   └── requirements.txt      # Python dependencies
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── vite.config.js
│   ├── tailwind.config.js
│   ├── postcss.config.js
│   └── src/
│       ├── main.jsx
│       ├── App.jsx
│       ├── index.css
│       ├── hooks/
│       │   └── useOrderBookWS.js   # WebSocket hook (auto-reconnect)
│       └── components/
│           ├── Header.jsx           # Symbol selector, status, latency
│           ├── PriceChart.jsx       # TradingView chart + OBI histogram + VWAP overlay
│           ├── CVDChart.jsx         # Cumulative Volume Delta histogram
│           ├── OrderFlowMetrics.jsx # Order flow panel (CVD, trade imbalance, VWAP)
│       │   ├── OrderBookLadder.jsx  # DOM-style price ladder (cumulative volume, full-row depth bars)
│       │   ├── CompactMetrics.jsx   # Dense intraday metrics panel
│       │   ├── DepthPanel.jsx       # Legacy depth chart (kept as backup)
│       │   └── MetricsCards.jsx     # Legacy metrics (kept as backup)
└── README.md
```

---

## Prerequisites

| Tool   | Version       |
| ------ | ------------- |
| Python | 3.9 or newer  |
| Node   | 18 or newer   |
| npm    | 9 or newer    |

---

## Quick Start

### 1. Backend

```bash
cd backend

# Create & activate a virtual environment (recommended)
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Start the server (runs on http://localhost:8000)
python main.py
```

The backend will:
- Connect to `wss://ws.bitget.com/v2/ws/public` and subscribe to **`books5` + `trade`** channels (BTCUSDT by default).
- Validate CRC32 checksums and sequence numbers on every depth message.
- Process real-time trade data to calculate **order flow analytics**: CVD, trade imbalance, VWAP.
- Send heartbeat pings every 30 seconds.
- Compute OBI in real-time, **weighted 5-minute** (exponential decay), and 1-hour rolling windows.
- Measure processing latency from **backend receipt time** and publish `is_low_latency` using intraday threshold `200ms`.
- Broadcast processed data over `ws://localhost:8000/ws` at ≤ 2 Hz.

### 2. Frontend

```bash
cd frontend

# Install dependencies
npm install

# Start the dev server (runs on http://localhost:5173)
npm run dev
```

Open **http://localhost:5173** in your browser. The Vite dev server proxies `/ws`, `/health`, and `/symbol` requests to the backend on port 8000.

---

## Architecture

```
Bitget WS ──► bitget_ws.py ──► aggregator.py ──► main.py (FastAPI)
  (books5)       (trade)          (OBI + CVD)          │
                                                        ▼  WS @ /ws (≤2 Hz)
                                                    React App
                                              ┌─────────────────────┐
                                              │ Header              │
                                              │ PriceChart + VWAP   │
                                              │ CVDChart            │
                                              │ OrderBookLadder     │
                                              │ OrderFlowMetrics    │
                                              │ CompactMetrics      │
                                              └─────────────────────┘
```

### Backend Endpoints

| Endpoint        | Type      | Description                                       |
| --------------- | --------- | ------------------------------------------------- |
| `ws://…/ws`     | WebSocket | Broadcasts OBI + depth JSON every 500 ms          |
| `GET /health`   | REST      | Connection status, sequence, trade counters, uptime |
| `POST /symbol`  | REST      | Hot-swap subscribed symbol (e.g. `?symbol=ETHUSDT`) |

### Broadcast Payload (JSON)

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
    "bids": [{ "price": 67120.0, "size": 1.234 }, ...],
    "asks": [{ "price": 67125.0, "size": 0.987 }, ...]
  }
}
```

**Order Flow Fields:**
- `cvd`: Cumulative Volume Delta (session-based, resets at UTC midnight)
- `trade_imbalance`: 5-minute rolling trade balance [-1.0, +1.0]
- `vwap`: Volume-Weighted Average Price (session-based)
- `buy_volume_5m` / `sell_volume_5m`: Rolling 5-minute buy/sell volumes

**Statistical Context Chips:**
- `obi_5m_percentile`: Percentile rank of current 5M OBI vs 1-hour window [0-100]
- `cvd_slope_15m`: 15-minute CVD slope (units per minute)
- `volume_regime`: Current 5M volume / session average 5M volume ratio

---

## Data Integrity

### CRC32 Checksum
The backend implements Bitget's exact CRC32 convention:
1. Interleave bid/ask price levels: `bid[0].price:bid[0].size:ask[0].price:ask[0].size:…`
2. Run `zlib.crc32` on the UTF-8-encoded string.
3. Reinterpret the result as a **signed 32-bit integer** (matching Bitget's format).

If the local checksum doesn't match the server's, the client logs an error and reconnects.

### Sequence Tracking
Every message's `seqId` is compared to the previous. Out-of-order or missing sequences trigger an immediate reconnection.

### Heartbeat
A `ping` frame is sent every **30 seconds** to keep the connection alive.

### Reconnection
Exponential backoff: **1s → 2s → 4s → 8s → … → 60s max**. Backoff resets on successful connection.

---

## Verifying Data Integrity

### Checksum Validation
1. Start the backend with log level DEBUG:
   ```bash
   python -c "import logging; logging.basicConfig(level=logging.DEBUG); from main import app; import uvicorn; uvicorn.run(app, host='0.0.0.0', port=8000)"
   ```
2. Watch the logs. A CRC32 mismatch will print:
   ```
   ERROR bitget_ws: CRC32 mismatch! local=XXXX server=YYYY – triggering reconnect
   ```
3. Under normal conditions, no mismatch should occur.

### Latency Counter
- The **Latency** display in the header shows backend processing latency (ms).
- Backend computes processing latency from local timestamps: `now_ms - recv_ts` (clamped to non-negative).
- Backend sets `is_low_latency = false` when processing latency exceeds **200ms**.
- Frontend marks **HIGH LATENCY** when:
   - `is_low_latency` is `false`, **OR**
   - `payload.latency` (backend-reported) exceeds **500ms**.
- Note: Frontend uses backend-reported latency only (not client clock comparison) to avoid false positives from clock skew.

### Intraday OBI Alerts
- The frontend detects 5M OBI threshold crosses and emits notification/header alerts:
   - Bullish: `prev_obi_5m < 0.15` and `curr_obi_5m >= 0.15`
   - Bearish: `prev_obi_5m > -0.15` and `curr_obi_5m <= -0.15`

---

## Configuration

| Setting                | Location                  | Default    |
| ---------------------- | ------------------------- | ---------- |
| Symbol                 | UI dropdown / POST /symbol | BTCUSDT    |
| Backend port           | `main.py`                 | 8000       |
| Frontend port          | `vite.config.js`          | 5173       |
| Broadcast rate         | `main.py` `_broadcaster`  | 500 ms     |
| Backend low-latency threshold | `main.py` | 200 ms |
| Frontend lag threshold | `useOrderBookWS.js` | 500 ms |
| Heartbeat interval     | `bitget_ws.py`            | 30 s       |
| Max reconnect backoff  | `bitget_ws.py`            | 60 s       |

---

## Troubleshooting

### Negative latency values
- Fixed in current implementation by using backend receipt timestamp (`recv_ts`) instead of exchange timestamp for latency calculation.
- If you still see negatives, restart backend to ensure latest code is loaded:

```bash
python backend/main.py
```

### Frontend dev server exits (`npm run dev` code 1)
- Kill stale Node/Vite processes and restart on explicit port:

```powershell
Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force
cd frontend
npm run dev -- --port 5173
```

### Debug Checklist: Trade Stream + Latency
1. Start backend with DEBUG logs:
   ```bash
   python -c "import logging; logging.basicConfig(level=logging.DEBUG); import main; import uvicorn; uvicorn.run(main.app, host='0.0.0.0', port=8000)"
   ```
2. Confirm dual subscribe ACKs in logs (`books5` and `trade`).
3. Query health repeatedly and verify counters increase:
   ```bash
   curl http://localhost:8000/health
   ```
   Expected fields: `trades_received`, `trades_processed`, `last_trade_ts`.
4. Probe backend WS and verify order-flow fields are non-zero over time:
   - `cvd`
   - `trade_imbalance`
   - `vwap`
   - `buy_volume_5m`
   - `sell_volume_5m`
5. Verify latency behavior:
   - `latency >= 0` always
   - `HIGH LATENCY` appears when backend sets `is_low_latency=false` OR `payload.latency > 500ms`.

### Expected Healthy Log Output
```text
INFO bitget_ws: Initialized BitgetWSClient symbol=BTCUSDT on_depth=True on_trade=True
INFO bitget_ws: Sent subscription: {"op":"subscribe","args":[...,{"channel":"trade",...}]}
INFO bitget_ws: Event: {'event': 'subscribe', 'arg': {'channel': 'books5', ...}}
INFO bitget_ws: Event: {'event': 'subscribe', 'arg': {'channel': 'trade', ...}}
DEBUG bitget_ws: Received trade message: {'ts': '...', 'price': '67796.7', 'size': '0.0037', 'side': 'buy', ...}
DEBUG bitget_ws: Parsed trade: price=67796.7, size=0.0037, side=buy, ts=...
DEBUG bitget_ws: Invoked trade callback for BTCUSDT
DEBUG server: Latency calc: now_ms=..., recv_ts=..., processing_latency_ms=...
```

---

## Tech Stack

- **Backend:** Python 3.9+, FastAPI, uvicorn, websockets, Pydantic
- **Frontend:** React 18 (Vite), TradingView Lightweight Charts, Recharts, Tailwind CSS
- **Communication:** WebSocket (Bitget → Backend), WebSocket (Backend → Frontend)
- **No API keys required** — uses only public market data.

---

## Statistical Chips Testing Guide

New lightweight context fields in WS payload:
- `obi_5m_percentile` (0 to 100)
- `cvd_slope_15m` (units per minute)
- `volume_regime` (ratio; 1.0 is baseline)

Manual validation checklist:
1. Verify payload fields are present and updating:
   - Open browser devtools WS messages or run a local WS probe.
2. OBI percentile sanity checks:
   - Must stay within `[0, 100]`.
   - Early lifecycle (insufficient history) should stay near neutral behavior.
3. CVD slope direction checks:
   - Rising CVD should produce positive slope values.
   - Falling CVD should produce negative slope values.
4. Volume regime checks:
   - Around `1.0` during baseline flow.
   - Above `1.5` during bursts.
   - Below `0.5` during thin flow windows.

Cross-check formulas:
```text
OBI percentile = count(window_values < current) / N * 100
CVD slope      = (cvd_end - cvd_start) / delta_minutes
Volume regime  = current_5m_volume / session_avg_5m_volume
```

## Performance Notes

- No new dependencies were added.
- Statistical methods use in-memory rolling deques and bounded windows (1h / 15m / 5m).
- Broadcast loop remains at `500ms` (2Hz).
- Expected overhead is low and should be negligible relative to existing ingest/broadcast cost.
- If needed, these context values can be cached at 1s cadence without changing payload contract.


##NOTE

- Any losses occurred due to the use of this project is not the responsibility of the creator.
