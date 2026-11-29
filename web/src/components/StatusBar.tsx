import { Power, Zap } from 'lucide-react';
import type { GetChaosResponse, WorkerStatusResponse, WorkflowNode } from '../api';

const MODE_WORD: Record<string, string> = { OUTAGE_503: 'outage 503', PERMANENT_400: 'rejects 400', SLOW_TIMEOUT: 'slow' };
const SERVICE_WORD: Record<string, string> = { tickets: 'Tickets', email: 'Email', sheet: 'Sheet' };

export interface StatusBarProps {
  worker: WorkerStatusResponse | undefined;
  apiDown: boolean;
  epoch: number | null;
  chaos: GetChaosResponse | undefined;
  nodes: WorkflowNode[];
  busy: boolean;
  onKill: () => void;
  onStart: () => void;
  onOpenFaultLab: () => void;
}

/** Bottom status bar on every screen: worker state + controls, and every armed fault (so a presenter never forgets one). */
export function StatusBar(p: StatusBarProps) {
  const alive = p.worker?.alive === true;
  const tone = p.apiDown ? 'down' : !p.worker ? 'unknown' : alive ? 'online' : 'dead';
  const faults = [
    ...Object.entries(p.chaos?.faultModes ?? {})
      .filter(([, m]) => m !== 'HEALTHY')
      .map(([s, m]) => `${SERVICE_WORD[s] ?? s}: ${MODE_WORD[m] ?? m}`),
    ...(p.chaos?.crashFlags ?? []).map((f) => `Crash after ${p.nodes.find((n) => n.id === f.nodeId)?.label ?? f.nodeId}`),
  ];

  return (
    <footer className={`statusbar tone-${tone}`}>
      <div className="sb-worker" role="status" aria-live="polite">
        <span className="sb-dot" aria-hidden />
        <span className="sb-word">
          {tone === 'online' ? 'Worker online' : tone === 'dead' ? 'Worker stopped — runs are paused' : tone === 'down' ? 'API unreachable — showing the last known state' : 'Checking worker…'}
        </span>
        {p.worker?.pid != null && tone !== 'down' && (
          <span className="sb-meta mono">
            PID {p.worker.pid}
            {alive && p.epoch !== null ? ` · epoch ${p.epoch}` : ''}
            {alive && p.worker.heartbeatAgoMs !== null ? ` · heartbeat ${(p.worker.heartbeatAgoMs / 1000).toFixed(1)} s` : ''}
          </span>
        )}
      </div>
      <div className="sb-actions">
        <button type="button" className="sb-btn sb-kill" onClick={p.onKill} disabled={!alive || p.busy}>
          <Zap size={13} strokeWidth={2.25} aria-hidden />
          <span className="mono">SIGKILL</span>
        </button>
        <button type="button" className="sb-btn" onClick={p.onStart} disabled={alive || p.apiDown || p.busy}>
          <Power size={13} strokeWidth={2.25} aria-hidden />
          Start worker
        </button>
      </div>
      <button type="button" className={`sb-faults${faults.length ? ' is-armed' : ''}`} onClick={p.onOpenFaultLab} title="Open Fault Lab">
        {faults.length ? `${faults.length} fault${faults.length > 1 ? 's' : ''} armed: ${faults.join(' · ')}` : 'No faults armed'}
      </button>
    </footer>
  );
}
