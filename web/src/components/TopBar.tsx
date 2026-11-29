import { useEffect, useRef, useState } from 'react';
import { Play, Power, RefreshCcw, Repeat2, Skull } from 'lucide-react';
import type { OrderInput, WorkerStatusResponse } from '../api';

export interface TopBarProps {
  workflowName: string | undefined;
  worker: WorkerStatusResponse | undefined;
  workerError: boolean;
  epoch: number | null;
  lastOrder: OrderInput | null;
  busy: string | null;
  onKill: () => void;
  onStart: () => void;
  onRun: (input: OrderInput) => void;
  onSendAgain: () => void;
  onReset: () => void;
}

export const DEFAULT_ORDER: OrderInput = { orderId: 'ORD-901', buyerEmail: 'ananya@example.com', eventName: 'Clash of Commits' };

export function TopBar(p: TopBarProps) {
  const alive = p.worker?.alive === true;
  const [formOpen, setFormOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!confirmReset) return;
    const t = setTimeout(() => setConfirmReset(false), 3000);
    return () => clearTimeout(t);
  }, [confirmReset]);

  return (
    <header className="topbar">
      <div className="brand">
        <span className="wordmark">StepLedger</span>
        <span className="brand-sep" aria-hidden>
          /
        </span>
        <span className="workflow-name">{p.workflowName ?? 'Loading…'}</span>
      </div>

      <WorkerPill worker={p.worker} apiDown={p.workerError} epoch={p.epoch} />

      <div className="worker-actions">
        <button type="button" className="btn btn-danger" onClick={p.onKill} disabled={!alive || p.busy !== null}>
          <Skull size={16} aria-hidden />
          Kill Worker <span className="mono btn-hint">SIGKILL</span>
        </button>
        <button type="button" className="btn" onClick={p.onStart} disabled={alive || p.workerError || p.busy !== null}>
          <Power size={16} aria-hidden />
          Start Worker
        </button>
      </div>

      <div className="run-actions">
        <div className="popover-anchor">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setFormOpen((v) => !v)}
            aria-expanded={formOpen}
            aria-haspopup="dialog"
            disabled={p.busy !== null}
          >
            <Play size={16} aria-hidden />
            Run Workflow
          </button>
          {formOpen && (
            <RunForm
              initial={p.lastOrder ?? DEFAULT_ORDER}
              onCancel={() => setFormOpen(false)}
              onSubmit={(input) => {
                setFormOpen(false);
                p.onRun(input);
              }}
            />
          )}
        </div>
        <button
          type="button"
          className="btn"
          onClick={p.onSendAgain}
          disabled={!p.lastOrder || p.busy !== null}
        >
          <Repeat2 size={16} aria-hidden />
          <span className="label-long">Send same order again</span>
          <span className="label-short">Resend order</span>
        </button>
        <button
          type="button"
          className={`btn btn-quiet ${confirmReset ? 'btn-confirm' : ''}`}
          onClick={() => {
            if (!confirmReset) return setConfirmReset(true);
            setConfirmReset(false);
            p.onReset();
          }}
          disabled={p.busy !== null}
        >
          <RefreshCcw size={16} aria-hidden />
          {confirmReset ? 'Click again to wipe runs' : 'Reset Demo'}
        </button>
      </div>
    </header>
  );
}

function WorkerPill({ worker, apiDown, epoch }: { worker: WorkerStatusResponse | undefined; apiDown: boolean; epoch: number | null }) {
  if (apiDown || !worker) {
    return (
      <div className="worker-pill tone-unknown" role="status">
        <span className="dot" aria-hidden />
        {apiDown ? 'API unreachable' : 'Checking worker…'}
      </div>
    );
  }
  if (worker.alive) {
    return (
      <div className="worker-pill tone-online" role="status" aria-live="polite">
        <span className="dot" aria-hidden />
        Worker online
        <span className="pill-sep" aria-hidden>
          ·
        </span>
        <span className="mono">PID {worker.pid}</span>
        {epoch !== null && (
          <>
            <span className="pill-sep" aria-hidden>
              ·
            </span>
            <span className="mono">epoch {epoch}</span>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="worker-pill tone-dead" role="status" aria-live="assertive">
      <span className="dot" aria-hidden />
      Worker dead
      {worker.pid !== null && (
        <>
          <span className="pill-sep" aria-hidden>
            ·
          </span>
          <span className="mono">PID {worker.pid}</span>
        </>
      )}
    </div>
  );
}

function RunForm({ initial, onSubmit, onCancel }: { initial: OrderInput; onSubmit: (i: OrderInput) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.select();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const field = (k: keyof OrderInput, label: string, type = 'text') => (
    <label className="field">
      <span>{label}</span>
      <input
        ref={k === 'orderId' ? first : undefined}
        className="mono"
        type={type}
        value={v[k]}
        required
        onChange={(e) => setV({ ...v, [k]: e.target.value })}
      />
    </label>
  );

  return (
    <form
      className="popover"
      role="dialog"
      aria-label="Run workflow with order"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ orderId: v.orderId.trim(), buyerEmail: v.buyerEmail.trim(), eventName: v.eventName.trim() });
      }}
    >
      <p className="popover-title">Trigger payload</p>
      {field('orderId', 'Order ID (trigger key)')}
      {field('buyerEmail', 'Buyer email', 'email')}
      {field('eventName', 'Event')}
      <div className="popover-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary">
          <Play size={16} aria-hidden />
          Run
        </button>
      </div>
    </form>
  );
}
