import React from 'react';

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'];

/**
 * Header bar — symbol selector, connection indicator, latency counter, data-lag warning.
 */
export default function Header({ symbol, onSymbolChange, connected, latency, dataLag, isLowLatency, intradayAlert }) {
  const highLatency = dataLag || !isLowLatency;

  return (
    <header className="flex items-center justify-between px-4 py-2 bg-panel border-b border-border">
      {/* Left: Logo & symbol selector */}
      <div className="flex items-center gap-4">
        <h1 className="text-lg font-bold tracking-tight text-white">
          OBI <span className="text-accent">Terminal</span>
        </h1>

        <select
          value={symbol}
          onChange={(e) => onSymbolChange(e.target.value)}
          className="bg-surface border border-border rounded px-3 py-1 text-sm text-gray-200 focus:outline-none focus:border-accent"
        >
          {SYMBOLS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {/* Right: status indicators */}
      <div className="flex items-center gap-5 text-sm">
        {highLatency && (
          <span className="px-2 py-0.5 rounded bg-red-900/60 text-red-300 text-xs font-semibold animate-pulse">
            HIGH LATENCY
          </span>
        )}

        {intradayAlert && (
          <span className="px-2 py-0.5 rounded bg-accent/20 text-accent text-xs font-medium">
            {intradayAlert}
          </span>
        )}

        <div className="flex items-center gap-1.5">
          <span className="text-gray-400">Latency</span>
          <span className="font-mono text-white">{Math.round(latency)} ms</span>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              connected ? 'bg-bid shadow-[0_0_6px_rgba(38,166,154,0.6)]' : 'bg-ask shadow-[0_0_6px_rgba(239,83,80,0.6)]'
            }`}
          />
          <span className={connected ? 'text-bid' : 'text-ask'}>
            {connected ? 'Live' : 'Disconnected'}
          </span>
        </div>
      </div>
    </header>
  );
}
