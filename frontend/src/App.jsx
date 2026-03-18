import React, { useState, useCallback } from 'react';
import Header from './components/Header';
import PriceChart from './components/PriceChart';
import CVDChart from './components/CVDChart';
import OrderBookLadder from './components/OrderBookLadder';
import OrderFlowMetrics from './components/OrderFlowMetrics';
import CompactMetrics from './components/CompactMetrics';
import useOrderBookWS from './hooks/useOrderBookWS';

export default function App() {
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [obiTimeframe, setObiTimeframe] = useState('5m');
  const { data, connected, dataLag, latency, isLowLatency, intradayAlert } = useOrderBookWS();

  const handleSymbolChange = useCallback(async (newSymbol) => {
    setSymbol(newSymbol);
    try {
      await fetch(`/symbol?symbol=${newSymbol}`, { method: 'POST' });
    } catch {
      // backend may be unreachable
    }
  }, []);

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      {/* Top bar */}
      <Header
        symbol={symbol}
        onSymbolChange={handleSymbolChange}
        connected={connected}
        latency={latency}
        dataLag={dataLag}
        isLowLatency={isLowLatency}
        intradayAlert={intradayAlert}
      />

      {/* Main content */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left: price chart + CVD chart */}
        <div className="basis-[60%] min-w-0 flex flex-col border-r border-border">
          <div className="flex-1 min-h-0">
            <PriceChart data={data} obiTimeframe={obiTimeframe} onTimeframeChange={setObiTimeframe} />
          </div>
          <CVDChart data={data} />
        </div>

        {/* Center-right: vertical order book ladder */}
        <div className="basis-[25%] min-w-[300px] border-r border-border overflow-hidden bg-gray-900">
          <OrderBookLadder data={data} />
        </div>

        {/* Far right: order flow + compact metrics */}
        <div className="basis-[15%] min-w-[220px] overflow-y-auto bg-slate-950">
          <OrderFlowMetrics data={data} />
          <CompactMetrics data={data} />
        </div>
      </div>
    </div>
  );
}
