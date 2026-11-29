import { useCallback, useEffect, useRef, useState } from 'react';

export interface Poll<T> {
  data: T | undefined;
  error: Error | undefined;
  /** Fetch now (e.g. right after a command) without waiting for the next tick. */
  refresh: () => void;
}

/**
 * Poll `fn` every `intervalMs` (null = paused). Requests never overlap: the next one is scheduled
 * after the previous settles. Keeps the last good data through errors, so a dead worker or a
 * restarting API leaves the last known state on screen alongside the error.
 */
export function usePoll<T>(fn: (signal: AbortSignal) => Promise<T>, intervalMs: number | null, key: unknown = null): Poll<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    setData(undefined);
    setError(undefined);
  }, [key]);

  useEffect(() => {
    if (intervalMs === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    let inFlight = false;

    const tick = async () => {
      if (!alive || inFlight) return;
      clearTimeout(timer);
      inFlight = true;
      ctrl = new AbortController();
      try {
        const v = await fnRef.current(ctrl.signal);
        if (alive) {
          setData(v);
          setError(undefined);
        }
      } catch (err) {
        if (alive && (err as Error).name !== 'AbortError') setError(err as Error);
      } finally {
        inFlight = false;
        if (alive) timer = setTimeout(tick, intervalMs);
      }
    };
    kick.current = () => void tick();
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
      ctrl?.abort();
      kick.current = () => {};
    };
  }, [intervalMs, key]);

  const refresh = useCallback(() => kick.current(), []);
  return { data, error, refresh };
}

/** A clock that ticks every `ms` while enabled (for countdowns rendered from server timestamps). */
export function useNow(ms: number, enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, enabled]);
  return now;
}
