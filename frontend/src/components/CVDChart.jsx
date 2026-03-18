import React, { useEffect, useRef } from 'react';
import { createChart } from 'lightweight-charts';

/**
 * CVD (Cumulative Volume Delta) histogram chart.
 * Green bars = positive CVD (net buying), Red bars = negative CVD (net selling).
 * Fixed 250px height below the main price chart.
 *
 * @param {{ data: { timestamp: number, cvd: number } | null }} props
 */
export default function CVDChart({ data }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);

  // ── Create chart once ────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { color: '#0f1117' },
        textColor: '#9ca3af',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#1e2230' },
        horzLines: { color: '#1e2230' },
      },
      crosshair: { mode: 0 },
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

    const series = chart.addHistogramSeries({
      priceFormat: { type: 'volume', precision: 2 },
      title: 'CVD',
    });
    seriesRef.current = series;
    chartRef.current = chart;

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
    if (!data || !seriesRef.current) return;

    const ts = Math.floor(data.timestamp / 1000);
    const cvd = data.cvd ?? 0;

    requestAnimationFrame(() => {
      try {
        seriesRef.current.update({
          time: ts,
          value: cvd,
          color: cvd >= 0 ? 'rgba(38, 166, 154, 0.7)' : 'rgba(239, 83, 80, 0.7)',
        });
      } catch {
        // ignore lightweight-charts ordering errors
      }
    });
  }, [data]);

  return (
    <div className="flex flex-col h-[250px] border-t border-border">
      <div className="flex items-center px-3 py-1 bg-panel border-b border-border">
        <span className="text-xs text-gray-500">Cumulative Volume Delta (CVD)</span>
      </div>
      <div ref={containerRef} className="flex-1 min-h-0" />
    </div>
  );
}
