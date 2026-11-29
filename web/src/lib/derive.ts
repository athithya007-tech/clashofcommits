/**
 * Pure derivations from API responses into the Run Ledger's words. Nothing here invents state:
 * every sentence is assembled from StepView fields, execution events and /api/external-world counts.
 */
import type { ExecutionEvent, ExternalWorldResponse, GetRunResponse, StepType, StepView } from '../api';

// ---------------------------------------------------------------------------- signal

/** One primary outcome per step. Live/terminal states win over history. */
export type Signal = 'idle' | 'pending' | 'running' | 'retrying' | 'failed' | 'attention' | 'reused' | 'deduped' | 'retried' | 'done';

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
      return 'done';
  }
}

export const SIGNAL_WORD: Record<Signal, string> = {
  idle: 'Ready',
  pending: 'Waiting',
  running: 'Running',
  retrying: 'Retrying',
  failed: 'Failed',
  attention: 'Needs your decision',
  reused: 'Reused',
  deduped: 'Deduped',
  retried: 'Retried',
  done: 'Done',
};

const NOUN: Record<StepType, string> = {
  receive_order: 'order record',
  generate_qr: 'ticket',
  send_email: 'email',
  update_sheet: 'sheet row',
};

// ---------------------------------------------------------------------------- attempts & hand-offs

export interface Attempt {
  n: number;
  pid: number | null;
  epoch: number | null;
  at: number;
  outcome: 'open' | 'completed' | 'retry' | 'failed' | 'unknown' | 'crashed';
  deduped: boolean;
  recovered: boolean;
  detail: string | null;
}

/** Attempts of one step, rebuilt from its events (STEP_STARTED opens an attempt). */
export function attemptsFor(events: ExecutionEvent[], nodeId: string): Attempt[] {
  const out: Attempt[] = [];
  let recovering = false;
  for (const e of events) {
    if (e.nodeId !== nodeId) continue;
    const cur = out.at(-1);
    switch (e.eventType) {
      case 'STEP_RECOVERING':
        recovering = true;
        if (cur && cur.outcome === 'open') cur.outcome = 'crashed';
        break;
      case 'STEP_STARTED':
        out.push({ n: e.attempt ?? out.length + 1, pid: e.workerPid, epoch: e.leaseEpoch, at: e.createdAt, outcome: 'open', deduped: false, recovered: recovering, detail: null });
        recovering = false;
        break;
      case 'STEP_DEDUPED':
        if (cur) cur.deduped = true;
        break;
      case 'STEP_COMPLETED':
        if (cur) cur.outcome = 'completed';
        break;
      case 'STEP_RETRY_SCHEDULED':
        if (cur) {
          cur.outcome = 'retry';
          const err = typeof e.payload.error === 'string' ? e.payload.error : 'error';
          const ms = typeof e.payload.delayMs === 'number' ? e.payload.delayMs : null;
          cur.detail = ms !== null ? `${err} → retry in ${(ms / 1000).toFixed(1)} s` : err;
        }
        break;
      case 'STEP_FAILED':
        if (cur) {
          cur.outcome = 'failed';
          cur.detail = typeof e.payload.error === 'string' ? e.payload.error : null;
        }
        break;
      case 'STEP_OUTCOME_UNKNOWN':
        if (cur) {
          cur.outcome = 'unknown';
          cur.detail = typeof e.payload.error === 'string' ? e.payload.error : null;
        }
        break;
      case 'CHAOS_CRASH_TRIGGERED':
        if (cur) {
          cur.outcome = 'crashed';
          cur.detail = 'Worker killed itself right after the side effect (Fault Lab crash point)';
        }
        break;
    }
  }
  return out;
}

export interface Handoff {
  fromPid: number;
  toPid: number;
  epoch: number | null;
  at: number;
  /** The first step the new worker actually executed (rule is drawn above it); null = it only reused. */
  beforeNodeId: string | null;
  selfCrash: boolean;
}

/** Worker changes, in order: whenever the PID on PID-bearing events changes. */
export function handoffsOf(events: ExecutionEvent[]): Handoff[] {
  const out: Handoff[] = [];
  let last: number | null = null;
  events.forEach((e, i) => {
    if (e.workerPid === null) return;
    if (last !== null && e.workerPid !== last) {
      const from = last;
      const later = events.slice(i);
      const firstExec = later.find((x) => x.workerPid === e.workerPid && (x.eventType === 'STEP_STARTED' || x.eventType === 'STEP_RECOVERING') && x.nodeId);
      const selfCrash = events.slice(0, i).some((x) => x.eventType === 'CHAOS_CRASH_TRIGGERED' && x.workerPid === from);
      const claim = later.find((x) => x.workerPid === e.workerPid && x.leaseEpoch !== null);
      out.push({ fromPid: from, toPid: e.workerPid, epoch: claim?.leaseEpoch ?? null, at: e.createdAt, beforeNodeId: firstExec?.nodeId ?? null, selfCrash });
    }
    last = e.workerPid;
  });
  return out;
}

// ---------------------------------------------------------------------------- sentences

const shortKey = (key: string) => {
  const i = key.lastIndexOf(':');
  return i >= 0 ? `…${key.slice(i)}` : key;
};

const lastRetryError = (attempts: Attempt[]) => [...attempts].reverse().find((a) => a.outcome === 'retry' && a.detail)?.detail?.split(' → ')[0] ?? null;

export function countdown(wakeAt: number, now: number): string {
  const ms = wakeAt - now;
  return ms <= 0 ? 'now' : `in ${(ms / 1000).toFixed(1)} s`;
}

export interface SentenceCtx {
  step: StepView;
  attempts: Attempt[];
  events: ExecutionEvent[];
  nextWakeAt: number;
  now: number;
  workerAlive: boolean;
}

/** The one plain sentence of provenance under each ledger entry. */
export function sentenceFor(c: SentenceCtx): string {
  const { step, attempts } = c;
  const sig = signalOf(step);
  const noun = NOUN[step.stepType];
  switch (sig) {
    case 'done':
      return step.stepType === 'receive_order' ? 'Validated the order once. No external call.' : `Ran once and succeeded — one ${noun}.`;
    case 'reused': {
      const doneBy = c.events.find((e) => e.nodeId === step.nodeId && e.eventType === 'STEP_COMPLETED')?.workerPid;
      const reusedBy = [...c.events].reverse().find((e) => e.nodeId === step.nodeId && e.eventType === 'STEP_REUSED')?.workerPid;
      return `Completed${doneBy ? ` by PID ${doneBy}` : ''} before the restart; ${reusedBy ? `PID ${reusedBy}` : 'the new worker'} read the checkpoint and did not execute it again.`;
    }
    case 'deduped':
      return `Re-sent with the same key ${shortKey(step.idempotencyKey)} after the crash; the provider recognised it and returned the original ${noun} — no second ${noun}.`;
    case 'retried': {
      const err = lastRetryError(attempts);
      return `Failed ${step.attempt - 1}× (${err ?? 'retryable error'}), then succeeded on attempt ${step.attempt} — same key every time.`;
    }
    case 'running': {
      const pid = attempts.at(-1)?.pid;
      if (!c.workerAlive)
        return step.stepType === 'receive_order'
          ? `Attempt ${step.attempt} was interrupted when ${pid ? `PID ${pid}` : 'the worker'} stopped. It is pure, so the next worker simply runs it again.`
          : step.providerIdempotent
            ? `Attempt ${step.attempt} was dispatched by ${pid ? `PID ${pid}` : 'the worker'}, which stopped before recording the result. The next worker will re-send with the same key ${shortKey(step.idempotencyKey)}, so the provider can recognise it.`
            : `Attempt ${step.attempt} was dispatched by ${pid ? `PID ${pid}` : 'the worker'}, which stopped before recording the result. This provider has no idempotency key, so the next worker will ask for your decision instead of guessing.`;
      return `Attempt ${step.attempt} of ${step.maxAttempts} in progress${pid ? ` on PID ${pid}` : ''}.`;
    }
    case 'retrying':
      return c.workerAlive
        ? `Attempt ${step.attempt} failed (${step.lastError ?? 'retryable error'}). Retrying with the same key ${countdown(c.nextWakeAt, c.now)}.`
        : `Attempt ${step.attempt} failed (${step.lastError ?? 'retryable error'}). Paused: no worker is alive to retry it.`;
    case 'failed':
      return `${step.errorClass ?? 'Failed'}: ${step.lastError ?? 'unknown error'}. Resume retries from this step with the same key.`;
    case 'attention':
      return `The ${noun} was sent, but the worker stopped before recording the result, and this provider has no idempotency key. StepLedger cannot confirm it happened exactly once.`;
    case 'pending':
      return 'Not started yet.';
    case 'idle':
      return '';
  }
}

// ---------------------------------------------------------------------------- run outcome

export interface RunNumbers {
  reused: number;
  retried: number;
  deduped: number;
  firstRun: number;
  duplicates: number | null;
}

export function runNumbers(view: GetRunResponse, world: ExternalWorldResponse | undefined): RunNumbers {
  const has = (p: string) => view.steps.filter((s) => s.provenance.includes(p as never)).length;
  return {
    reused: has('REUSED_FROM_CHECKPOINT'),
    retried: view.steps.filter((s) => s.attempt > 1).length,
    deduped: has('DEDUPED_BY_PROVIDER'),
    firstRun: has('FIRST_RUN'),
    duplicates: world ? Math.max(0, world.tickets - 1) + Math.max(0, world.emails - 1) + Math.max(0, world.sheetRows - 1) : null,
  };
}

/** The run's headline sentence — the first thing read on the ledger. */
export function outcomeSentence(view: GetRunResponse, world: ExternalWorldResponse | undefined, workerAlive: boolean, now: number): string {
  const n = runNumbers(view, world);
  const hand = handoffsOf(view.events);
  const steps = view.steps;
  const current = steps.find((s) => s.status !== 'COMPLETED');
  const dup = n.duplicates === null ? '' : ` ${n.duplicates} duplicate side ${n.duplicates === 1 ? 'effect' : 'effects'} in the external world.`;
  switch (view.run.status) {
    case 'COMPLETED': {
      const parts = [`${n.reused} reused from checkpoints`, `${n.retried} retried with the same key`];
      if (n.deduped) parts.push(`${n.deduped} deduped by the provider`);
      return hand.length
        ? `Completed after ${hand.length === 1 ? 'a worker restart' : `${hand.length} worker restarts`}: ${parts.join(', ')}.${dup}`
        : `Completed in one pass by one worker${n.retried ? `, ${n.retried} step retried with the same key` : ''}.${dup}`;
    }
    case 'FAILED':
      return `Stopped at ${current?.label ?? 'a step'}: ${current?.lastError ?? view.run.errorMessage ?? 'error'}. Resume continues from this step; completed steps are kept.`;
    case 'NEEDS_ATTENTION':
      return `Waiting for your decision on ${current?.label ?? 'a step'}: its outcome cannot be confirmed automatically.`;
    case 'PENDING':
      return workerAlive ? 'Queued — a worker will claim it within a moment.' : 'Queued — no worker is alive to claim it.';
    case 'RUNNING': {
      if (!workerAlive) return `Paused at ${current?.label ?? 'a step'}: no worker is alive. Completed steps are checkpointed; start a worker to continue.`;
      if (current?.status === 'RETRYING') {
        const due = view.run.nextWakeAt <= now;
        return `${due ? `Retrying ${current.label} now` : `Waiting to retry ${current.label} ${countdown(view.run.nextWakeAt, now)}`} (attempt ${current.attempt + 1} of ${current.maxAttempts}).`;
      }
      const idx = current ? steps.indexOf(current) + 1 : steps.length;
      return `Running step ${idx} of ${steps.length}: ${current?.label ?? '—'}.`;
    }
  }
}

export function durationText(view: GetRunResponse, now: number): string {
  const start = view.run.startedAt ?? view.run.createdAt;
  const end = view.run.completedAt ?? now;
  const s = Math.max(0, (end - start) / 1000);
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
