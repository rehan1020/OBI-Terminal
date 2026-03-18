import React from 'react';

/**
 * Compact order-flow metrics panel: CVD, Trade Imbalance, VWAP, Volume summary.
 *
 * @param {{ data: object | null }} props
 */

function fmt(n, digits = 2) {
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(digits);
}

function fmtVol(n) {
  if (!Number.isFinite(n) || n === 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(2);
}

export default function OrderFlowMetrics({ data }) {
  if (!data) {
    return <div className="p-2 text-xs text-gray-500">Loading order flow...</div>;
  }

  const cvd = data.cvd ?? 0;
  const tradeImb = data.trade_imbalance ?? 0;
  const vwap = data.vwap ?? 0;
  const buyVol = data.buy_volume_5m ?? 0;
  const sellVol = data.sell_volume_5m ?? 0;
  const totalVol = buyVol + sellVol;
  const cvdSlope15m = data.cvd_slope_15m ?? 0;
  const volumeRegime = Math.max(0, data.volume_regime ?? 1);
  const nearFlatSlope = Math.abs(cvdSlope15m) < 0.1;

  return (
    <div className="bg-slate-950 p-2 space-y-2 border-b border-slate-800">
      <h3 className="text-gray-400 text-xxs font-semibold uppercase tracking-wider">Order Flow</h3>

      {/* CVD (Session) */}
      <div className="rounded border border-slate-800 bg-slate-900 p-2">
        <div className="text-[10px] text-gray-500">CVD (Session)</div>
        <div className={`text-sm font-semibold ${cvd >= 0 ? 'text-green-400' : 'text-red-400'}`}>
          {cvd >= 0 ? '+' : ''}{fmt(cvd, 2)}
        </div>
        <div className="text-gray-500 text-[10px] mt-1">
          Trend:
          <span className={`ml-1 ${nearFlatSlope ? 'text-gray-400' : cvdSlope15m > 0 ? 'text-green-400' : 'text-red-400'}`}>
            {nearFlatSlope ? '→' : cvdSlope15m > 0 ? '↑' : '↓'} {Math.abs(cvdSlope15m).toFixed(1)}/min
          </span>
        </div>
      </div>

      {/* Trade Imbalance (5m) */}
      <div className="rounded border border-slate-800 bg-slate-900 p-2">
        <div className="text-[10px] text-gray-500">Trade Imbalance (5m)</div>
        <div className={`text-sm font-semibold ${tradeImb >= 0 ? 'text-green-400' : 'text-red-400'}`}>
          {tradeImb >= 0 ? '+' : ''}{fmt(tradeImb, 3)}
        </div>
        <div className="text-[10px] text-gray-500 mt-0.5">
          <span className="text-green-400">Buy: {fmtVol(buyVol)}</span>
          <span className="mx-1">|</span>
          <span className="text-red-400">Sell: {fmtVol(sellVol)}</span>
        </div>
      </div>

      {/* VWAP */}
      <div className="rounded border border-slate-800 bg-slate-900 p-2">
        <div className="text-[10px] text-gray-500">VWAP</div>
        <div className="text-sm font-semibold text-blue-400">
          {vwap > 0 ? fmt(vwap, 2) : 'N/A'}
        </div>
      </div>

      {/* Volume Summary (5m) */}
      <div className="rounded border border-slate-800 bg-slate-900 p-2">
        <div className="text-[10px] text-gray-500">Volume (5m)</div>
        <div className="grid grid-cols-2 gap-1 text-xxs tabular-nums mt-1">
          <span className="text-green-400">Buy {fmtVol(buyVol)}</span>
          <span className="text-red-400 text-right">Sell {fmtVol(sellVol)}</span>
        </div>
        <div className="mt-1 h-1.5 rounded-full bg-slate-700 overflow-hidden">
          {totalVol > 0 && (
            <div
              className="h-full bg-green-500 rounded-full"
              style={{ width: `${(buyVol / totalVol) * 100}%` }}
            />
          )}
        </div>
        <div className="text-gray-500 text-[10px] mt-1">
          Intensity:
          <span className={`ml-1 ${volumeRegime > 1.5 ? 'text-green-400' : volumeRegime < 0.5 ? 'text-red-400' : 'text-gray-400'}`}>
            {volumeRegime.toFixed(1)}x Avg
          </span>
        </div>
      </div>
    </div>
  );
}
