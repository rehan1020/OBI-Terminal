import React, { useEffect, useRef } from 'react';
import { createChart } from 'lightweight-charts';

const OBI_COLORS = {
  positive: 'rgba(38, 166, 154, 0.7)',
  negative: 'rgba(239, 83, 80, 0.7)',
};

/**
 * TradingView Lightweight Charts — price line + OBI histogram pane.
 */
export default function PriceChart({ data, obiTimeframe, onTimeframeChange }) {
  const containerRef = useRef(null);
  const priceSeriesRef = useRef(null);
  const obiSeriesRef = useRef(null);
  const vwapSeriesRef = useRef(null);

  // ── Create chart once ────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        // Use v4-compatible background shape to avoid runtime crashes.
        background: { color: '#0f1117' },
        textColor: '#9ca3af',
        fontSize: 12,
      },
      grid: {
        vertLines: { color: '#1e2230' },
        horzLines: { color: '#1e2230' },
      },
      crosshair: {
        mode: 0,
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: true,
        borderColor: '#1e2230',
      },
      rightPriceScale: {
        borderColor: '#1e2230',
      },
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight,
    });
    // Price line series
    const priceSeries = chart.addLineSeries({
      color: '#2962ff',
      lineWidth: 2,
      priceScaleId: 'right',
      title: 'Mid Price',
    });
    priceSeriesRef.current = priceSeries;

    // OBI histogram (separate pane)
    const obiSeries = chart.addHistogramSeries({
      priceScaleId: 'obi',
      title: 'OBI',
      priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
    });
    // Scale OBI pane smaller
    const obiScale = chart.priceScale('obi');
    if (obiScale && typeof obiScale.applyOptions === 'function') {
      obiScale.applyOptions({
        scaleMargins: { top: 0.8, bottom: 0 },
      });
    }
    obiSeriesRef.current = obiSeries;

    // VWAP line overlay on price pane
    const vwapSeries = chart.addLineSeries({
      color: '#60a5fa',
      lineWidth: 1,
      lineStyle: 2,
      title: 'VWAP',
      lastValueVisible: true,
      priceLineVisible: true,
      priceScaleId: 'right',
    });
    vwapSeriesRef.current = vwapSeries;

    // Resize handler
    const handleResize = () => {
      if (containerRef.current) {
        chart.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
      }
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, []);

  // ── Push new data points ─────────────────────────────────────────────
  useEffect(() => {
    if (!data || !priceSeriesRef.current || !obiSeriesRef.current) return;

    const ts = Math.floor(data.timestamp / 1000); // seconds

    // Select OBI value based on chosen timeframe
    let obiValue = data.obi_realtime;
    if (obiTimeframe === '5m') obiValue = data.obi_5m;
    if (obiTimeframe === '1h') obiValue = data.obi_1h;

    // Use requestAnimationFrame to batch chart updates
    requestAnimationFrame(() => {
      try {
        priceSeriesRef.current.update({ time: ts, value: data.price });
        obiSeriesRef.current.update({
          time: ts,
          value: obiValue,
          color: obiValue >= 0 ? OBI_COLORS.positive : OBI_COLORS.negative,
        });
        if (data.vwap > 0 && vwapSeriesRef.current) {
          vwapSeriesRef.current.update({ time: ts, value: data.vwap });
        }
      } catch {
        // ignore lightweight-charts ordering errors
      }
    });
  }, [data, obiTimeframe]);

  return (
    <div className="flex flex-col h-full">
      {/* Timeframe toggles */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-panel border-b border-border">
        <span className="text-xs text-gray-500 mr-1">OBI View</span>
        {['realtime', '5m', '1h'].map((tf) => (
          <button
            key={tf}
            onClick={() => onTimeframeChange(tf)}
            className={`px-2.5 py-0.5 rounded text-xs font-medium transition ${
              obiTimeframe === tf
                ? 'bg-accent text-white'
                : 'bg-surface text-gray-400 hover:text-gray-200'
            }`}
          >
            {tf === 'realtime' ? 'RT' : tf.toUpperCase()}
          </button>
        ))}
      </div>

      {/* Chart container */}
      <div ref={containerRef} className="flex-1 min-h-0" />
    </div>
  );
}
