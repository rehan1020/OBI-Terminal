import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from 'recharts';

/**
 * Bar chart showing top-5 bid & ask levels side by side.
 * Bids are shown as positive (green), asks as negative (red).
 */
export default function DepthPanel({ depth }) {
  if (!depth) return null;

  // Merge bids & asks into a single dataset for a butterfly / mirrored bar chart.
  const chartData = [];

  // Asks (top → bottom = highest ask first)
  const sortedAsks = [...depth.asks].sort((a, b) => b.price - a.price);
  for (const lvl of sortedAsks) {
    chartData.push({
      price: lvl.price.toLocaleString(undefined, { minimumFractionDigits: 1 }),
      volume: -lvl.size, // negative = ask side
      type: 'ask',
    });
  }

  // Bids (top → bottom = highest bid first)
  const sortedBids = [...depth.bids].sort((a, b) => b.price - a.price);
  for (const lvl of sortedBids) {
    chartData.push({
      price: lvl.price.toLocaleString(undefined, { minimumFractionDigits: 1 }),
      volume: lvl.size,
      type: 'bid',
    });
  }

  return (
    <div className="flex flex-col h-full">
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider px-3 pt-3 pb-1">
        Live Depth
      </h3>
      <div className="flex-1 min-h-0 px-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 12, bottom: 4, left: 8 }}>
            <XAxis type="number" hide />
            <YAxis
              type="category"
              dataKey="price"
              tick={{ fill: '#9ca3af', fontSize: 11 }}
              width={80}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              contentStyle={{ background: '#161a25', border: '1px solid #1e2230', borderRadius: 6, fontSize: 12 }}
              labelStyle={{ color: '#e5e7eb' }}
              formatter={(v) => [Math.abs(v).toFixed(4), v >= 0 ? 'Bid' : 'Ask']}
            />
            <ReferenceLine x={0} stroke="#1e2230" />
            <Bar dataKey="volume" radius={[2, 2, 2, 2]} maxBarSize={18}>
              {chartData.map((entry, idx) => (
                <Cell key={idx} fill={entry.type === 'bid' ? '#26a69a' : '#ef5350'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
