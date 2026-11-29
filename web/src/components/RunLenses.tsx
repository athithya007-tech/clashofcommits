import { Fragment, useMemo, useRef, type KeyboardEvent } from 'react';
import type { ExecutionEvent, GetRunResponse, StepView } from '../api';
import { clock, signalOf } from '../lib/derive';

/** The three ways to read a run. All render from the same polled GET /api/runs/:id response. */
export type Lens = 'story' | 'timeline' | 'database';
const LENSES: { id: Lens; label: string }[] = [
  { id: 'story', label: 'Story' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'database', label: 'Database' },
];

export function LensTabs({ lens, onChange, eventCount }: { lens: Lens; onChange: (l: Lens) => void; eventCount: number }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? LENSES.length - 1 : d ? (i + d + LENSES.length) % LENSES.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(LENSES[to].id);
    refs.current[to]?.focus();
  };
  return (
    <div className="lenses" role="tablist" aria-label="Read this run as">
      {LENSES.map((l, i) => (
        <button
          key={l.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`lens-${l.id}`}
          aria-controls={`lens-panel-${l.id}`}
          aria-selected={lens === l.id}
          tabIndex={lens === l.id ? 0 : -1}
          className="lens"
          onClick={() => onChange(l.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {l.label}
          {l.id === 'timeline' && <span className="lens-count mono">{eventCount}</span>}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timeline: every execution_events row, oldest first, with a rule wherever the worker PID changes.
// ---------------------------------------------------------------------------

const EVENT_TONE: Partial<Record<ExecutionEvent['eventType'], string>> = {
  STEP_COMPLETED: 'done',
  RUN_COMPLETED: 'done',
  STEP_REUSED: 'reused',
  STEP_DEDUPED: 'deduped',
  RUN_DEDUPLICATED: 'deduped',
  STEP_RETRY_SCHEDULED: 'retried',
  STEP_RECOVERING: 'retried',
  STEP_FAILED: 'failed',
  RUN_FAILED: 'failed',
  CHAOS_CRASH_TRIGGERED: 'failed',
  LEASE_FENCED: 'failed',
  STEP_OUTCOME_UNKNOWN: 'unknown',
  RUN_NEEDS_ATTENTION: 'unknown',
  STEP_STARTED: 'running',
  LEASE_CLAIMED: 'lease',
  LEASE_RECLAIMED: 'lease',
  WORKER_STARTED: 'lease',
};

export function EventTimeline({ events }: { events: ExecutionEvent[] }) {
  const rows = useMemo(() => {
    let lastPid: number | null = null;
    return events.map((e) => {
      let handoff: { from: number; to: number; epoch: number | null } | null = null;
      if (e.workerPid !== null) {
        if (lastPid !== null && e.workerPid !== lastPid) handoff = { from: lastPid, to: e.workerPid, epoch: e.leaseEpoch };
        lastPid = e.workerPid;
      }
      return { e, handoff };
    });
  }, [events]);

  if (events.length === 0) return <p className="lens-empty">No events yet.</p>;

  return (
    <ol className="timeline" aria-label="Execution events">
      {rows.map(({ e, handoff }) => (
        <Fragment key={e.id}>
          {handoff && (
            <li className="handoff" role="separator" aria-label={`Worker hand-off from PID ${handoff.from} to PID ${handoff.to}`}>
              <span className="mono">
                PID {handoff.from} → <b>PID {handoff.to}</b>
                {handoff.epoch !== null ? ` · epoch ${handoff.epoch}` : ''}
              </span>
            </li>
          )}
          <li className={`ev ev-${EVENT_TONE[e.eventType] ?? 'quiet'}`}>
            <span className="ev-id mono">#{e.id}</span>
            <span className="ev-time mono">{clock(e.createdAt)}</span>
            <span className="ev-type mono">{e.eventType}</span>
            <span className="ev-meta mono">
              {[
                e.nodeId,
                e.attempt !== null ? `attempt ${e.attempt}` : null,
                e.workerPid !== null ? `pid ${e.workerPid}` : null,
                e.leaseEpoch !== null ? `epoch ${e.leaseEpoch}` : null,
                typeof e.payload.delayMs === 'number' ? `wait ${e.payload.delayMs} ms` : null,
                typeof e.payload.previousOwner === 'string' ? `← ${e.payload.previousOwner}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || '—'}
            </span>
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Database: the run's lease columns and its step_executions rows, as the API returns them.
// ---------------------------------------------------------------------------

const COLS = ['node_id', 'status', 'attempt', 'reused_count', 'deduped_on_retry', 'provider_idempotent', 'error_class', 'idempotency_key'];
const flag = (b: boolean) => (b ? '1' : '0');
const keyTail = (k: string) => `…${k.slice(k.lastIndexOf(':'))}`;

function leaseLeft(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'NULL';
  const ms = expiresAt - now;
  return `${clock(expiresAt)} (${ms > 0 ? `in ${(ms / 1000).toFixed(1)} s` : `expired ${((-ms) / 1000).toFixed(1)} s ago`})`;
}

export function DbInspector({ view, now }: { view: GetRunResponse; now: number }) {
  const { run, lease, steps } = view;
  return (
    <div className="dbi">
      <section aria-labelledby="dbi-runs">
        <h3 id="dbi-runs" className="dbi-title mono">runs</h3>
        <dl className="dbi-kv mono">
          <Kv k="status" v={run.status} />
          <Kv k="lease_owner" v={lease.owner ?? 'NULL'} />
          <Kv k="lease_epoch" v={String(lease.epoch)} />
          <Kv k="lease_expires_at" v={leaseLeft(lease.expiresAt, now)} />
          <Kv k="next_wake_at" v={run.nextWakeAt > 0 ? clock(run.nextWakeAt) : '0'} />
          <Kv k="last_worker_id" v={run.lastWorkerId ?? 'NULL'} />
        </dl>
      </section>
      <section aria-labelledby="dbi-steps">
        <h3 id="dbi-steps" className="dbi-title mono">step_executions</h3>
        <div className="dbi-scroll">
          <table className="dbi-table mono">
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th key={c} scope="col">
                    {c.replace(/_/g, '_​')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {steps.map((s) => (
                <StepRow key={s.nodeId} s={s} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p className="dbi-note">Read-only, straight from GET /api/runs/:id. Polled every 500 ms while the run is active.</p>
    </div>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

function StepRow({ s }: { s: StepView }) {
  return (
    <tr>
      <th scope="row">{s.nodeId}</th>
      <td className={`mark-${signalOf(s)}`}>{s.status}</td>
      <td>{s.attempt}</td>
      <td>{s.reusedCount}</td>
      <td className={s.dedupedOnRetry ? 'mark-deduped' : undefined}>{flag(s.dedupedOnRetry)}</td>
      <td>{flag(s.providerIdempotent)}</td>
      <td>{s.errorClass ?? 'NULL'}</td>
      <td title={s.idempotencyKey}>{keyTail(s.idempotencyKey)}</td>
    </tr>
  );
}
