import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { CrashFlag, ExternalWorldResponse, FaultMode, FaultModes, GetRunResponse, MockService, WorkflowNode } from '../api';
import { artifactProps, EmailReceipt, SheetRow, ShieldCallout, TicketPass } from './DemoArtifacts';

export interface BottomDrawerProps {
  collapsed: boolean;
  onToggle: () => void;
  faultModes: FaultModes | undefined;
  crashFlags: CrashFlag[] | undefined;
  chaosError: boolean;
  nodes: WorkflowNode[];
  world: ExternalWorldResponse | undefined;
  view: GetRunResponse | null;
  now: number;
  busy: boolean;
  onSetFault: (service: MockService, mode: FaultMode) => void;
  onSetCrash: (nodeId: string | null) => void;
}

type Tab = 'world' | 'db';

const SERVICES: { id: MockService; label: string }[] = [
  { id: 'tickets', label: 'Tickets' },
  { id: 'email', label: 'Email' },
  { id: 'sheet', label: 'Sheet' },
];

const MODES: { id: FaultMode; label: string; title: string }[] = [
  { id: 'HEALTHY', label: 'Healthy', title: 'Serve requests normally' },
  { id: 'OUTAGE_503', label: '503', title: 'Reject with 503 (retryable outage)' },
  { id: 'PERMANENT_400', label: '400', title: 'Reject with 400 (permanent failure)' },
  { id: 'SLOW_TIMEOUT', label: 'Slow', title: 'Commit the effect, then respond after the caller times out' },
];

export function BottomDrawer(p: BottomDrawerProps) {
  const [tab, setTab] = useState<Tab>('world');
  const w = p.world;

  return (
    <section className={`bottom-drawer${p.collapsed ? ' is-collapsed' : ''}`} aria-label="Chaos, external world and database">
      <div className="drawer-bar">
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'world'} className="tab" onClick={() => (setTab('world'), p.collapsed && p.onToggle())}>
            Chaos &amp; External World
          </button>
          <button type="button" role="tab" aria-selected={tab === 'db'} className="tab" onClick={() => (setTab('db'), p.collapsed && p.onToggle())}>
            DB Inspector
          </button>
        </div>
        {p.collapsed && w && (
          <span className="drawer-summary mono">
            Tickets {w.tickets} · Emails {w.emails} · Rows {w.sheetRows} · Blocked {w.duplicatesBlocked}
          </span>
        )}
        <button type="button" className="icon-btn" onClick={p.onToggle} aria-label={p.collapsed ? 'Expand drawer' : 'Collapse drawer'} aria-expanded={!p.collapsed}>
          {p.collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </div>

      {!p.collapsed && (tab === 'world' ? <WorldTab {...p} /> : <DbTab view={p.view} now={p.now} />)}
    </section>
  );
}

// ---------------------------------------------------------------------------

function WorldTab(p: BottomDrawerProps) {
  const w = p.world;
  const crash = p.crashFlags?.[0]?.nodeId ?? '';
  const art = artifactProps(w, p.view);
  const counters: { label: string; value: number | undefined; tone?: string }[] = [
    { label: 'Tickets', value: w?.tickets },
    { label: 'Emails', value: w?.emails },
    { label: 'Sheet rows', value: w?.sheetRows },
    { label: 'Duplicates blocked', value: w?.duplicatesBlocked, tone: (w?.duplicatesBlocked ?? 0) > 0 ? 'deduped' : undefined },
  ];

  return (
    <div className="world">
      <div className="chaos" aria-label="Chaos controls">
        <p className="pane-title">Fault injection</p>
        {SERVICES.map((s) => (
          <div key={s.id} className="fault-row">
            <span className="fault-name">{s.label}</span>
            <div className="segmented" role="radiogroup" aria-label={`${s.label} fault mode`}>
              {MODES.map((m) => {
                const on = p.faultModes?.[s.id] === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    title={m.title}
                    className={`seg mode-${m.id.toLowerCase()}`}
                    disabled={p.busy || !p.faultModes}
                    onClick={() => !on && p.onSetFault(s.id, m.id)}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <label className="crash-row">
          <span className="fault-name">Crash after side effect of</span>
          <select className={`crash-select${crash ? ' is-armed' : ''}`} value={crash} disabled={p.busy || !p.crashFlags} onChange={(e) => p.onSetCrash(e.target.value || null)}>
            <option value="">No crash armed</option>
            {p.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
        {p.chaosError && <p className="pane-error">Mock services unreachable — fault modes unavailable.</p>}
      </div>

      <div className="reality" aria-label="External world">
        <div className="telemetry" aria-label="External world counts">
          {counters.map((c) => (
            <div key={c.label} className={`metric${c.tone ? ` metric-${c.tone}` : ''}`}>
              <span className="metric-n mono">{c.value ?? '–'}</span>
              <span className="metric-l">{c.label}</span>
              {c.tone === 'deduped' && <ShieldCallout blocked={w!.duplicatesBlocked} />}
            </div>
          ))}
        </div>
        <div className="reality-body">
          <div className="artifacts">
            <TicketPass {...art.ticket} />
            <EmailReceipt {...art.email} />
            <SheetRow {...art.sheet} />
          </div>
          <ol className="req-log nowheel" aria-label="Recent mock requests">
            {(w?.recent ?? []).length === 0 && <li className="req-empty">No requests yet</li>}
            {(w?.recent ?? []).map((r) => (
              <li key={r.seq} className={`req req-${r.outcome.toLowerCase()}`} title={`${r.service} · ${r.idempotencyKey ?? 'no Idempotency-Key header'}`}>
                <span className="req-outcome mono">{r.outcome}</span>
                <span className="req-key mono">
                  {r.idempotencyKey ? `…${r.idempotencyKey.slice(r.idempotencyKey.lastIndexOf(':'))}` : 'no key'}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function DbTab({ view, now }: { view: GetRunResponse | null; now: number }) {
  if (!view) return <p className="db-empty">No run selected.</p>;
  const { run, lease, steps } = view;
  const exp = lease.expiresAt;
  return (
    <div className="db">
      <div className="db-table-wrap nowheel">
        <table className="db-table mono">
          <caption>step_executions</caption>
          <thead>
            <tr>
              <th>node_id</th>
              <th>status</th>
              <th className="num">attempt</th>
              <th className="num">reused_count</th>
              <th className="num">deduped_on_retry</th>
              <th className="num">provider_idempotent</th>
              <th>error_class</th>
              <th>idempotency_key</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((s) => (
              <tr key={s.nodeId}>
                <td>{s.nodeId}</td>
                <td className={`db-st st-${s.status.toLowerCase()}`}>{s.status}</td>
                <td className="num">
                  {s.attempt}/{s.maxAttempts}
                </td>
                <td className="num">{s.reusedCount}</td>
                <td className="num">{s.dedupedOnRetry ? 1 : 0}</td>
                <td className="num">{s.providerIdempotent ? 1 : 0}</td>
                <td>{s.errorClass ?? 'NULL'}</td>
                <td className="db-key" title={s.idempotencyKey}>
                  {s.idempotencyKey}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="db-note">dispatched_at is not exposed by GET /api/runs/:id, so it is not shown.</p>
      </div>
      <dl className="lease mono" aria-label="workflow_runs lease">
        <dt>run.status</dt>
        <dd>{run.status}</dd>
        <dt>lease_owner</dt>
        <dd>{lease.owner ?? 'NULL'}</dd>
        <dt>lease_epoch</dt>
        <dd>{lease.epoch}</dd>
        <dt>lease_expires_at</dt>
        <dd>{exp === null ? 'NULL' : exp > now ? `in ${((exp - now) / 1000).toFixed(1)}s` : `expired ${((now - exp) / 1000).toFixed(1)}s ago`}</dd>
        <dt>next_wake_at</dt>
        <dd>{run.nextWakeAt > now ? `in ${((run.nextWakeAt - now) / 1000).toFixed(1)}s` : 'due'}</dd>
        <dt>last_worker_id</dt>
        <dd>{run.lastWorkerId ?? 'NULL'}</dd>
      </dl>
    </div>
  );
}
