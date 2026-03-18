import React, { memo, useMemo, useRef, useEffect } from 'react';

const MAX_LEVELS = 25;

/* ─── Formatting Helpers ─── */
function formatVolume(value) {
  if (!Number.isFinite(value) || value === 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toFixed(1);
}

function formatPrice(value) {
  if (!Number.isFinite(value)) return '--';
  return value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/* ─── Calculation Helpers ─── */
function calculateCumulative(levels) {
  let cumulative = 0;
  return levels.map((level) => {
    cumulative += Number(level.size) || 0;
    return { ...level, cumulative };
  });
}

function calculateMaxVolume(bids, asks) {
  const allVolumes = [...bids, ...asks].map((l) => Number(l.size) || 0);
  return Math.max(...allVolumes, 0.001);
}

function calculateHighlightThreshold(bidsWithCum, asksWithCum) {
  const all = [...bidsWithCum, ...asksWithCum];
  if (all.length === 0) return Infinity;
  const avg = all.reduce((s, l) => s + l.cumulative, 0) / all.length;
  return avg * 3;
}

/* ─── Row Component (Memoized) ─── */
const OrderBookRow = memo(
  function OrderBookRow({ level, type, maxVol, highlightThreshold }) {
    const { price, size, cumulative } = level;
    const vol = Number(size) || 0;
    const isAsk = type === 'ask';

    // Background opacity scales 15%-40% with volume
    const opacity = 0.15 + (vol / maxVol) * 0.25;

    // Inner depth bar width
    const barPct = Math.min(100, (vol / maxVol) * 100);

    // Large cumulative highlight
    const highlightCum = cumulative > highlightThreshold;

    return (
      <div
        className="ob-row grid grid-cols-[80px_60px_1fr_80px] items-center gap-2 px-2 relative cursor-pointer hover:brightness-125"
        style={{
          height: '20px',
          backgroundColor: isAsk
            ? `rgba(239, 68, 68, ${opacity})`
            : `rgba(16, 185, 129, ${opacity})`,
        }}
      >
        {/* Cumulative Volume – far left */}
        <span
          className={`text-left font-semibold tabular-nums truncate text-[11px] leading-5 ${
            highlightCum ? 'text-orange-400' : 'text-gray-200'
          }`}
        >
          {formatVolume(cumulative)}
        </span>

        {/* Size */}
        <span
          className={`text-center tabular-nums truncate text-[11px] leading-5 ${
            isAsk ? 'text-red-300' : 'text-green-300'
          }`}
        >
          {formatVolume(vol)}
        </span>

        {/* Depth bar overlay */}
        <div className="relative h-full flex items-center overflow-hidden">
          <div
            className={`absolute inset-y-0 left-0 ${isAsk ? 'bg-red-600' : 'bg-green-600'}`}
            style={{ width: `${barPct}%`, opacity: 0.3 }}
          />
        </div>

        {/* Price – far right */}
        <span
          className={`text-right tabular-nums truncate text-[11px] leading-5 ${
            isAsk ? 'text-red-300' : 'text-green-300'
          }`}
        >
          {formatPrice(Number(price))}
        </span>
      </div>
    );
  },
  (prev, next) =>
    prev.level.price === next.level.price &&
    prev.level.size === next.level.size &&
    prev.level.cumulative === next.level.cumulative &&
    prev.maxVol === next.maxVol,
);

/* ─── Header ─── */
function OrderBookHeader() {
  return (
    <div className="grid grid-cols-[80px_60px_1fr_80px] gap-2 px-2 py-1 bg-gray-800 text-gray-400 text-[10px] font-semibold border-b border-gray-700 uppercase tracking-wider select-none">
      <span className="text-left">Cum</span>
      <span className="text-center">Size</span>
      <span className="text-center">Depth</span>
      <span className="text-right">Price</span>
    </div>
  );
}

/* ─── Mid-Price Line ─── */
function MidPriceLine({ price, spread }) {
  return (
    <div className="bg-blue-900/60 border-y border-blue-700 px-2 py-1 flex items-center justify-between select-none">
      <span className="text-blue-200 font-bold text-[10px]">MID</span>
      <span className="text-blue-100 font-mono font-bold text-xs tabular-nums">
        {formatPrice(price)}
      </span>
      <span className="text-blue-300 text-[10px] tabular-nums">
        Spd {spread.toFixed(1)}
      </span>
    </div>
  );
}

/* ─── Main Component ─── */
export default function OrderBookLadder({ data }) {
  const scrollRef = useRef(null);
  const midRef = useRef(null);

  const bidsRaw = data?.depth?.bids ?? [];
  const asksRaw = data?.depth?.asks ?? [];
  const midPrice = Number(data?.price ?? 0);

  // Sort & limit
  const asks = useMemo(
    () =>
      [...asksRaw]
        .sort((a, b) => Number(a.price) - Number(b.price))
        .slice(0, MAX_LEVELS),
    [asksRaw],
  );

  const bids = useMemo(
    () =>
      [...bidsRaw]
        .sort((a, b) => Number(b.price) - Number(a.price))
        .slice(0, MAX_LEVELS),
    [bidsRaw],
  );

  // Cumulative volumes
  // Asks: cumulate from best ask (index 0 = lowest) outward
  const asksWithCum = useMemo(() => calculateCumulative(asks), [asks]);
  // Bids: cumulate from best bid (index 0 = highest) downward
  const bidsWithCum = useMemo(() => calculateCumulative(bids), [bids]);

  // Scaling
  const maxVol = useMemo(() => calculateMaxVolume(bids, asks), [bids, asks]);
  const highlightThreshold = useMemo(
    () => calculateHighlightThreshold(bidsWithCum, asksWithCum),
    [bidsWithCum, asksWithCum],
  );

  // Reverse asks for display (highest price on top)
  const asksDisplay = useMemo(() => [...asksWithCum].reverse(), [asksWithCum]);

  // Spread
  const spread =
    asks.length > 0 && bids.length > 0
      ? Number(asks[0].price) - Number(bids[0].price)
      : 0;

  // Auto-scroll to keep mid-price centered
  useEffect(() => {
    const container = scrollRef.current;
    const mid = midRef.current;
    if (!container || !mid) return;
    const targetTop = mid.offsetTop - container.clientHeight / 2 + mid.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  }, [data?.timestamp]);

  if (!data?.depth) {
    return (
      <div className="h-full grid place-items-center text-xs text-gray-500">
        Loading ladder...
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-gray-900 font-mono text-xs overflow-hidden select-none">
      <OrderBookHeader />

      <div ref={scrollRef} className="flex-1 overflow-y-auto ob-container">
        {/* Asks (top → red, highest price first) */}
        {asksDisplay.map((ask) => (
          <OrderBookRow
            key={`a-${ask.price}`}
            level={ask}
            type="ask"
            maxVol={maxVol}
            highlightThreshold={highlightThreshold}
          />
        ))}

        {/* Mid-Price Line */}
        <div ref={midRef}>
          <MidPriceLine price={midPrice} spread={spread} />
        </div>

        {/* Bids (bottom → green, highest price first) */}
        {bidsWithCum.map((bid) => (
          <OrderBookRow
            key={`b-${bid.price}`}
            level={bid}
            type="bid"
            maxVol={maxVol}
            highlightThreshold={highlightThreshold}
          />
        ))}
      </div>
    </div>
  );
}
