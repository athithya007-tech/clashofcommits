/**
 * processClaimedRun — SPEC.md §6.4, exactly.
 *
 * Every DB write is a short committed transaction (repo.*). The handler call (fetch) happens
 * between transactions, never inside one. The idempotency key is read from the step row.
 */
import type { StepType } from '../../shared/types';
import { maybeCrash } from './chaos';
import { classifyError, describeError } from './classify';
import type { DB } from './db';
import { handlers as defaultHandlers, defaultMockBaseUrl, PURE_STEP_TYPES, type Handler } from './handlers';
import {
  completeRun,
  completeStep,
  failStep,
  getRun,
  getRunSteps,
  heartbeat,
  InvalidTransitionOrFenced,
  markNeedsAttention,
  markStepReused,
  scheduleRetry,
  startStep,
  type Claim,
  type StepRow,
} from './repo';

// ---------------------------------------------------------------------------
// Config (§6 constants, env-overridable)
// ---------------------------------------------------------------------------

export interface EngineConfig {
  leaseTtlMs: number;
  heartbeatMs: number;
  pollMs: number;
  httpTimeoutMs: number;
  backoffCapMs: number;
}

const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function loadConfig(): EngineConfig {
  return {
    leaseTtlMs: num('LEASE_TTL_MS', 4000),
    heartbeatMs: num('HEARTBEAT_MS', 1200),
    pollMs: num('POLL_MS', 500),
    httpTimeoutMs: num('HTTP_TIMEOUT_MS', 3000),
    backoffCapMs: num('BACKOFF_CAP_MS', 8000),
  };
}

export type LogFn = (msg: string, fields?: Record<string, unknown>) => void;

export interface WorkerCtx {
  config: EngineConfig;
  log: LogFn;
  mockBaseUrl?: string;
  handlers?: Record<StepType, Handler>;
  /** Injectable for unit tests; defaults to a real SIGKILL of this process. */
  crash?: () => void;
}

export type RunOutcome = 'COMPLETED' | 'STOPPED' | 'FENCED';

/** §6.4 backoff: min(backoff_ms * 2^(attempt-1), cap) * jitter(0.8..1.2). */
export function retryDelayMs(backoffMs: number, attempt: number, capMs: number, rand: () => number = Math.random): number {
  const base = Math.min(backoffMs * 2 ** Math.max(0, attempt - 1), capMs);
  return Math.round(base * (0.8 + 0.4 * rand()));
}

const CRASHED_KEYLESS = 'worker crashed after dispatch; provider has no idempotency key';

export async function processClaimedRun(db: DB, claim: Claim, wctx: WorkerCtx): Promise<RunOutcome> {
  const { config, log } = wctx;
  const handlers = wctx.handlers ?? defaultHandlers;
  const mockBaseUrl = wctx.mockBaseUrl ?? defaultMockBaseUrl();

  let fenced = false;
  let released = false;
  const fenceAbort = new AbortController();
  const fence = (why: string) => {
    if (fenced) return;
    fenced = true;
    fenceAbort.abort(new DOMException(`lease fenced: ${why}`, 'AbortError'));
    log('lease fenced', { runId: claim.runId, epoch: claim.epoch, why });
  };

  // §6.3 heartbeat: extend our lease while we work; a FENCED result aborts this run.
  const hb = setInterval(() => {
    if (fenced || released) return;
    try {
      const r = heartbeat(db, claim, Date.now(), config.leaseTtlMs);
      if (r === 'FENCED') fence('heartbeat found a newer epoch');
      if (r === 'RELEASED') released = true;
    } catch (err) {
      log('heartbeat error', { runId: claim.runId, error: describeError(err) });
    }
  }, config.heartbeatMs);

  try {
    const run = getRun(db, claim.runId);
    if (!run) return 'STOPPED';
    const input = JSON.parse(run.input_json) as Record<string, unknown>;
    const previousOutputs: Partial<Record<StepType, unknown>> = {};

    for (const step of getRunSteps(db, claim.runId)) {
      if (fenced) return 'FENCED';

      let recovering = false;
      switch (step.status) {
        case 'COMPLETED': {
          markStepReused(db, claim, step.node_id); // proves "not re-executed"
          previousOutputs[step.step_type] = step.output_json ? JSON.parse(step.output_json) : null;
          log('step reused', { runId: claim.runId, epoch: claim.epoch, nodeId: step.node_id });
          continue;
        }
        case 'FAILED':
        case 'NEEDS_ATTENTION':
          return 'STOPPED'; // run already terminal; shouldn't happen if run status is right
        case 'RUNNING': {
          // A previous worker died mid-dispatch.
          if (step.dispatched_at !== null && step.provider_idempotent === 0 && !PURE_STEP_TYPES.has(step.step_type)) {
            markNeedsAttention(db, claim, step.node_id, { error: CRASHED_KEYLESS });
            released = true;
            log('step outcome unknown', { runId: claim.runId, epoch: claim.epoch, nodeId: step.node_id });
            return 'STOPPED';
          }
          recovering = true; // re-send with the SAME key
          break;
        }
        case 'PENDING':
        case 'RETRYING':
          break;
      }

      const result = await dispatch(db, claim, step, { input, previousOutputs, recovering, handlers, mockBaseUrl, wctx, fenceAbort, isFenced: () => fenced });
      if (result.kind === 'stop') {
        if (result.released) released = true;
        return fenced ? 'FENCED' : 'STOPPED';
      }
      previousOutputs[step.step_type] = result.output;
    }

    if (fenced) return 'FENCED';
    completeRun(db, claim);
    released = true;
    log('run completed', { runId: claim.runId, epoch: claim.epoch });
    return 'COMPLETED';
  } catch (err) {
    if (err instanceof InvalidTransitionOrFenced) {
      fence(err.message);
      return 'FENCED';
    }
    throw err;
  } finally {
    clearInterval(hb);
  }
}

type DispatchResult = { kind: 'ok'; output: unknown } | { kind: 'stop'; released: boolean };

async function dispatch(
  db: DB,
  claim: Claim,
  step: StepRow,
  o: {
    input: Record<string, unknown>;
    previousOutputs: Partial<Record<StepType, unknown>>;
    recovering: boolean;
    handlers: Record<StepType, Handler>;
    mockBaseUrl: string;
    wctx: WorkerCtx;
    fenceAbort: AbortController;
    isFenced: () => boolean;
  },
): Promise<DispatchResult> {
  const { config, log } = o.wctx;

  // 1. Commit RUNNING + attempt+1 + dispatched_at BEFORE the external call.
  const row = startStep(db, claim, step.node_id, { recovering: o.recovering });
  const providerIdempotent = row.provider_idempotent === 1;
  log(o.recovering ? 'step recovering' : 'step started', {
    runId: claim.runId,
    epoch: claim.epoch,
    nodeId: row.node_id,
    attempt: row.attempt,
    idempotencyKey: row.idempotency_key,
  });

  // 2. Outside any transaction.
  let res;
  try {
    res = await o.handlers[row.step_type]({
      input: o.input,
      previousOutputs: o.previousOutputs,
      idempotencyKey: row.idempotency_key, // read from the row; never regenerated
      providerIdempotent,
      signal: AbortSignal.any([AbortSignal.timeout(config.httpTimeoutMs), o.fenceAbort.signal]),
      mockBaseUrl: o.mockBaseUrl,
    });
  } catch (err) {
    if (o.isFenced()) return { kind: 'stop', released: false };

    // 4. Error path.
    const cls = classifyError(err, providerIdempotent);
    const error = describeError(err);

    if (cls === 'RETRYABLE' && row.attempt < row.max_attempts) {
      const delayMs = retryDelayMs(row.backoff_ms, row.attempt, config.backoffCapMs);
      scheduleRetry(db, claim, row.node_id, { error, errorClass: cls, delayMs });
      log('step retry scheduled', { runId: claim.runId, epoch: claim.epoch, nodeId: row.node_id, attempt: row.attempt, delayMs, error });
      return { kind: 'stop', released: true };
    }
    if (cls === 'UNCERTAIN' && !providerIdempotent) {
      markNeedsAttention(db, claim, row.node_id, { error: `${error}; provider has no idempotency key` });
      log('step outcome unknown', { runId: claim.runId, epoch: claim.epoch, nodeId: row.node_id, error });
      return { kind: 'stop', released: true };
    }
    const reason = cls === 'RETRYABLE' ? `attempts exhausted (${row.attempt}/${row.max_attempts}): ${error}` : error;
    failStep(db, claim, row.node_id, { error: reason, errorClass: cls });
    log('step failed', { runId: claim.runId, epoch: claim.epoch, nodeId: row.node_id, errorClass: cls, error: reason });
    return { kind: 'stop', released: true };
  }

  if (o.isFenced()) return { kind: 'stop', released: false };

  // 3. Success: the crash window (effect happened, checkpoint not yet written).
  maybeCrash(db, 'AFTER_EFFECT_BEFORE_CHECKPOINT', row.node_id, claim, o.wctx.crash);

  completeStep(db, claim, row.node_id, res);
  log('step completed', { runId: claim.runId, epoch: claim.epoch, nodeId: row.node_id, attempt: row.attempt, replayed: res.replayed });
  return { kind: 'ok', output: res.output };
}
