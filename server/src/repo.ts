/**
 * ALL engine SQL (SPEC.md §6.1–6.4, §5, §7 read models).
 *
 * Rules enforced here:
 * - Step status is written ONLY by transitionStep (epoch-guarded) or transitionStepOperator (no live lease).
 * - Every state change and its event are written in the same BEGIN IMMEDIATE transaction.
 * - Nothing in this file awaits; no transaction can span a fetch().
 */
import { nanoid } from 'nanoid';
import type {
  ErrorClass,
  EventType,
  ExecutionEvent,
  GetRunResponse,
  Provenance,
  RunStatus,
  RunSummary,
  StepStatus,
  StepType,
  StepView,
  Workflow,
  WorkflowDef,
} from '../../shared/types';
import { withImmediateTx, type DB } from './db';
import { validateDefinition } from './validate';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class InvalidTransitionOrFenced extends Error {
  override readonly name = 'InvalidTransitionOrFenced';
}

export class WorkflowNotFound extends Error {
  override readonly name = 'WorkflowNotFound';
}

export class InvalidDefinition extends Error {
  override readonly name = 'InvalidDefinition';
  constructor(readonly details: string[]) {
    super(`invalid workflow definition: ${details.join('; ')}`);
  }
}

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface RunRow {
  id: string;
  workflow_id: string;
  workflow_version: number;
  definition_snapshot: string;
  trigger_key: string;
  input_json: string;
  status: RunStatus;
  lease_owner: string | null;
  lease_expires_at: number | null;
  lease_epoch: number;
  last_worker_id: string | null;
  next_wake_at: number;
  error_message: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export interface StepRow {
  id: string;
  run_id: string;
  node_id: string;
  step_index: number;
  step_type: StepType;
  step_label: string;
  status: StepStatus;
  idempotency_key: string;
  provider_idempotent: 0 | 1;
  attempt: number;
  max_attempts: number;
  backoff_ms: number;
  output_json: string | null;
  last_error: string | null;
  error_class: ErrorClass | null;
  dispatched_at: number | null;
  deduped_on_retry: 0 | 1;
  reused_count: number;
  started_at: number | null;
  completed_at: number | null;
}

interface EventRow {
  id: number;
  run_id: string;
  node_id: string | null;
  event_type: EventType;
  attempt: number | null;
  worker_id: string | null;
  worker_pid: number | null;
  lease_epoch: number | null;
  payload_json: string;
  created_at: number;
}

/** Identity of the worker process acting on a run. */
export interface WorkerIdent {
  workerId: string; // 'worker-<pid>'
  pid: number;
}

/** A held lease: everything an epoch-guarded write needs. */
export interface LeaseCtx extends WorkerIdent {
  runId: string;
  epoch: number;
}

export interface Claim extends LeaseCtx {
  reclaimed: boolean;
  previousOwner: string | null; // set when an expired lease was taken over
  previousWorker: string | null; // last_worker_id before this claim
}

// ---------------------------------------------------------------------------
// Events (tx-internal)
// ---------------------------------------------------------------------------

export interface EventInput {
  runId: string;
  type: EventType;
  nodeId?: string | null;
  attempt?: number | null;
  workerId?: string | null;
  workerPid?: number | null;
  epoch?: number | null;
  payload?: Record<string, unknown>;
  now?: number;
}

/** Append an event. Must be called inside the transaction of the state change it describes. */
export function appendEvent(db: DB, e: EventInput): number {
  if (!db.inTransaction) throw new Error('appendEvent must run inside the state-change transaction');
  const info = db
    .prepare(
      `INSERT INTO execution_events (run_id, node_id, event_type, attempt, worker_id, worker_pid, lease_epoch, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      e.runId,
      e.nodeId ?? null,
      e.type,
      e.attempt ?? null,
      e.workerId ?? null,
      e.workerPid ?? null,
      e.epoch ?? null,
      JSON.stringify(e.payload ?? {}),
      e.now ?? Date.now(),
    );
  return Number(info.lastInsertRowid);
}

function leaseEvent(ctx: LeaseCtx, type: EventType, extra: Omit<EventInput, 'runId' | 'type'> = {}): EventInput {
  return { runId: ctx.runId, type, workerId: ctx.workerId, workerPid: ctx.pid, epoch: ctx.epoch, ...extra };
}

// ---------------------------------------------------------------------------
// §6.1 Run creation
// ---------------------------------------------------------------------------

export interface CreateRunInput {
  workflowId: string;
  triggerKey: string;
  input: Record<string, unknown>;
}

export function createRun(db: DB, req: CreateRunInput, now: number = Date.now()): { runId: string; deduplicated: boolean } {
  return withImmediateTx(db, () => {
    const wf = db.prepare(`SELECT id, version, definition_json FROM workflows WHERE id = ?`).get(req.workflowId) as
      | { id: string; version: number; definition_json: string }
      | undefined;
    if (!wf) throw new WorkflowNotFound(`workflow "${req.workflowId}" not found`);

    const v = validateDefinition(JSON.parse(wf.definition_json));
    if (!v.ok) throw new InvalidDefinition(v.errors);

    const runId = `run_${nanoid(12)}`;
    try {
      db.prepare(
        `INSERT INTO workflow_runs (id, workflow_id, workflow_version, definition_snapshot, trigger_key, input_json, status, next_wake_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, ?)`,
      ).run(runId, wf.id, wf.version, JSON.stringify(v.definition), req.triggerKey, JSON.stringify(req.input), now);
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      const existing = db
        .prepare(`SELECT id FROM workflow_runs WHERE workflow_id = ? AND trigger_key = ?`)
        .pluck()
        .get(wf.id, req.triggerKey) as string | undefined;
      if (!existing) throw err; // a different UNIQUE (id collision) — don't mask it
      appendEvent(db, { runId: existing, type: 'RUN_DEDUPLICATED', payload: { triggerKey: req.triggerKey }, now });
      return { runId: existing, deduplicated: true };
    }

    const insertStep = db.prepare(
      `INSERT INTO step_executions
         (id, run_id, node_id, step_index, step_type, step_label, status, idempotency_key, provider_idempotent, max_attempts, backoff_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
    );
    v.order.forEach((node, index) => {
      insertStep.run(
        `step_${nanoid(12)}`,
        runId,
        node.id,
        index,
        node.type,
        node.label,
        `${runId}:${node.id}`, // idempotency key: written before any attempt, never changes
        node.config.providerIdempotent ? 1 : 0,
        node.config.maxAttempts,
        node.config.backoffMs,
      );
    });

    appendEvent(db, {
      runId,
      type: 'RUN_CREATED',
      payload: { triggerKey: req.triggerKey, workflowId: wf.id, workflowVersion: wf.version, steps: v.order.map((n) => n.id) },
      now,
    });
    return { runId, deduplicated: false };
  });
}

// ---------------------------------------------------------------------------
// §6.2 Claim
// ---------------------------------------------------------------------------

export function claimRun(db: DB, worker: WorkerIdent, now: number, ttlMs: number): Claim | null {
  return withImmediateTx(db, () => {
    const cand = db
      .prepare(
        `SELECT id, lease_owner, last_worker_id FROM workflow_runs
          WHERE status IN ('PENDING','RUNNING')
            AND next_wake_at <= ?
            AND (lease_expires_at IS NULL OR lease_expires_at < ?)
          ORDER BY created_at LIMIT 1`,
      )
      .get(now, now) as { id: string; lease_owner: string | null; last_worker_id: string | null } | undefined;
    if (!cand) return null;

    const epoch = db
      .prepare(
        `UPDATE workflow_runs
            SET status='RUNNING', lease_owner=?, lease_epoch=lease_epoch+1,
                lease_expires_at=?, last_worker_id=?, started_at=COALESCE(started_at, ?)
          WHERE id=?
          RETURNING lease_epoch`,
      )
      .pluck()
      .get(worker.workerId, now + ttlMs, worker.workerId, now, cand.id) as number;

    const claim: Claim = {
      runId: cand.id,
      epoch,
      workerId: worker.workerId,
      pid: worker.pid,
      reclaimed: cand.lease_owner !== null,
      previousOwner: cand.lease_owner,
      previousWorker: cand.last_worker_id,
    };
    appendEvent(
      db,
      claim.reclaimed
        ? leaseEvent(claim, 'LEASE_RECLAIMED', { payload: { previousOwner: cand.lease_owner }, now })
        : leaseEvent(claim, 'LEASE_CLAIMED', { payload: { previousWorker: cand.last_worker_id }, now }),
    );
    return claim;
  });
}

// ---------------------------------------------------------------------------
// §6.3 Heartbeat
// ---------------------------------------------------------------------------

export type HeartbeatResult = 'OK' | 'FENCED' | 'RELEASED';

/**
 * Extend the lease if we still hold epoch `ctx.epoch`.
 * FENCED: another worker has a newer epoch (LEASE_FENCED is recorded). RELEASED: we released it ourselves.
 */
export function heartbeat(db: DB, ctx: LeaseCtx, now: number, ttlMs: number): HeartbeatResult {
  return withImmediateTx(db, () => {
    db.prepare(`UPDATE workers SET heartbeat_at = ? WHERE id = ?`).run(now, ctx.workerId);
    const changed = db
      .prepare(`UPDATE workflow_runs SET lease_expires_at = ? WHERE id = ? AND lease_epoch = ? AND lease_owner IS NOT NULL`)
      .run(now + ttlMs, ctx.runId, ctx.epoch).changes;
    if (changed === 1) return 'OK';
    const cur = db.prepare(`SELECT lease_epoch FROM workflow_runs WHERE id = ?`).pluck().get(ctx.runId) as number | undefined;
    if (cur === ctx.epoch) return 'RELEASED';
    appendEvent(db, leaseEvent(ctx, 'LEASE_FENCED', { payload: { currentEpoch: cur ?? null }, now }));
    return 'FENCED';
  });
}

// ---------------------------------------------------------------------------
// §5 Step transitions — the only writers of step_executions.status
// ---------------------------------------------------------------------------

/** Engine (lease-holder) transitions, per the §5 state diagram. */
const ENGINE_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  PENDING: ['RUNNING'],
  RETRYING: ['RUNNING'],
  RUNNING: ['RUNNING', 'COMPLETED', 'RETRYING', 'FAILED', 'NEEDS_ATTENTION'],
  COMPLETED: ['COMPLETED'], // reuse bookkeeping only; never backwards
  FAILED: [],
  NEEDS_ATTENTION: [],
};

/** Operator transitions (§5): Retry anyway, Mark done, Resume from failed step. */
const OPERATOR_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  PENDING: [],
  RETRYING: [],
  RUNNING: [],
  COMPLETED: [],
  FAILED: ['RETRYING'],
  NEEDS_ATTENTION: ['RETRYING', 'COMPLETED'],
};

export interface StepPatch {
  incrementAttempt?: boolean;
  incrementReused?: boolean;
  dispatchedAt?: number | null;
  startedAtIfNull?: number;
  completedAt?: number | null;
  outputJson?: string | null;
  lastError?: string | null;
  errorClass?: ErrorClass | null;
  dedupedOnRetry?: 0 | 1;
}

function buildSet(to: StepStatus, patch: StepPatch): { sql: string; params: unknown[] } {
  const sets = ['status = ?'];
  const params: unknown[] = [to];
  if (patch.incrementAttempt) sets.push('attempt = attempt + 1');
  if (patch.incrementReused) sets.push('reused_count = reused_count + 1');
  if (patch.dispatchedAt !== undefined) (sets.push('dispatched_at = ?'), params.push(patch.dispatchedAt));
  if (patch.startedAtIfNull !== undefined) (sets.push('started_at = COALESCE(started_at, ?)'), params.push(patch.startedAtIfNull));
  if (patch.completedAt !== undefined) (sets.push('completed_at = ?'), params.push(patch.completedAt));
  if (patch.outputJson !== undefined) (sets.push('output_json = ?'), params.push(patch.outputJson));
  if (patch.lastError !== undefined) (sets.push('last_error = ?'), params.push(patch.lastError));
  if (patch.errorClass !== undefined) (sets.push('error_class = ?'), params.push(patch.errorClass));
  if (patch.dedupedOnRetry !== undefined) (sets.push('deduped_on_retry = ?'), params.push(patch.dedupedOnRetry));
  return { sql: sets.join(', '), params };
}

function assertAllowed(table: Record<StepStatus, readonly StepStatus[]>, from: readonly StepStatus[], to: StepStatus): void {
  if (from.length === 0) throw new InvalidTransitionOrFenced('transition needs at least one source status');
  for (const f of from) {
    if (!table[f].includes(to)) throw new InvalidTransitionOrFenced(`illegal step transition ${f} → ${to}`);
  }
}

/**
 * Epoch-guarded step transition (§5). Must run inside the caller's transaction, together with its event.
 * Throws InvalidTransitionOrFenced if the transition is illegal, the step is not in `from`, or the lease epoch moved on.
 */
export function transitionStep(
  db: DB,
  runId: string,
  nodeId: string,
  from: readonly StepStatus[],
  to: StepStatus,
  epoch: number,
  patch: StepPatch = {},
): StepRow {
  if (!db.inTransaction) throw new Error('transitionStep must run inside a transaction');
  assertAllowed(ENGINE_TRANSITIONS, from, to);
  const set = buildSet(to, patch);
  const row = db
    .prepare(
      `UPDATE step_executions SET ${set.sql}
        WHERE run_id = ? AND node_id = ? AND status IN (${from.map(() => '?').join(',')})
          AND EXISTS (SELECT 1 FROM workflow_runs WHERE id = ? AND lease_epoch = ?)
        RETURNING *`,
    )
    .get(...set.params, runId, nodeId, ...from, runId, epoch) as StepRow | undefined;
  if (!row) throw new InvalidTransitionOrFenced(`step ${runId}:${nodeId} not in [${from.join(',')}] or lease epoch ${epoch} is stale`);
  return row;
}

/**
 * Operator step transition (§5): no epoch check, but the run must not hold a live lease.
 * Must run inside the caller's transaction.
 */
export function transitionStepOperator(
  db: DB,
  runId: string,
  nodeId: string,
  from: readonly StepStatus[],
  to: StepStatus,
  now: number,
  patch: StepPatch = {},
): StepRow {
  if (!db.inTransaction) throw new Error('transitionStepOperator must run inside a transaction');
  assertAllowed(OPERATOR_TRANSITIONS, from, to);
  const set = buildSet(to, patch);
  const row = db
    .prepare(
      `UPDATE step_executions SET ${set.sql}
        WHERE run_id = ? AND node_id = ? AND status IN (${from.map(() => '?').join(',')})
          AND EXISTS (SELECT 1 FROM workflow_runs WHERE id = ? AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ?))
        RETURNING *`,
    )
    .get(...set.params, runId, nodeId, ...from, runId, now) as StepRow | undefined;
  if (!row) throw new InvalidTransitionOrFenced(`step ${runId}:${nodeId} not in [${from.join(',')}] or the run holds a live lease`);
  return row;
}

/** Epoch-guarded run update; throws if we no longer hold the epoch. Tx-internal. */
function updateRunGuarded(db: DB, ctx: LeaseCtx, setSql: string, params: unknown[], extraWhere = ''): void {
  const changed = db
    .prepare(`UPDATE workflow_runs SET ${setSql} WHERE id = ? AND lease_epoch = ? ${extraWhere}`)
    .run(...params, ctx.runId, ctx.epoch).changes;
  if (changed !== 1) throw new InvalidTransitionOrFenced(`run ${ctx.runId}: lease epoch ${ctx.epoch} is stale or run state changed`);
}

const RELEASE_LEASE = 'lease_owner = NULL, lease_expires_at = NULL';

// ---------------------------------------------------------------------------
// §6.4 Step operations (each = one IMMEDIATE tx with its events)
// ---------------------------------------------------------------------------

/** COMPLETED step seen by a later claim: reused_count += 1, STEP_REUSED. */
export function markStepReused(db: DB, ctx: LeaseCtx, nodeId: string, now: number = Date.now()): StepRow {
  return withImmediateTx(db, () => {
    const row = transitionStep(db, ctx.runId, nodeId, ['COMPLETED'], 'COMPLETED', ctx.epoch, { incrementReused: true });
    appendEvent(db, leaseEvent(ctx, 'STEP_REUSED', { nodeId, attempt: row.attempt, payload: { reusedCount: row.reused_count }, now }));
    return row;
  });
}

/**
 * dispatch step 1: status RUNNING, attempt+1, dispatched_at=now. Commits BEFORE the external call.
 * `recovering` = the step was RUNNING under a dead worker; STEP_RECOVERING is recorded first.
 */
export function startStep(db: DB, ctx: LeaseCtx, nodeId: string, opts: { recovering?: boolean; now?: number } = {}): StepRow {
  const now = opts.now ?? Date.now();
  return withImmediateTx(db, () => {
    if (opts.recovering) {
      const prev = db
        .prepare(`SELECT attempt, idempotency_key FROM step_executions WHERE run_id = ? AND node_id = ?`)
        .get(ctx.runId, nodeId) as { attempt: number; idempotency_key: string } | undefined;
      appendEvent(
        db,
        leaseEvent(ctx, 'STEP_RECOVERING', { nodeId, attempt: prev?.attempt ?? null, payload: { idempotencyKey: prev?.idempotency_key }, now }),
      );
    }
    const from: StepStatus[] = opts.recovering ? ['RUNNING'] : ['PENDING', 'RETRYING'];
    const row = transitionStep(db, ctx.runId, nodeId, from, 'RUNNING', ctx.epoch, {
      incrementAttempt: true,
      dispatchedAt: now,
      startedAtIfNull: now,
    });
    appendEvent(
      db,
      leaseEvent(ctx, 'STEP_STARTED', { nodeId, attempt: row.attempt, payload: { idempotencyKey: row.idempotency_key }, now }),
    );
    return row;
  });
}

/** dispatch step 3: RUNNING → COMPLETED with output. STEP_DEDUPED (if replayed) then STEP_COMPLETED. */
export function completeStep(
  db: DB,
  ctx: LeaseCtx,
  nodeId: string,
  result: { output: unknown; replayed: boolean },
  now: number = Date.now(),
): StepRow {
  return withImmediateTx(db, () => {
    const row = transitionStep(db, ctx.runId, nodeId, ['RUNNING'], 'COMPLETED', ctx.epoch, {
      outputJson: JSON.stringify(result.output ?? null),
      completedAt: now,
      dedupedOnRetry: result.replayed ? 1 : 0,
      lastError: null,
      errorClass: null,
    });
    if (result.replayed) {
      appendEvent(db, leaseEvent(ctx, 'STEP_DEDUPED', { nodeId, attempt: row.attempt, payload: { idempotencyKey: row.idempotency_key }, now }));
    }
    appendEvent(db, leaseEvent(ctx, 'STEP_COMPLETED', { nodeId, attempt: row.attempt, payload: { replayed: result.replayed }, now }));
    return row;
  });
}

/** RETRYABLE error with attempts left: step RETRYING, run sleeps until now+delay and RELEASES the lease. */
export function scheduleRetry(
  db: DB,
  ctx: LeaseCtx,
  nodeId: string,
  info: { error: string; errorClass: ErrorClass; delayMs: number },
  now: number = Date.now(),
): StepRow {
  return withImmediateTx(db, () => {
    const row = transitionStep(db, ctx.runId, nodeId, ['RUNNING'], 'RETRYING', ctx.epoch, {
      lastError: info.error,
      errorClass: info.errorClass,
    });
    updateRunGuarded(db, ctx, `next_wake_at = ?, ${RELEASE_LEASE}`, [now + info.delayMs]);
    appendEvent(
      db,
      leaseEvent(ctx, 'STEP_RETRY_SCHEDULED', {
        nodeId,
        attempt: row.attempt,
        payload: { attempt: row.attempt, maxAttempts: row.max_attempts, delayMs: info.delayMs, wakeAt: now + info.delayMs, error: info.error },
        now,
      }),
    );
    return row;
  });
}

/** PERMANENT error or attempts exhausted: step FAILED, run FAILED, lease released. */
export function failStep(
  db: DB,
  ctx: LeaseCtx,
  nodeId: string,
  info: { error: string; errorClass: ErrorClass },
  now: number = Date.now(),
): StepRow {
  return withImmediateTx(db, () => {
    const row = transitionStep(db, ctx.runId, nodeId, ['RUNNING'], 'FAILED', ctx.epoch, {
      lastError: info.error,
      errorClass: info.errorClass,
      completedAt: now,
    });
    const message = `${row.step_label}: ${info.errorClass}: ${info.error}`;
    updateRunGuarded(db, ctx, `status = 'FAILED', error_message = ?, ${RELEASE_LEASE}`, [message]);
    appendEvent(
      db,
      leaseEvent(ctx, 'STEP_FAILED', {
        nodeId,
        attempt: row.attempt,
        payload: { error: info.error, errorClass: info.errorClass, attempt: row.attempt, maxAttempts: row.max_attempts },
        now,
      }),
    );
    appendEvent(db, leaseEvent(ctx, 'RUN_FAILED', { payload: { nodeId, error: message }, now }));
    return row;
  });
}

/** Outcome unknown for a keyless provider: step + run NEEDS_ATTENTION, lease released. */
export function markNeedsAttention(db: DB, ctx: LeaseCtx, nodeId: string, info: { error: string }, now: number = Date.now()): StepRow {
  return withImmediateTx(db, () => {
    const row = transitionStep(db, ctx.runId, nodeId, ['RUNNING'], 'NEEDS_ATTENTION', ctx.epoch, {
      lastError: info.error,
      errorClass: 'UNCERTAIN',
    });
    const message = `${row.step_label}: outcome unknown — ${info.error}`;
    updateRunGuarded(db, ctx, `status = 'NEEDS_ATTENTION', error_message = ?, ${RELEASE_LEASE}`, [message]);
    appendEvent(db, leaseEvent(ctx, 'STEP_OUTCOME_UNKNOWN', { nodeId, attempt: row.attempt, payload: { error: info.error }, now }));
    appendEvent(db, leaseEvent(ctx, 'RUN_NEEDS_ATTENTION', { payload: { nodeId, error: message }, now }));
    return row;
  });
}

/** finalize: run → COMPLETED, lease released. Refuses unless every step is COMPLETED. */
export function completeRun(db: DB, ctx: LeaseCtx, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    updateRunGuarded(
      db,
      ctx,
      `status = 'COMPLETED', completed_at = ?, error_message = NULL, ${RELEASE_LEASE}`,
      [now],
      `AND status = 'RUNNING' AND NOT EXISTS (SELECT 1 FROM step_executions WHERE run_id = workflow_runs.id AND status <> 'COMPLETED')`,
    );
    appendEvent(db, leaseEvent(ctx, 'RUN_COMPLETED', { now }));
  });
}

// ---------------------------------------------------------------------------
// Operator actions (§7 resume / mark-done) — no epoch, but never while a lease is live
// ---------------------------------------------------------------------------

export class RunNotFound extends Error {
  override readonly name = 'RunNotFound';
}

function assertNoLiveLease(r: RunRow, now: number): void {
  if (r.lease_owner !== null && r.lease_expires_at !== null && r.lease_expires_at >= now) {
    throw new InvalidTransitionOrFenced(`run ${r.id} is held by ${r.lease_owner}; try again when the lease is released`);
  }
}

/** POST /api/runs/:id/resume — FAILED/NEEDS_ATTENTION step → RETRYING, run → RUNNING, next_wake_at=now. */
export function operatorResume(db: DB, runId: string, now: number = Date.now()): { nodeIds: string[] } {
  return withImmediateTx(db, () => {
    const r = getRun(db, runId);
    if (!r) throw new RunNotFound(`run "${runId}" not found`);
    if (r.status !== 'FAILED' && r.status !== 'NEEDS_ATTENTION') {
      throw new InvalidTransitionOrFenced(`run ${runId} is ${r.status}; only FAILED or NEEDS_ATTENTION runs can be resumed`);
    }
    assertNoLiveLease(r, now);
    const stuck = getRunSteps(db, runId).filter((s) => s.status === 'FAILED' || s.status === 'NEEDS_ATTENTION');
    if (stuck.length === 0) throw new InvalidTransitionOrFenced(`run ${runId} has no FAILED or NEEDS_ATTENTION step`);
    for (const s of stuck) {
      transitionStepOperator(db, runId, s.node_id, [s.status], 'RETRYING', now, { completedAt: null });
    }
    db.prepare(
      `UPDATE workflow_runs SET status = 'RUNNING', next_wake_at = ?, error_message = NULL, completed_at = NULL
        WHERE id = ? AND status IN ('FAILED','NEEDS_ATTENTION')`,
    ).run(now, runId);
    const nodeIds = stuck.map((s) => s.node_id);
    appendEvent(db, { runId, type: 'OPERATOR_RESUME', payload: { nodeIds, fromRunStatus: r.status }, now });
    return { nodeIds };
  });
}

/** POST /api/runs/:id/steps/:nodeId/mark-done — NEEDS_ATTENTION → COMPLETED; the run continues with later steps. */
export function operatorMarkDone(db: DB, runId: string, nodeId: string, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    const r = getRun(db, runId);
    if (!r) throw new RunNotFound(`run "${runId}" not found`);
    assertNoLiveLease(r, now);
    transitionStepOperator(db, runId, nodeId, ['NEEDS_ATTENTION'], 'COMPLETED', now, {
      completedAt: now,
      outputJson: JSON.stringify({ markedDone: true }),
    });
    const stillStuck = getRunSteps(db, runId).some((s) => s.status === 'FAILED' || s.status === 'NEEDS_ATTENTION');
    if (!stillStuck && r.status === 'NEEDS_ATTENTION') {
      db.prepare(`UPDATE workflow_runs SET status = 'RUNNING', next_wake_at = ?, error_message = NULL WHERE id = ?`).run(now, runId);
    }
    appendEvent(db, { runId, type: 'OPERATOR_MARK_DONE', nodeId, payload: { resumedRun: !stillStuck }, now });
  });
}

// ---------------------------------------------------------------------------
// Workflows (§7 workflow CRUD)
// ---------------------------------------------------------------------------

interface WorkflowRow {
  id: string;
  name: string;
  version: number;
  definition_json: string;
  created_at: number;
  updated_at: number;
}

const toWorkflow = (w: WorkflowRow): Workflow => ({
  id: w.id,
  name: w.name,
  version: w.version,
  definition: JSON.parse(w.definition_json) as WorkflowDef,
  createdAt: w.created_at,
  updatedAt: w.updated_at,
});

export function listWorkflows(db: DB): Workflow[] {
  return (db.prepare(`SELECT * FROM workflows ORDER BY created_at, id`).all() as WorkflowRow[]).map(toWorkflow);
}

export function getWorkflow(db: DB, id: string): Workflow | undefined {
  const w = db.prepare(`SELECT * FROM workflows WHERE id = ?`).get(id) as WorkflowRow | undefined;
  return w ? toWorkflow(w) : undefined;
}

/** Validates, then stores the definition and bumps the version. In-flight runs keep their snapshot. */
export function updateWorkflow(db: DB, id: string, upd: { name?: string; definition: unknown }, now: number = Date.now()): Workflow {
  const v = validateDefinition(upd.definition);
  if (!v.ok) throw new InvalidDefinition(v.errors);
  return withImmediateTx(db, () => {
    const changed = db
      .prepare(
        `UPDATE workflows SET name = COALESCE(?, name), definition_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
      )
      .run(upd.name ?? null, JSON.stringify(v.definition), now, id).changes;
    if (changed === 0) throw new WorkflowNotFound(`workflow "${id}" not found`);
    return getWorkflow(db, id)!;
  });
}

// ---------------------------------------------------------------------------
// Worker registry (§4.1 workers table, §6.8)
// ---------------------------------------------------------------------------

/**
 * Register a booting worker and record WORKER_STARTED on every active run, in one tx.
 * (execution_events.run_id is NOT NULL, so the boot event is attached to the runs it may pick up.)
 */
export function registerWorker(db: DB, worker: WorkerIdent, now: number = Date.now()): string[] {
  return withImmediateTx(db, () => {
    db.prepare(
      `INSERT INTO workers (id, pid, started_at, heartbeat_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at, heartbeat_at = excluded.heartbeat_at`,
    ).run(worker.workerId, worker.pid, now, now);
    const active = db
      .prepare(`SELECT id FROM workflow_runs WHERE status IN ('PENDING','RUNNING') ORDER BY created_at`)
      .pluck()
      .all() as string[];
    for (const runId of active) {
      appendEvent(db, { runId, type: 'WORKER_STARTED', workerId: worker.workerId, workerPid: worker.pid, payload: { pid: worker.pid }, now });
    }
    return active;
  });
}

/** Idle liveness heartbeat for the UI pill (independent of any run lease). */
export function touchWorker(db: DB, workerId: string, now: number = Date.now()): void {
  db.prepare(`UPDATE workers SET heartbeat_at = ? WHERE id = ?`).run(now, workerId);
}

export function getWorkerRow(db: DB, workerId: string): { id: string; pid: number; started_at: number; heartbeat_at: number } | undefined {
  return db.prepare(`SELECT * FROM workers WHERE id = ?`).get(workerId) as
    | { id: string; pid: number; started_at: number; heartbeat_at: number }
    | undefined;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function getRun(db: DB, runId: string): RunRow | undefined {
  return db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(runId) as RunRow | undefined;
}

export function getRunSteps(db: DB, runId: string): StepRow[] {
  return db.prepare(`SELECT * FROM step_executions WHERE run_id = ? ORDER BY step_index`).all(runId) as StepRow[];
}

export function getRunEvents(db: DB, runId: string, afterEventId = 0): ExecutionEvent[] {
  const rows = db
    .prepare(`SELECT * FROM execution_events WHERE run_id = ? AND id > ? ORDER BY id`)
    .all(runId, afterEventId) as EventRow[];
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    nodeId: r.node_id,
    eventType: r.event_type,
    attempt: r.attempt,
    workerId: r.worker_id,
    workerPid: r.worker_pid,
    leaseEpoch: r.lease_epoch,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    createdAt: r.created_at,
  }));
}

/** Server-side provenance (§7). A step can carry several. */
export function computeProvenance(s: Pick<StepRow, 'status' | 'attempt' | 'reused_count' | 'deduped_on_retry'>): Provenance[] {
  const out: Provenance[] = [];
  if (s.status === 'COMPLETED' && s.attempt === 1 && s.reused_count === 0) out.push('FIRST_RUN');
  if (s.status === 'COMPLETED' && s.reused_count > 0) out.push('REUSED_FROM_CHECKPOINT');
  if (s.attempt > 1) out.push('RETRIED');
  if (s.deduped_on_retry === 1) out.push('DEDUPED_BY_PROVIDER');
  return out;
}

function summarizeOutput(outputJson: string | null): string | null {
  if (!outputJson) return null;
  try {
    const o = JSON.parse(outputJson) as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') return null;
    for (const k of ['ticketId', 'emailId', 'rowId', 'orderId']) {
      if (typeof o[k] === 'string') return o[k] as string;
    }
    return null;
  } catch {
    return null;
  }
}

export function toStepView(s: StepRow): StepView {
  return {
    nodeId: s.node_id,
    label: s.step_label,
    stepType: s.step_type,
    status: s.status,
    attempt: s.attempt,
    maxAttempts: s.max_attempts,
    idempotencyKey: s.idempotency_key,
    providerIdempotent: s.provider_idempotent === 1,
    reusedCount: s.reused_count,
    dedupedOnRetry: s.deduped_on_retry === 1,
    lastError: s.last_error,
    errorClass: s.error_class,
    outputSummary: summarizeOutput(s.output_json),
    provenance: computeProvenance(s),
  };
}

/** GET /api/runs/:id read model. */
export function getRunView(db: DB, runId: string, afterEventId = 0): GetRunResponse | null {
  // One read transaction so run, steps and events are a consistent snapshot.
  return db.transaction(() => {
    const r = getRun(db, runId);
    if (!r) return null;
    return {
      run: {
        id: r.id,
        workflowId: r.workflow_id,
        workflowVersion: r.workflow_version,
        triggerKey: r.trigger_key,
        input: JSON.parse(r.input_json) as Record<string, unknown>,
        status: r.status,
        nextWakeAt: r.next_wake_at,
        lastWorkerId: r.last_worker_id,
        errorMessage: r.error_message,
        createdAt: r.created_at,
        startedAt: r.started_at,
        completedAt: r.completed_at,
      },
      steps: getRunSteps(db, runId).map(toStepView),
      events: getRunEvents(db, runId, afterEventId),
      lease: { owner: r.lease_owner, epoch: r.lease_epoch, expiresAt: r.lease_expires_at },
    };
  }).deferred();
}

/** GET /api/runs?workflowId= */
export function listRuns(db: DB, workflowId?: string): RunSummary[] {
  const rows = (
    workflowId
      ? db.prepare(`SELECT id, status, trigger_key, created_at FROM workflow_runs WHERE workflow_id = ? ORDER BY created_at DESC, id`).all(workflowId)
      : db.prepare(`SELECT id, status, trigger_key, created_at FROM workflow_runs ORDER BY created_at DESC, id`).all()
  ) as { id: string; status: RunStatus; trigger_key: string; created_at: number }[];
  return rows.map((r) => ({ id: r.id, status: r.status, triggerKey: r.trigger_key, createdAt: r.created_at }));
}

/** The frozen definition a run executes (editing the workflow never affects an in-flight run). */
export function getRunDefinition(r: RunRow): WorkflowDef {
  return JSON.parse(r.definition_snapshot) as WorkflowDef;
}
