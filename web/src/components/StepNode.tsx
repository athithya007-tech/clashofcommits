import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2, Mail, QrCode, RotateCcw, ShieldCheck, Sheet, ShoppingCart, Timer, XCircle } from 'lucide-react';
import type { NodeConfig, StepType, StepView } from '../api';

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
  /** Operator actions for NEEDS_ATTENTION (null when not applicable). */
  onRetryAnyway?: (() => void) | null;
  onMarkDone?: (() => void) | null;
}

export type StepFlowNode = Node<StepNodeData, 'step'>;

const ICONS: Record<StepType, typeof Mail> = {
  receive_order: ShoppingCart,
  generate_qr: QrCode,
  send_email: Mail,
  update_sheet: Sheet,
};

type Tone = 'idle' | 'pending' | 'running' | 'completed' | 'retrying' | 'failed' | 'attention';

function toneOf(step: StepView | undefined): Tone {
  if (!step) return 'idle';
  switch (step.status) {
    case 'PENDING':
      return 'pending';
    case 'RUNNING':
      return 'running';
    case 'COMPLETED':
      return 'completed';
    case 'RETRYING':
      return 'retrying';
    case 'FAILED':
      return 'failed';
    case 'NEEDS_ATTENTION':
      return 'attention';
  }
}

const STATUS_TEXT: Record<Tone, string> = {
  idle: 'Ready',
  pending: 'Pending',
  running: 'Running',
  completed: 'Completed',
  retrying: 'Retrying',
  failed: 'Failed',
  attention: 'Needs attention',
};

const STATUS_ICON: Record<Tone, typeof Mail> = {
  idle: CircleDashed,
  pending: CircleDashed,
  running: Loader2,
  completed: CheckCircle2,
  retrying: Timer,
  failed: XCircle,
  attention: AlertTriangle,
};

/** "run_KgCYxDtEA6SN:generate_qr" → "…:generate_qr" */
function shortKey(key: string): string {
  const i = key.lastIndexOf(':');
  return i >= 0 ? `…${key.slice(i)}` : key;
}

function secondsLeft(wakeAt: number | undefined, now: number): string | null {
  if (!wakeAt) return null;
  const ms = wakeAt - now;
  if (ms <= 0) return '· due now';
  return `in ${(ms / 1000).toFixed(1)}s`;
}

function StepNodeImpl({ data }: NodeProps<StepFlowNode>) {
  const { step, config, stepType } = data;
  const tone = toneOf(step);
  const Icon = ICONS[stepType];
  const StatusIcon = STATUS_ICON[tone];
  const keyed = config.providerIdempotent;
  const pure = stepType === 'receive_order';
  const prov = new Set(step?.provenance ?? []);

  return (
    <div className={`step-node tone-${tone}`} data-testid={`step-${step?.nodeId ?? data.label}`}>
      <Handle type="target" position={Position.Left} className="step-handle" />

      <header className="step-head">
        <span className="step-label">
          <Icon size={17} strokeWidth={2.25} className="step-icon" aria-hidden />
          {data.label}
        </span>
        <div className="step-meta">
          <span className="step-sub">{pure ? 'Pure · no side effect' : keyed ? 'Idempotency-keyed' : 'No idempotency key'}</span>
          <span className={`status-pill tone-${tone}`}>
            <StatusIcon size={14} strokeWidth={2.25} className={tone === 'running' ? 'spin' : undefined} aria-hidden />
            {STATUS_TEXT[tone]}
          </span>
        </div>
      </header>

      <div className="step-body">
        <div className="tally" title="Executions: dispatches started for this step">
          <span className="tally-n">×{step ? step.attempt : 0}</span>
          <span className="tally-l">{step && step.attempt === 1 ? 'execution' : 'executions'}</span>
        </div>
        <div className="step-facts">
          {step ? (
            <>
              {step.outputSummary ? (
                <span className="fact-output mono" title={step.outputSummary}>
                  {step.outputSummary}
                </span>
              ) : (
                <span className="fact-placeholder">{tone === 'pending' ? 'Not started' : 'No output yet'}</span>
              )}
              <span className="fact-key mono" title={step.idempotencyKey}>
                key {shortKey(step.idempotencyKey)}
              </span>
            </>
          ) : (
            <>
              <span className="fact-placeholder">max {config.maxAttempts} attempts</span>
              <span className="fact-key mono">backoff {config.backoffMs} ms</span>
            </>
          )}
        </div>
      </div>

      {step && <StepFooter data={data} step={step} tone={tone} prov={prov} />}

      <Handle type="source" position={Position.Right} className="step-handle" />
    </div>
  );
}

function StepFooter({ data, step, tone, prov }: { data: StepNodeData; step: StepView; tone: Tone; prov: Set<string> }) {
  if (tone === 'retrying') {
    return (
      <footer className="step-foot">
        <span className="note tone-retrying">
          Retry {step.attempt + 1}/{step.maxAttempts} {data.workerAlive ? secondsLeft(data.nextWakeAt, data.now) : '· waiting for a worker'}
        </span>
        {step.lastError && <span className="note-detail mono" title={step.lastError}>{step.lastError}</span>}
      </footer>
    );
  }
  if (tone === 'failed') {
    return (
      <footer className="step-foot">
        <span className="note tone-failed" title={step.lastError ?? undefined}>
          {step.errorClass ?? 'FAILED'}: {step.lastError ?? 'unknown error'}
        </span>
      </footer>
    );
  }
  if (tone === 'attention') {
    return (
      <footer className="step-foot attention">
        <span className="note tone-attention">Outcome unknown — verify before retrying</span>
        <span className="attention-actions">
          <button type="button" className="btn btn-sm nodrag" onClick={data.onRetryAnyway ?? undefined} disabled={!data.onRetryAnyway}>
            Retry anyway
          </button>
          <button type="button" className="btn btn-sm nodrag" onClick={data.onMarkDone ?? undefined} disabled={!data.onMarkDone}>
            Mark done
          </button>
        </span>
      </footer>
    );
  }
  const badges: { cls: string; icon: typeof Mail; text: string; title: string }[] = [];
  if (prov.has('REUSED_FROM_CHECKPOINT'))
    badges.push({ cls: 'reused', icon: RotateCcw, text: `Reused · 0 re-runs`, title: `Skipped ${step.reusedCount}× by a later worker: read from its checkpoint, not executed again` });
  if (prov.has('RETRIED')) badges.push({ cls: 'retried', icon: Timer, text: `Retried`, title: `Dispatched ${step.attempt} times with the same idempotency key` });
  if (prov.has('DEDUPED_BY_PROVIDER'))
    badges.push({ cls: 'deduped', icon: ShieldCheck, text: 'Deduped · same key', title: 'Provider recognised the idempotency key and returned the original result' });
  if (prov.has('FIRST_RUN')) badges.push({ cls: 'first', icon: CheckCircle2, text: 'First run', title: 'Completed on its first execution' });
  if (badges.length === 0) return null;
  return (
    <footer className="step-foot badges">
      {badges.map((b) => (
        <span key={b.cls} className={`badge badge-${b.cls}`} title={b.title}>
          <b.icon size={13} strokeWidth={2.25} aria-hidden />
          {b.text}
        </span>
      ))}
    </footer>
  );
}

export const StepNode = memo(StepNodeImpl);
