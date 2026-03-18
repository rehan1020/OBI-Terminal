import React, { useEffect, useMemo, useRef } from 'react';

/**
 * Metric cards showing bid/ask ratio, top buy wall, top sell wall.
 */
export default function MetricsCards({ data }) {
  const obi5mHistoryRef = useRef([]);

  useEffect(() => {
    if (!data || typeof data.obi_5m !== 'number') return;

    const nowTs = typeof data.timestamp === 'number' ? data.timestamp : Date.now();
    obi5mHistoryRef.current.push({ ts: nowTs, value: data.obi_5m });

    // Keep at most 2 minutes to compute the 1-minute delta efficiently.
    const cutoff = nowTs - 120_000;
    obi5mHistoryRef.current = obi5mHistoryRef.current.filter((point) => point.ts >= cutoff);
  }, [data?.timestamp, data?.obi_5m]);

  const momentum = useMemo(() => {
    if (!data || typeof data.obi_5m !== 'number') {
      return { label: 'Collecting...', color: 'text-gray-400' };
    }

    const nowTs = typeof data.timestamp === 'number' ? data.timestamp : Date.now();
    const targetTs = nowTs - 60_000;
    const baseline = obi5mHistoryRef.current.find((point) => point.ts <= targetTs);

    if (!baseline) {
      return { label: 'Collecting...', color: 'text-gray-400' };
    }

    if (data.obi_5m > baseline.value) {
      return { label: 'Building ↑', color: 'text-bid' };
    }
    return { label: 'Fading ↓', color: 'text-ask' };
  }, [data?.obi_5m, data?.timestamp]);

  if (!data || !data.depth) return null;

  const { bids, asks } = data.depth;
  const bidVol = bids.reduce((s, b) => s + b.size, 0);
  const askVol = asks.reduce((s, a) => s + a.size, 0);
  const ratio = askVol > 0 ? (bidVol / askVol).toFixed(3) : '—';

  // Largest single level
  const buyWall = bids.length ? bids.reduce((max, b) => (b.size > max.size ? b : max), bids[0]) : null;
  const sellWall = asks.length ? asks.reduce((max, a) => (a.size > max.size ? a : max), asks[0]) : null;

  const cards = [
    {
      label: 'Bid / Ask Ratio',
      value: ratio,
      sub: `B ${bidVol.toFixed(4)}  ·  A ${askVol.toFixed(4)}`,
      color: bidVol >= askVol ? 'text-bid' : 'text-ask',
    },
    {
      label: 'Top Buy Wall',
      value: buyWall ? `$${buyWall.price.toLocaleString()}` : '—',
      sub: buyWall ? `${buyWall.size.toFixed(4)} contracts` : '',
      color: 'text-bid',
    },
    {
      label: 'Top Sell Wall',
      value: sellWall ? `$${sellWall.price.toLocaleString()}` : '—',
      sub: sellWall ? `${sellWall.size.toFixed(4)} contracts` : '',
      color: 'text-ask',
    },
    {
      label: '5M Momentum',
      value: momentum.label,
      sub: 'vs. 1 minute ago',
      color: momentum.color,
    },
  ];

  return (
    <div className="flex flex-col gap-2 px-3 py-3">
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Metrics</h3>
      {cards.map((c) => (
        <div key={c.label} className="bg-surface rounded-lg p-3 border border-border">
          <div className="text-[11px] text-gray-500 mb-0.5">{c.label}</div>
          <div className={`text-lg font-bold ${c.color}`}>{c.value}</div>
          {c.sub && <div className="text-[10px] text-gray-600 mt-0.5">{c.sub}</div>}
        </div>
      ))}

      {/* OBI readouts */}
      <div className="bg-surface rounded-lg p-3 border border-border mt-1">
        <div className="text-[11px] text-gray-500 mb-1">OBI Values</div>
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            { label: 'RT', value: data.obi_realtime },
            { label: '5M', value: data.obi_5m },
            { label: '1H', value: data.obi_1h },
          ].map((o) => (
            <div key={o.label}>
              <div className="text-[10px] text-gray-600">{o.label}</div>
              <div
                className={`text-sm font-mono font-semibold ${
                  o.value >= 0 ? 'text-bid' : 'text-ask'
                }`}
              >
                {o.value?.toFixed(4) ?? '—'}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
