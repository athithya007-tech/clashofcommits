import { useEffect, useRef, useState } from 'react';
import { Copy, PanelRightClose, PanelRightOpen, Play, Power, RefreshCcw, Zap } from 'lucide-react';
import type { OrderInput, WorkerStatusResponse } from '../api';
import { StepLedgerMark } from './icons/StepLedgerIcons';

export interface TopBarProps {
  workflowName: string | undefined;
  worker: WorkerStatusResponse | undefined;
  workerError: boolean;
  epoch: number | null;
  lastOrder: OrderInput | null;
  busy: string | null;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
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

  const tone = p.workerError || !p.worker ? 'unknown' : alive ? 'online' : 'dead';
  const stateWord = tone === 'online' ? 'Worker online' : tone === 'dead' ? 'Worker dead' : p.workerError ? 'API unreachable' : 'Checking worker';

  return (
    <header className="topbar">
      <div className="brand">
        <StepLedgerMark size={24} />
        <span className="wordmark">StepLedger</span>
        <span className="brand-slash" aria-hidden>
          /
        </span>
        <span className="workspace-pill" title="Workflow">
          {p.workflowName ?? 'Loading…'}
        </span>
      </div>

      <div className={`worker-ctl tone-${tone}`} role="group" aria-label="Worker control">
        <div className="worker-state" role="status" aria-live="polite" title={stateWord}>
          <span className="worker-dot" aria-hidden />
          <span className="sr-only">{stateWord}</span>
          <span className="worker-meta mono">
            PID {p.worker?.pid ?? '—'}
            {tone === 'online' && p.epoch !== null ? <span className="worker-epoch"> · e{p.epoch}</span> : null}
            {tone === 'dead' ? <span className="worker-dead"> · dead</span> : null}
          </span>
        </div>
        <button type="button" className="seg-btn seg-kill" onClick={p.onKill} disabled={!alive || p.busy !== null}>
          <Zap size={13} strokeWidth={2.5} aria-hidden />
          <span className="mono">SIGKILL</span>
        </button>
        <button type="button" className="seg-btn seg-start" onClick={p.onStart} disabled={alive || p.workerError || p.busy !== null}>
          <Power size={13} strokeWidth={2.5} aria-hidden />
          Start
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
            <Play size={14} strokeWidth={2.5} aria-hidden />
            Run Order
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
        <button type="button" className="btn btn-ghost" onClick={p.onSendAgain} disabled={!p.lastOrder || p.busy !== null} title="Send the same order again">
          <Copy size={14} aria-hidden />
          Duplicate
        </button>
        <button
          type="button"
          className={`btn btn-ghost ${confirmReset ? 'btn-confirm' : ''}`}
          onClick={() => {
            if (!confirmReset) return setConfirmReset(true);
            setConfirmReset(false);
            p.onReset();
          }}
          disabled={p.busy !== null}
        >
          <RefreshCcw size={14} aria-hidden />
          {confirmReset ? 'Confirm' : 'Reset'}
        </button>
        <span className="bar-rule" aria-hidden />
        <button
          type="button"
          className="icon-btn"
          onClick={p.onToggleInspector}
          aria-label={p.inspectorOpen ? 'Hide inspector' : 'Show inspector'}
          title={p.inspectorOpen ? 'Hide inspector' : 'Show inspector'}
        >
          {p.inspectorOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
        </button>
      </div>
    </header>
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
      aria-label="Run order"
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
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary">
          <Play size={14} strokeWidth={2.5} aria-hidden />
          Run
        </button>
      </div>
    </form>
  );
}
