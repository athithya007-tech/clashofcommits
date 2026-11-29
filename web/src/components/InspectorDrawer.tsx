import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, RotateCcw, Save } from 'lucide-react';
import type { ExecutionEvent, GetRunResponse, NodeConfig, Workflow, WorkflowDef } from '../api';
import { STEP_ICONS } from './icons/StepLedgerIcons';

export interface InspectorDrawerProps {
  workflow: Workflow;
  view: GetRunResponse | null;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onSaveDefinition: (def: WorkflowDef) => Promise<boolean>;
  onRetryAnyway: () => void;
  onMarkDone: (nodeId: string) => void;
  busy: boolean;
}

type Tab = 'config' | 'timeline';

export function InspectorDrawer(p: InspectorDrawerProps & { configOnly?: boolean }) {
  const [tab, setTab] = useState<Tab>('config');
  if (p.configOnly) {
    return (
      <aside className="inspector" aria-label="Step configuration">
        <h2 className="inspector-title">Step configuration</h2>
        <div className="inspector-body">
          <ConfigTab {...p} />
        </div>
      </aside>
    );
  }
  return (
    <aside className="inspector" aria-label="Inspector">
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'config'} className="tab" onClick={() => setTab('config')}>
          Node Config
        </button>
        <button type="button" role="tab" aria-selected={tab === 'timeline'} className="tab" onClick={() => setTab('timeline')}>
          Timeline
          {p.view && <span className="tab-count mono">{p.view.events.length}</span>}
        </button>
      </div>
      <div className="inspector-body">{tab === 'config' ? <ConfigTab {...p} /> : <Timeline events={p.view?.events ?? []} />}</div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

function ConfigTab({ workflow, view, selectedNodeId, onSelectNode, onSaveDefinition, onRetryAnyway, onMarkDone, busy }: InspectorDrawerProps) {
  const nodes = workflow.definition.nodes;
  const node = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0]!;
  const step = view?.steps.find((s) => s.nodeId === node.id);
  const pure = node.type === 'receive_order';

  const [label, setLabel] = useState(node.label);
  const [cfg, setCfg] = useState<NodeConfig>(node.config);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setLabel(node.label);
    setCfg(node.config);
  }, [node.id, node.label, node.config, workflow.version]);

  const dirty = label !== node.label || JSON.stringify(cfg) !== JSON.stringify(node.config);
  const valid = label.trim().length > 0 && cfg.maxAttempts >= 1 && cfg.maxAttempts <= 20 && cfg.backoffMs >= 0 && cfg.backoffMs <= 60000;

  const save = async () => {
    setSaving(true);
    const def: WorkflowDef = {
      ...workflow.definition,
      nodes: nodes.map((n) => (n.id === node.id ? { ...n, label: label.trim(), config: cfg } : n)),
    };
    await onSaveDefinition(def);
    setSaving(false);
  };

  return (
    <div className="config">
      <div className="node-picker" role="radiogroup" aria-label="Step">
        {nodes.map((n) => {
          const Icon = STEP_ICONS[n.type];
          return (
            <button key={n.id} type="button" role="radio" aria-checked={n.id === node.id} className="node-pick" onClick={() => onSelectNode(n.id)} title={n.label}>
              <Icon size={18} />
            </button>
          );
        })}
        <span className="node-pick-label">{node.label}</span>
      </div>

      {step?.status === 'NEEDS_ATTENTION' && (
        <section className="attention-box" aria-label="Outcome unknown">
          <p className="attention-title">Outcome unknown — verify before retrying</p>
          <p className="attention-body">{step.lastError}</p>
          <div className="attention-actions">
            <button type="button" className="btn btn-sm" onClick={onRetryAnyway} disabled={busy}>
              <RotateCcw size={14} aria-hidden />
              Retry Anyway
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onMarkDone(node.id)} disabled={busy}>
              <CheckCheck size={14} aria-hidden />
              Mark Done
            </button>
          </div>
        </section>
      )}

      <label className="field">
        <span>Label</span>
        <input value={label} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <div className="field-row">
        <label className="field">
          <span>Max attempts</span>
          <input
            className="mono"
            type="number"
            min={1}
            max={20}
            value={cfg.maxAttempts}
            onChange={(e) => setCfg({ ...cfg, maxAttempts: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Backoff (ms)</span>
          <input
            className="mono"
            type="number"
            min={0}
            max={60000}
            step={100}
            value={cfg.backoffMs}
            onChange={(e) => setCfg({ ...cfg, backoffMs: Number(e.target.value) })}
          />
        </label>
      </div>

      <label className={`toggle-row${pure ? ' is-disabled' : ''}`}>
        <span className="toggle-text">
          <span className="toggle-title">Provider honours Idempotency-Key</span>
          <span className="toggle-hint">
            {pure ? 'Pure step: no external call, nothing to dedupe.' : cfg.providerIdempotent ? 'Retries resend the same key; the provider dedupes.' : 'No key sent. A crash after dispatch becomes NEEDS_ATTENTION.'}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={pure ? false : cfg.providerIdempotent}
          disabled={pure}
          onChange={(e) => setCfg({ ...cfg, providerIdempotent: e.target.checked })}
        />
      </label>

      <div className="field">
        <span>Idempotency key</span>
        <code className="key-preview mono" title="Written at run creation, before any attempt; never regenerated">
          {step ? step.idempotencyKey : `{runId}:${node.id}`}
        </code>
      </div>

      <div className="config-save">
        <span className="config-note">Saved versions apply to new runs; in-flight runs keep their snapshot.</span>
        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={!dirty || !valid || saving}>
          <Save size={14} aria-hidden />
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      {step && (
        <dl className="step-facts">
          <dt>Status</dt>
          <dd className="mono">{step.status}</dd>
          <dt>Executions</dt>
          <dd className="mono">
            {step.attempt} / {step.maxAttempts}
          </dd>
          <dt>Reused</dt>
          <dd className="mono">{step.reusedCount}×</dd>
          {step.errorClass && (
            <>
              <dt>Last error</dt>
              <dd className="mono fact-error">
                {step.errorClass}: {step.lastError}
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

const EVENT_TONE: Partial<Record<ExecutionEvent['eventType'], string>> = {
  STEP_COMPLETED: 'ok',
  RUN_COMPLETED: 'ok',
  STEP_REUSED: 'reused',
  STEP_DEDUPED: 'deduped',
  RUN_DEDUPLICATED: 'deduped',
  STEP_RETRY_SCHEDULED: 'retry',
  STEP_RECOVERING: 'retry',
  STEP_FAILED: 'bad',
  RUN_FAILED: 'bad',
  CHAOS_CRASH_TRIGGERED: 'bad',
  LEASE_FENCED: 'bad',
  STEP_OUTCOME_UNKNOWN: 'attention',
  RUN_NEEDS_ATTENTION: 'attention',
  STEP_STARTED: 'run',
  LEASE_CLAIMED: 'lease',
  LEASE_RECLAIMED: 'lease',
  WORKER_STARTED: 'lease',
};

const time = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });

function Timeline({ events }: { events: ExecutionEvent[] }) {
  const box = useRef<HTMLOListElement>(null);
  const stick = useRef(true);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  // Handoff dividers: whenever the worker PID changes between consecutive PID-bearing events.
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

  if (events.length === 0) return <p className="timeline-empty">No events yet. Run an order to fill the ledger.</p>;

  return (
    <ol
      ref={box}
      className="timeline nowheel"
      onScroll={(ev) => {
        const el = ev.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {rows.map(({ e, handoff }) => (
        <Fragment key={e.id}>
          {handoff && (
            <li className="handoff mono" aria-label={`Worker handoff from PID ${handoff.from} to PID ${handoff.to}`}>
              <span>
                PID {handoff.from} → PID {handoff.to}
                {handoff.epoch !== null ? ` · epoch ${handoff.epoch}` : ''}
              </span>
            </li>
          )}
          <li className={`ev ev-${EVENT_TONE[e.eventType] ?? 'quiet'}`}>
            <span className="ev-line mono">
              <span className="ev-id">#{e.id}</span>
              <span className="ev-time">{time(e.createdAt)}</span>
              <span className="ev-type">{e.eventType}</span>
            </span>
            <span className="ev-meta mono">
              {[
                e.nodeId,
                e.attempt !== null ? `attempt ${e.attempt}` : null,
                e.workerPid !== null ? `pid ${e.workerPid}` : null,
                e.leaseEpoch !== null ? `epoch ${e.leaseEpoch}` : null,
                typeof e.payload.delayMs === 'number' ? `wait ${e.payload.delayMs}ms` : null,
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
