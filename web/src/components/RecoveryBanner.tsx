import { RotateCcw } from 'lucide-react';
import type { GetRunResponse, RunSummary } from '../api';

export interface Recovery {
  pid: number;
  previousPid: number | null;
  reused: number;
  retried: number;
  firstRun: number;
}

/**
 * A PID handoff happened when the run's events carry more than one worker PID (SPEC §9).
 * "Recovered by" = the PID of the latest lease claim. Counts come from server-side provenance.
 */
export function recoveryOf(view: GetRunResponse | null): Recovery | null {
  if (!view) return null;
  const pids = view.events.map((e) => e.workerPid).filter((p): p is number => p !== null);
  if (new Set(pids).size < 2) return null;
  const claims = view.events.filter((e) => (e.eventType === 'LEASE_CLAIMED' || e.eventType === 'LEASE_RECLAIMED') && e.workerPid !== null);
  const last = claims.at(-1);
  if (!last || last.workerPid === null) return null;
  const before = [...pids].reverse().find((p) => p !== last.workerPid) ?? null;
  const has = (p: string) => view.steps.filter((s) => s.provenance.includes(p as never)).length;
  return {
    pid: last.workerPid,
    previousPid: before,
    reused: has('REUSED_FROM_CHECKPOINT'),
    retried: view.steps.filter((s) => s.attempt > 1).length,
    firstRun: has('FIRST_RUN'),
  };
}

export interface RunHudProps {
  view: GetRunResponse | null;
  runs: RunSummary[];
  /** Duplicate side effects in the external world: Σ max(0, count − 1) over tickets, emails, sheet rows. */
  duplicates: number | undefined;
  busy: boolean;
  onSelectRun: (runId: string) => void;
  onResume: () => void;
}

const STATUS_WORD: Record<string, string> = {
  PENDING: 'Pending',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  NEEDS_ATTENTION: 'Needs attention',
};

/** Floating Run & Recovery HUD: the run's order, status and (after a PID handoff) the recovery summary. */
export function RunHud({ view, runs, duplicates, busy, onSelectRun, onResume }: RunHudProps) {
  if (!view) {
    return (
      <div className="hud" role="status">
        <span className="hud-empty">No runs yet. Run the example order, then try to break it.</span>
      </div>
    );
  }
  const rec = recoveryOf(view);
  const status = view.run.status;

  return (
    <div className="hud" role="status" aria-live="polite">
      {runs.length > 1 ? (
        <select className="hud-select mono" value={view.run.id} onChange={(e) => onSelectRun(e.target.value)} aria-label="Select run" title={view.run.id}>
          {runs.map((r) => (
            <option key={r.id} value={r.id}>
              {r.triggerKey} · {r.id}
            </option>
          ))}
        </select>
      ) : (
        <span className="hud-order mono" title={view.run.id}>
          {view.run.triggerKey}
        </span>
      )}
      <span className={`hud-status st-${status.toLowerCase()}`}>
        <span className="hud-dot" aria-hidden />
        {STATUS_WORD[status] ?? status}
      </span>

      {rec && (
        <span key={rec.pid} className="hud-recovery" title={rec.previousPid ? `Previous worker PID ${rec.previousPid}` : undefined}>
          <span className="hud-rule" aria-hidden />
          <RotateCcw size={13} strokeWidth={2.5} aria-hidden />
          <span>
            Recovered by <b className="mono">PID {rec.pid}</b> · {rec.reused} reused · {rec.retried} retried · {rec.firstRun} first run ·{' '}
            {duplicates ?? '–'} duplicates
          </span>
        </span>
      )}

      {status === 'FAILED' && (
        <>
          {view.run.errorMessage && (
            <span className="hud-error" title={view.run.errorMessage}>
              {view.run.errorMessage}
            </span>
          )}
          <button type="button" className="hud-btn" onClick={onResume} disabled={busy}>
            <RotateCcw size={13} aria-hidden />
            Resume
          </button>
        </>
      )}
    </div>
  );
}
