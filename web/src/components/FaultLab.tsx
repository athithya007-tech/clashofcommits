import { X } from 'lucide-react';
import type { CrashFlag, FaultMode, FaultModes, MockService, WorkflowNode } from '../api';

const SERVICES: { id: MockService; label: string }[] = [
  { id: 'tickets', label: 'Tickets' },
  { id: 'email', label: 'Email' },
  { id: 'sheet', label: 'Sheet' },
];

const MODES: { id: FaultMode; label: string; hint: string }[] = [
  { id: 'HEALTHY', label: 'Healthy', hint: 'Serve requests normally' },
  { id: 'OUTAGE_503', label: 'Outage 503', hint: 'Reject with 503 — retryable' },
  { id: 'PERMANENT_400', label: 'Reject 400', hint: 'Reject with 400 — permanent failure' },
  { id: 'SLOW_TIMEOUT', label: 'Slow', hint: 'Commit the effect, then answer after the caller times out' },
];

export interface FaultLabProps {
  faultModes: FaultModes | undefined;
  crashFlags: CrashFlag[] | undefined;
  unavailable: boolean;
  nodes: WorkflowNode[];
  busy: boolean;
  onSetFault: (service: MockService, mode: FaultMode) => void;
  onSetCrash: (nodeId: string | null) => void;
  onClose: () => void;
}

/** Fault Lab: break the external world or the worker on purpose. Native radios and select, fully keyboard-operable. */
export function FaultLab(p: FaultLabProps) {
  const crash = p.crashFlags?.[0]?.nodeId ?? '';
  return (
    <section className="faultlab" aria-labelledby="faultlab-title">
      <header className="faultlab-head">
        <h2 id="faultlab-title">Fault Lab</h2>
        <p>Faults hit the real engine. Every armed fault is listed in the status bar.</p>
        <button type="button" className="icon-btn" onClick={p.onClose} aria-label="Close Fault Lab">
          <X size={16} />
        </button>
      </header>
      {p.unavailable && <p className="faultlab-error">Mock services unreachable — fault modes unavailable.</p>}
      <div className="faultlab-grid">
        {SERVICES.map((s) => (
          <fieldset key={s.id} className="fault-row" disabled={p.busy || !p.faultModes}>
            <legend>{s.label}</legend>
            <div className="segmented">
              {MODES.map((m) => {
                const id = `fault-${s.id}-${m.id}`;
                const on = p.faultModes?.[s.id] === m.id;
                return (
                  <label key={m.id} htmlFor={id} className={`seg mode-${m.id.toLowerCase()}${on ? ' is-on' : ''}`} title={m.hint}>
                    <input id={id} type="radio" name={`fault-${s.id}`} value={m.id} checked={on} onChange={() => p.onSetFault(s.id, m.id)} />
                    {m.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
        <label className="crash-row">
          <span>Crash the worker right after the side effect of</span>
          <select className={`crash-select${crash ? ' is-armed' : ''}`} value={crash} disabled={p.busy || !p.crashFlags} onChange={(e) => p.onSetCrash(e.target.value || null)}>
            <option value="">No crash armed</option>
            {p.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}
