import { useEffect, useRef, useState, useCallback } from 'react';

const DATA_LAG_THRESHOLD_MS = 500;
const OBI_BULLISH_CROSS = 0.15;
const OBI_BEARISH_CROSS = -0.15;

function maybeNotify(message) {
  if (typeof window === 'undefined') return;

  if ('Notification' in window) {
    if (Notification.permission === 'granted') {
      new Notification('OBI Intraday Alert', { body: message });
      return;
    }
    if (Notification.permission !== 'denied') {
      Notification.requestPermission().then((permission) => {
        if (permission === 'granted') {
          new Notification('OBI Intraday Alert', { body: message });
        }
      });
      return;
    }
  }
}

/**
 * Custom hook that manages a WebSocket connection to the backend.
 * Features: auto-reconnect with exponential backoff, data-lag detection.
 */
export default function useOrderBookWS(url) {
  const defaultUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;
  const [data, setData] = useState(null);
  const [connected, setConnected] = useState(false);
  const [dataLag, setDataLag] = useState(false);
  const [latency, setLatency] = useState(0);
  const [isLowLatency, setIsLowLatency] = useState(true);
  const [intradayAlert, setIntradayAlert] = useState('');
  const wsRef = useRef(null);
  const backoffRef = useRef(1000);
  const mountedRef = useRef(true);
  const reconnectTimerRef = useRef(null);
  const alertTimerRef = useRef(null);
  const prevObi5mRef = useRef(null);

  const connect = useCallback(() => {
    if (!mountedRef.current) return;

    const ws = new WebSocket(url || defaultUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      backoffRef.current = 1000; // reset backoff
    };

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);

        const prev = prevObi5mRef.current;
        const curr = payload.obi_5m;

        if (typeof prev === 'number' && typeof curr === 'number') {
          const bullishCross = prev < OBI_BULLISH_CROSS && curr >= OBI_BULLISH_CROSS;
          const bearishCross = prev > OBI_BEARISH_CROSS && curr <= OBI_BEARISH_CROSS;

          if (bullishCross || bearishCross) {
            const msg = bullishCross
              ? `Bullish 5M OBI cross: ${curr.toFixed(3)} >= ${OBI_BULLISH_CROSS}`
              : `Bearish 5M OBI cross: ${curr.toFixed(3)} <= ${OBI_BEARISH_CROSS}`;

            maybeNotify(msg);
            setIntradayAlert(msg);
            if (alertTimerRef.current) {
              clearTimeout(alertTimerRef.current);
            }
            alertTimerRef.current = setTimeout(() => setIntradayAlert(''), 4000);
          }
        }

        if (typeof curr === 'number') {
          prevObi5mRef.current = curr;
        }

        setData(payload);
        setLatency(payload.latency ?? 0);
        setIsLowLatency(payload.is_low_latency ?? true);

        // Intraday lag detection should follow backend-reported processing latency.
        // Comparing browser clock to exchange event timestamp can produce false alarms.
        const backendLatency = payload.latency ?? 0;
        setDataLag(!(payload.is_low_latency ?? true) || backendLatency > DATA_LAG_THRESHOLD_MS);
      } catch {
        // ignore malformed messages
      }
    };

    ws.onclose = () => {
      setConnected(false);
      if (!mountedRef.current) return;
      // Exponential backoff reconnect
      const wait = backoffRef.current;
      backoffRef.current = Math.min(backoffRef.current * 2, 30000);
      reconnectTimerRef.current = setTimeout(connect, wait);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [url, defaultUrl]);

  useEffect(() => {
    mountedRef.current = true;
    connect();
    return () => {
      mountedRef.current = false;
      wsRef.current?.close();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      if (alertTimerRef.current) {
        clearTimeout(alertTimerRef.current);
      }
    };
  }, [connect]);

  return { data, connected, dataLag, latency, isLowLatency, intradayAlert };
}
