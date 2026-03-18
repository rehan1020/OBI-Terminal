import React, { useMemo } from 'react';

function fmt(n, digits = 3) {
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(digits);
}

function cardTone(value) {
  return value >= 0 ? 'text-green-400' : 'text-red-400';
}

export default function CompactMetrics({ data }) {
  const stats = useMemo(() => {
    if (!data?.depth) return null;

    const bidVol = data.depth.bids.reduce((sum, b) => sum + (Number(b.size) || 0), 0);
    const askVol = data.depth.asks.reduce((sum, a) => sum + (Number(a.size) || 0), 0);
    const ratio = bidVol / Math.max(askVol, 0.001);

    const bestBid = data.depth.bids[0]?.price ?? 0;
    const bestAsk = data.depth.asks[0]?.price ?? 0;
    const spread = bestAsk && bestBid ? bestAsk - bestBid : 0;

    return {
      bidVol,
      askVol,
      ratio,
      spread,
      lowLatency: !!data.is_low_latency,
      latency: data.latency ?? 0,
    };
  }, [data]);

  if (!data || !stats) {
    return <div className="p-2 text-xs text-gray-500">Loading metrics...</div>;
  }

  const items = [
    {
      label: 'Bid/Ask',
      value: fmt(stats.ratio, 2),
      tone: stats.ratio >= 1 ? 'text-green-400' : 'text-red-400',
    },
    {
      label: 'OBI 5M',
      value: fmt(data.obi_5m, 3),
      tone: cardTone(data.obi_5m),
    },
    {
      label: 'OBI RT',
      value: fmt(data.obi_realtime, 3),
      tone: cardTone(data.obi_realtime),
    },
    {
      label: 'Spread',
      value: fmt(stats.spread, 1),
      tone: 'text-blue-300',
    },
    {
      label: 'Latency',
      value: `${Math.round(stats.latency)} ms`,
      tone: stats.lowLatency ? 'text-green-400' : 'text-red-400',
    },
  ];

  return (
    <div className="bg-slate-950 p-2 space-y-2">
      <h3 className="text-gray-400 text-xxs font-semibold uppercase tracking-wider">Metrics</h3>

      {items.map((item) => (
        <div key={item.label} className="rounded border border-slate-800 bg-slate-900 p-2">
          <div className="text-[10px] text-gray-500">{item.label}</div>
          <div className={`text-sm font-semibold ${item.tone}`}>{item.value}</div>
          {item.label === 'OBI 5M' && (
            <div className="text-gray-500 text-[10px] mt-1">
              Context:
              <span className={`ml-1 ${((data.obi_5m_percentile ?? 50) > 80 || (data.obi_5m_percentile ?? 50) < 20) ? 'text-blue-400' : 'text-gray-400'}`}>
                [{Math.max(0, Math.min(100, data.obi_5m_percentile ?? 50)).toFixed(0)}th%]
              </span>
            </div>
          )}
        </div>
      ))}

      <div className="rounded border border-slate-800 bg-slate-900 p-2">
        <div className="text-[10px] text-gray-500">Volume</div>
        <div className="grid grid-cols-2 gap-1 text-xxs tabular-nums mt-1">
          <span className="text-green-400">B {fmt(stats.bidVol, 1)}</span>
          <span className="text-red-400 text-right">A {fmt(stats.askVol, 1)}</span>
        </div>
      </div>
    </div>
  );
}
