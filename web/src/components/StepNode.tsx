import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { AlertTriangle, RotateCcw, ShieldCheck, Timer, XCircle, CheckCircle2 } from 'lucide-react';
import type { NodeConfig, StepType, StepView } from '../api';
import { STEP_ICONS } from './icons/StepLedgerIcons';

export interface StepNodeData extends Record<string, unknown> {
  label: string;
  stepType: StepType;
  config: NodeConfig;
  /** Present when a run is selected; absent = workflow definition only. */
  step?: StepView;
  /** Run's next_wake_at (epoch ms) — the retry countdown is rendered from it. */
  nextWakeAt?: number;
  now: number;
  /** From GET /api/worker/status: a due retry only happens if a worker is alive to claim it. */
  workerAlive: boolean;
}

export type StepFlowNode = Node<StepNodeData, 'step'>;

/**
 * The node's single most important signal, from API fields only (status + server-side provenance).
 * Live/terminal states win over history; among completed steps, recovery evidence wins over "first run".
 */
export type Signal = 'idle' | 'pending' | 'running' | 'retrying' | 'failed' | 'attention' | 'reused' | 'deduped' | 'retried' | 'first';

export function signalOf(step: StepView | undefined): Signal {
  if (!step) return 'idle';
  const p = new Set(step.provenance);
  switch (step.status) {
    case 'FAILED':
      return 'failed';
    case 'NEEDS_ATTENTION':
      return 'attention';
    case 'RUNNING':
      return 'running';
    case 'RETRYING':
      return 'retrying';
    case 'PENDING':
      return 'pending';
    case 'COMPLETED':
      if (p.has('REUSED_FROM_CHECKPOINT')) return 'reused';
      if (p.has('DEDUPED_BY_PROVIDER')) return 'deduped';
      if (p.has('RETRIED')) return 'retried';
      return 'first';
  }
}

const STATUS_LABEL: Record<Signal, string> = {
  idle: 'Ready',
  pending: 'Pending',
  running: 'Running',
  retrying: 'Retrying',
  failed: 'Failed',
  attention: 'Needs attention',
  reused: 'Completed',
  deduped: 'Completed',
  retried: 'Completed',
  first: 'Completed',
};

function shortKey(key: string): string {
  const i = key.lastIndexOf(':');
  return i >= 0 ? `…${key.slice(i)}` : key;
}

function countdown(wakeAt: number | undefined, now: number): string {
  if (!wakeAt) return '';
  const ms = wakeAt - now;
  return ms <= 0 ? 'due now' : `in ${(ms / 1000).toFixed(1)}s`;
}

function StepNodeImpl({ data, selected }: NodeProps<StepFlowNode>) {
  const { step, config, stepType } = data;
  const signal = signalOf(step);
  const Icon = STEP_ICONS[stepType];
  const pure = stepType === 'receive_order';
  const safety = pure ? 'Pure' : config.providerIdempotent ? 'Idempotency-keyed' : 'Keyless provider';

  return (
    <article className={`ledger sig-${signal}${selected ? ' is-selected' : ''}`} aria-label={`${data.label}: ${STATUS_LABEL[signal]}`}>
      <Handle type="target" position={Position.Left} className="ledger-handle" />
      <span className="ledger-rail" aria-hidden />

      <header className="ledger-head">
        <span className="ledger-icon" aria-hidden>
          <Icon size={18} />
        </span>
        <span className="ledger-title">{data.label}</span>
        <span className="ledger-status">
          <span className="status-dot" aria-hidden />
          {STATUS_LABEL[signal]}
        </span>
      </header>

      <div className="ledger-receipt">
        <div className="receipt-main">
          {step?.outputSummary ? (
            <span className="receipt-id mono" title={step.outputSummary}>
              {step.outputSummary}
            </span>
          ) : (
            <span className="receipt-empty">{!step ? `max ${config.maxAttempts} attempts` : signal === 'pending' ? 'Not started' : 'No output yet'}</span>
          )}
          <span className="receipt-key mono" title={step?.idempotencyKey}>
            {step ? `key ${shortKey(step.idempotencyKey)}` : `backoff ${config.backoffMs} ms`}
          </span>
        </div>
        <span
          className="count-n mono"
          title="Executions: dispatches started for this step"
          aria-label={`${step ? step.attempt : 0} ${step?.attempt === 1 ? 'execution' : 'executions'}`}
        >
          {step ? step.attempt : 0}×
        </span>
      </div>

      <footer className="ledger-foot">
        <Stamp data={data} step={step} signal={signal} />
        <span className="ledger-safety">{safety}</span>
      </footer>

      <Handle type="source" position={Position.Right} className="ledger-handle" />
    </article>
  );
}

/** Exactly one stamp: the provenance (or live state note) that explains this node. Keyed so a change re-enters. */
function Stamp({ data, step, signal }: { data: StepNodeData; step: StepView | undefined; signal: Signal }) {
  switch (signal) {
    case 'reused':
      return (
        <span key="reused" className="stamp stamp-reused" title={`Skipped ${step?.reusedCount}× by a later worker: read from its checkpoint`}>
          <RotateCcw size={13} strokeWidth={2.5} aria-hidden />
          Reused · 0 re-runs
        </span>
      );
    case 'deduped':
      return (
        <span key="deduped" className="stamp stamp-deduped" title="Provider recognised the idempotency key and returned the original result">
          <ShieldCheck size={13} strokeWidth={2.5} aria-hidden />
          Deduped · same key
        </span>
      );
    case 'retried':
      return (
        <span key="retried" className="stamp stamp-retried" title={`Dispatched ${step?.attempt} times with the same idempotency key`}>
          <Timer size={13} strokeWidth={2.5} aria-hidden />
          Retried
        </span>
      );
    case 'first':
      return (
        <span key="first" className="stamp stamp-first">
          <CheckCircle2 size={13} strokeWidth={2.5} aria-hidden />
          First run
        </span>
      );
    case 'retrying':
      return (
        <span key="retrying" className="stamp stamp-retrying" title={step?.lastError ?? undefined}>
          Retry {step ? step.attempt + 1 : '?'}/{step?.maxAttempts} · {data.workerAlive ? countdown(data.nextWakeAt, data.now) : 'no worker'}
        </span>
      );
    case 'failed':
      return (
        <span key="failed" className="stamp stamp-failed" title={step?.lastError ?? undefined}>
          <XCircle size={13} strokeWidth={2.5} aria-hidden />
          {step?.errorClass ?? 'FAILED'}
        </span>
      );
    case 'attention':
      return (
        <span key="attention" className="stamp stamp-attention" title={step?.lastError ?? undefined}>
          <AlertTriangle size={13} strokeWidth={2.5} aria-hidden />
          Outcome unknown
        </span>
      );
    case 'running':
      return (
        <span key="running" className="stamp stamp-running">
          Attempt {step?.attempt}/{step?.maxAttempts}
        </span>
      );
    default:
      return <span className="stamp stamp-quiet">{signal === 'idle' ? 'No run' : 'Waiting'}</span>;
  }
}

export const StepNode = memo(StepNodeImpl);
