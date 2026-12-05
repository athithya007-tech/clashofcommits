/**
 * SSE EventSource client with native Last-Event-ID replay + 2s REST polling fallback (PRD §8.5).
 */
import { useEffect, useState } from 'react';
import { api, type EngineEvent, type EventType, type RunSummary, type SystemStatus } from './api';
import { noteExpectedError } from '../../shared/errors';

const ALL_EVENT_TYPES: readonly EventType[] = [
  'RUN_CREATED', 'RUN_DEDUPLICATED', 'RUN_STARTED', 'RUN_WAITING', 'RUN_RESUMED', 'RUN_PAUSED', 'RUN_CANCELLED',
  'RUN_COMPLETED', 'RUN_FAILED', 'RUN_NEEDS_ATTENTION', 'RUN_ABORTED_GUARDRAIL',
  'LEASE_CLAIMED', 'LEASE_RECLAIMED', 'LEASE_FENCED', 'RAIDS_REUSED',
  'RAID_STARTED', 'RAID_COMPLETED',
  'STEP_STARTED', 'STEP_RECOVERING', 'STEP_REUSED', 'STEP_COMPLETED', 'STEP_RETRY_SCHEDULED', 'STEP_FAILED',
  'STEP_NEEDS_ATTENTION', 'STEP_BLOCKED',
  'SCREEN_OBSERVED', 'SCREEN_RECOVERY', 'APP_RESTARTED', 'TAP_SENT', 'BRANCH_TAKEN', 'SANDBOX_EVALUATED',
  'INTENT_RECORDED', 'INTENT_APPLIED', 'INTENT_RECONCILED', 'INTENT_REPLAYED_BY_GAME', 'RECOVERY_RESEARCH',
  'GUARDRAIL_BLOCKED', 'GUARDRAIL_ABORTED',
  'BREAKER_OPENED', 'BREAKER_HALF_OPEN', 'BREAKER_CLOSED',
  'WORKER_STARTED', 'WORKER_EXITED', 'SERVER_BOOTED', 'CHAOS_TRIGGERED', 'RECOVERY_SUMMARY', 'OPERATOR_RESOLVED',
  'WEBHOOK_QUEUED', 'WEBHOOK_DELIVERED', 'WEBHOOK_FAILED',
];

export interface StreamHandlers {
  onSystem?: (status: SystemStatus) => void;
  onEvent?: (ev: EngineEvent) => void;
  onApiReachableChange?: (reachable: boolean) => void;
  initialAfterId?: number;
  /** Milliseconds of SSE silence before falling back to REST polling (default 2000ms). */
  fallbackMs?: number;
}

export function subscribeStream(runId: string | 'all', handlers: StreamHandlers): () => void {
  const fallbackMs = handlers.fallbackMs ?? 2000;
  let closed = false;
  let lastEventId = handlers.initialAfterId ?? 0;
  let lastMessageAt = Date.now();
  let polling = false;
  let pollTimer: number | null = null;
  let silenceTimer: number | null = null;
  let reachable = true;

  const setReachable = (next: boolean) => {
    if (reachable === next) return;
    reachable = next;
    handlers.onApiReachableChange?.(next);
  };

  const stopPolling = () => {
    polling = false;
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const pollOnce = async () => {
    if (closed) return;
    try {
      const sys = await api.getSystem();
      if (closed) return;
      setReachable(true);
      handlers.onSystem?.(sys);

      if (runId !== 'all') {
        const events = await api.listRunEvents(runId, lastEventId, 500);
        if (closed) return;
        for (const ev of events) {
          if (ev.id > lastEventId) {
            lastEventId = ev.id;
            handlers.onEvent?.(ev);
          }
        }
      }
    } catch {
      if (!closed) setReachable(false);
    }
  };

  const startPolling = () => {
    if (polling || closed) return;
    polling = true;
    void pollOnce();
    pollTimer = window.setInterval(() => {
      void pollOnce();
    }, fallbackMs);
  };

  const markSseAlive = () => {
    lastMessageAt = Date.now();
    setReachable(true);
    stopPolling();
  };

  const query = new URLSearchParams({ runId });
  if (lastEventId > 0) query.set('after', String(lastEventId));
  const es = new EventSource(`/api/stream?${query.toString()}`);

  es.addEventListener('system', (raw) => {
    markSseAlive();
    try {
      const parsed = JSON.parse((raw as MessageEvent<string>).data) as SystemStatus;
      handlers.onSystem?.(parsed);
    } catch (err) {
      // ignore malformed SSE data
      noteExpectedError('sse:system-parse', err);
    }
  });

  const handleEngineEvent = (raw: Event) => {
    markSseAlive();
    const me = raw as MessageEvent<string>;
    try {
      const ev = JSON.parse(me.data) as EngineEvent;
      const numericId = Number(me.lastEventId) || ev.id;
      if (numericId > lastEventId) lastEventId = numericId;
      handlers.onEvent?.(ev);
    } catch (err) {
      // ignore malformed SSE data
      noteExpectedError('sse:system-parse', err);
    }
  };

  for (const type of ALL_EVENT_TYPES) {
    es.addEventListener(type, handleEngineEvent);
  }

  es.onerror = () => {
    startPolling();
  };

  silenceTimer = window.setInterval(() => {
    if (closed) return;
    if (Date.now() - lastMessageAt >= fallbackMs) {
      startPolling();
    }
  }, 1000);

  void api
    .getSystem()
    .then((sys) => {
      if (closed) return;
      setReachable(true);
      handlers.onSystem?.(sys);
    })
    .catch(() => {
      if (!closed) setReachable(false);
    });

  return () => {
    closed = true;
    es.close();
    stopPolling();
    if (silenceTimer !== null) window.clearInterval(silenceTimer);
  };
}

export interface SystemStreamState {
  system: SystemStatus | null;
  apiDown: boolean;
  lastEvent: EngineEvent | null;
  activeRun: RunSummary | null;
}

const ACTIVE_STATUSES = new Set(['RUNNING', 'WAITING', 'PENDING', 'NEEDS_ATTENTION']);

export function useSystemStream(): SystemStreamState {
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [apiDown, setApiDown] = useState(false);
  const [lastEvent, setLastEvent] = useState<EngineEvent | null>(null);
  const [activeRun, setActiveRun] = useState<RunSummary | null>(null);

  useEffect(() => {
    let mounted = true;
    const refreshActiveRun = () => {
      api
        .listRuns()
        .then((runs) => {
          if (!mounted) return;
          const active = runs.find((r) => ACTIVE_STATUSES.has(r.status)) ?? null;
          setActiveRun(active);
        })
        .catch((err) => {
          // keep last known activeRun
          noteExpectedError('sse:active-run-poll', err);
        });
    };

    refreshActiveRun();
    const unsub = subscribeStream('all', {
      fallbackMs: 2000,
      onSystem: (s) => setSystem(s),
      onEvent: (ev) => {
        setLastEvent(ev);
        if (ev.type.startsWith('RUN_') || ev.type === 'RAID_COMPLETED') {
          refreshActiveRun();
        }
      },
      onApiReachableChange: (ok) => setApiDown(!ok),
    });

    const interval = window.setInterval(refreshActiveRun, 4000);
    return () => {
      mounted = false;
      unsub();
      window.clearInterval(interval);
    };
  }, []);

  return { system, apiDown, lastEvent, activeRun };
}
