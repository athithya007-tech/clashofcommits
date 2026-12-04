/**
 * ALL engine SQL (PRD.md v1.1 §5.1, §5.2, §7.1–§7.3).
 *
 * Rules enforced here:
 * - Every state change and its events are written in ONE withImmediateTx call.
 * - Lease-holder writes re-check `lease_owner = me AND lease_epoch = myEpoch` inside the tx and throw
 *   InvalidTransitionOrFenced otherwise; the tx then rolls back, so a fenced worker writes nothing.
 * - Nothing in this file awaits; no transaction can span a fetch().
 */
import { createHash } from 'node:crypto';
import { nanoid } from 'nanoid';
import { validateGraph } from '../../shared/graph';
import {
  EMPTY_RUN_CONTEXT,
  type AlertKind,
  type ChaosEffect,
  type ChaosPoint,
  type DeliveryStatus,
  type ErrorClass,
  type EventType,
  type GraphError,
  type GuardrailDecision,
  type Guardrails,
  type IntentAction,
  type IntentStatus,
  type NodeKind,
  type Observation,
  type RaidDelta,
  type RaidStatus,
  type ReconcileRecord,
  type RunContext,
  type RunStatus,
  type SandboxResult,
  type ScreenId,
  type StepStatus,
  type TapTarget,
  type TriggerKind,
  type VerdictSource,
  type WaitReason,
  type WorkflowDef,
} from '../../shared/types';
import { withImmediateTx, type DB } from './db';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A lease-holder write lost its fence (stale epoch / not owner) or tried an illegal transition. */
export class InvalidTransitionOrFenced extends Error {
  override readonly name = 'InvalidTransitionOrFenced';
}

export class WorkflowNotFound extends Error {
  override readonly name = 'WorkflowNotFound';
}

/** 409 NOT_PUBLISHED (§8.2). */
export class NotPublished extends Error {
  override readonly name = 'NotPublished';
  readonly code = 'NOT_PUBLISHED';
}

/** 400 INVALID_GRAPH (§8.1). */
export class InvalidGraph extends Error {
  override readonly name = 'InvalidGraph';
  readonly code = 'INVALID_GRAPH';
  constructor(readonly details: GraphError[]) {
    super(`invalid graph: ${details.map((d) => d.code).join(', ')}`);
  }
}

// ---------------------------------------------------------------------------
// Row types (snake_case = columns of §5.1)
// ---------------------------------------------------------------------------

export interface WorkflowRow {
  id: string;
  name: string;
  draft_json: string;
  guardrails_json: string;
  latest_version: number;
  created_at: number;
  updated_at: number;
}

export interface RunRow {
  id: string;
  workflow_id: string;
  workflow_version: number;
  definition_snapshot: string;
  guardrails_snapshot: string;
  content_hash: string;
  trigger_kind: TriggerKind;
  trigger_key: string;
  status: RunStatus;
  wait_reason: WaitReason | null;
  cursor_node_id: string | null;
  raid_index: number;
  search_attempt: number;
  consecutive_skips: number;
  context_json: string;
  lease_owner: string | null;
  lease_expires_at: number | null;
  lease_epoch: number;
  last_worker_id: string | null;
  next_wake_at: number;
  deadline_at: number;
  pause_requested: 0 | 1 | 2; // 2 = cancel at the next step boundary
  error_message: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
}

export interface StepRow {
  id: string;
  run_id: string;
  raid_index: number;
  search_attempt: number;
  node_id: string;
  node_kind: NodeKind;
  label: string;
  step_key: string;
  status: StepStatus;
  attempt: number;
  max_attempts: number;
  branch_taken: string | null;
  output_json: string | null;
  obs_before_json: string | null;
  obs_after_json: string | null;
  frame_before: string | null;
  frame_after: string | null;
  sandbox_json: string | null;
  guardrail_json: string;
  reconcile_json: string | null;
  last_error: string | null;
  error_class: ErrorClass | null;
  reused_count: number;
  worker_pid: number | null;
  lease_epoch: number | null;
  started_at: number;
  completed_at: number | null;
}

export interface IntentRow {
  intent_key: string;
  run_id: string;
  step_id: string;
  raid_index: number;
  action: IntentAction;
  target: TapTarget;
  points_json: string;
  status: IntentStatus;
  verdict_source: VerdictSource | null;
  replayed: 0 | 1;
  result_json: string | null;
  lease_epoch: number;
  created_at: number;
  resolved_at: number | null;
}

export interface RaidIterationRow {
  run_id: string;
  raid_index: number;
  status: RaidStatus;
  searches: number;
  skips: number;
  loot_gold: number;
  loot_elixir: number;
  loot_dark: number;
  trophies_delta: number;
  stars: number;
  walls_upgraded: number;
  gems_spent: number;
  recovered: 0 | 1;
  started_at: number;
  completed_at: number | null;
}

export interface EventRow {
  id: number;
  run_id: string | null;
  raid_index: number | null;
  node_id: string | null;
  event_type: EventType;
  worker_pid: number | null;
  server_pid: number | null;
  lease_epoch: number | null;
  payload_json: string;
  created_at: number;
}

export interface WebhookDeliveryRow {
  id: number;
  event_id: number;
  run_id: string | null;
  kind: AlertKind;
  payload_json: string;
  status: DeliveryStatus;
  attempts: number;
  http_status: number | null;
  next_retry_at: number;
  last_error: string | null;
  created_at: number;
  delivered_at: number | null;
}

export interface ChaosFlagRow {
  id: number;
  point: ChaosPoint;
  raid_index: number | null;
  node_kind: NodeKind | null;
  effect: ChaosEffect;
  created_at: number;
}

// ---------------------------------------------------------------------------
// Identity, leases
// ---------------------------------------------------------------------------

/** Identity of the worker process acting on a run. */
export interface WorkerIdent {
  workerId: string; // 'worker-<pid>'
  pid: number;
}

/** A held lease: everything a fenced write needs. */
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
// §5.2 IDs and keys
// ---------------------------------------------------------------------------

export const newRunId = (): string => `run_${nanoid(10)}`;
export const newStepId = (): string => `stp_${nanoid(10)}`;
export const newWorkflowId = (): string => `wf_${nanoid(8)}`;

/** `${runId}/r${raidIndex}/s${searchAttempt}/${nodeId}`: deterministic, so a retry at the same cursor reuses it. */
export function stepKeyOf(runId: string, raidIndex: number, searchAttempt: number, nodeId: string): string {
  return `${runId}/r${raidIndex}/s${searchAttempt}/${nodeId}`;
}

/** `${stepKey}/a${n}`: n-th irreversible action inside the step. Sent to the game as Idempotency-Key. */
export function intentKeyOf(stepKey: string, n: number): string {
  return `${stepKey}/a${n}`;
}

/** JSON with object keys sorted recursively (arrays keep their order). */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = norm(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

/** sha256 hex of canonical JSON {definition, guardrails} (§5.1 workflow_versions.content_hash). */
export function contentHash(definition: WorkflowDef, guardrails: Guardrails): string {
  return createHash('sha256').update(canonicalJson({ definition, guardrails })).digest('hex');
}

// ---------------------------------------------------------------------------
// Events + outbox (tx-internal)
// ---------------------------------------------------------------------------

export interface EventInput {
  runId?: string | null;
  type: EventType;
  raidIndex?: number | null;
  nodeId?: string | null;
  workerPid?: number | null;
  serverPid?: number | null;
  epoch?: number | null;
  payload?: unknown;
  now?: number;
}

function assertInTx(db: DB, what: string): void {
  if (!db.inTransaction) throw new Error(`${what} must run inside the state-change transaction`);
}

/** Append an event. Must be called inside the transaction of the state change it describes. Returns its id. */
export function appendEvent(db: DB, e: EventInput): number {
  assertInTx(db, 'appendEvent');
  const info = db
    .prepare(
      `INSERT INTO execution_events (run_id, raid_index, node_id, event_type, worker_pid, server_pid, lease_epoch, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      e.runId ?? null,
      e.raidIndex ?? null,
      e.nodeId ?? null,
      e.type,
      e.workerPid ?? null,
      e.serverPid ?? null,
      e.epoch ?? null,
      JSON.stringify(e.payload ?? {}),
      e.now ?? Date.now(),
    );
  return Number(info.lastInsertRowid);
}

function leaseEvent(ctx: LeaseCtx, type: EventType, extra: Omit<EventInput, 'runId' | 'type'> = {}): EventInput {
  return { runId: ctx.runId, type, workerPid: ctx.pid, epoch: ctx.epoch, ...extra };
}

/** An alert to enqueue in the same commit (§9.8). The dispatcher (A-15) formats and delivers it. */
export interface AlertSpec {
  kind: AlertKind;
  title: string;
  description: string;
  fields: { name: string; value: string; inline?: boolean }[];
}

/**
 * Insert a webhook_deliveries row (status PENDING) for `eventId` and append WEBHOOK_QUEUED. Tx-internal.
 * payload_json holds the AlertInput (§9.8); the dispatcher turns it into the Discord body with discordFormat().
 */
export function enqueueAlert(
  db: DB,
  a: AlertSpec & { eventId: number; runId: string | null; workflowName: string | null },
  ctx: LeaseCtx | null,
  now: number,
): number {
  assertInTx(db, 'enqueueAlert');
  const alertInput = {
    kind: a.kind, eventId: a.eventId, runId: a.runId, workflowName: a.workflowName,
    title: a.title, description: a.description, fields: a.fields, at: now,
  };
  const info = db
    .prepare(
      `INSERT INTO webhook_deliveries (event_id, run_id, kind, payload_json, status, created_at)
       VALUES (?, ?, ?, ?, 'PENDING', ?) ON CONFLICT (event_id, kind) DO NOTHING`,
    )
    .run(a.eventId, a.runId, a.kind, JSON.stringify(alertInput), now);
  if (info.changes === 1) {
    appendEvent(db, {
      runId: a.runId, type: 'WEBHOOK_QUEUED', workerPid: ctx?.pid ?? null, epoch: ctx?.epoch ?? null,
      payload: { deliveryId: Number(info.lastInsertRowid), eventId: a.eventId, kind: a.kind }, now,
    });
  }
  return Number(info.lastInsertRowid);
}

// ---------------------------------------------------------------------------
// Fencing (tx-internal)
// ---------------------------------------------------------------------------

/** Re-check `lease_owner = me AND lease_epoch = myEpoch`; returns the run row. Throws InvalidTransitionOrFenced. */
function assertLease(db: DB, ctx: LeaseCtx): RunRow {
  assertInTx(db, 'assertLease');
  const run = db
    .prepare(`SELECT * FROM workflow_runs WHERE id = ? AND lease_owner = ? AND lease_epoch = ?`)
    .get(ctx.runId, ctx.workerId, ctx.epoch) as RunRow | undefined;
  if (!run) {
    throw new InvalidTransitionOrFenced(`run ${ctx.runId}: lease ${ctx.workerId}@${ctx.epoch} is stale or not held`);
  }
  return run;
}

const RELEASE_LEASE = 'lease_owner = NULL, lease_expires_at = NULL';

function workflowName(db: DB, workflowId: string): string | null {
  return (db.prepare(`SELECT name FROM workflows WHERE id = ?`).pluck().get(workflowId) as string | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Workflows + versions
// ---------------------------------------------------------------------------

export function createWorkflow(
  db: DB,
  wf: { id?: string; name: string; draft: WorkflowDef; guardrails: Guardrails },
  now: number = Date.now(),
): WorkflowRow {
  return withImmediateTx(db, () => {
    const id = wf.id ?? newWorkflowId();
    db.prepare(
      `INSERT INTO workflows (id, name, draft_json, guardrails_json, latest_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
    ).run(id, wf.name, JSON.stringify(wf.draft), JSON.stringify(wf.guardrails), now, now);
    return getWorkflow(db, id)!;
  });
}

/** Drafts save even if the graph is invalid (§8.1); the caller zod-parses first. */
export function updateWorkflowDraft(
  db: DB,
  id: string,
  upd: { name?: string; draft: WorkflowDef; guardrails: Guardrails },
  now: number = Date.now(),
): WorkflowRow {
  return withImmediateTx(db, () => {
    const changed = db
      .prepare(`UPDATE workflows SET name = COALESCE(?, name), draft_json = ?, guardrails_json = ?, updated_at = ? WHERE id = ?`)
      .run(upd.name ?? null, JSON.stringify(upd.draft), JSON.stringify(upd.guardrails), now, id).changes;
    if (changed === 0) throw new WorkflowNotFound(`workflow "${id}" not found`);
    return getWorkflow(db, id)!;
  });
}

export function getWorkflow(db: DB, id: string): WorkflowRow | undefined {
  return db.prepare(`SELECT * FROM workflows WHERE id = ?`).get(id) as WorkflowRow | undefined;
}

export function listWorkflows(db: DB): WorkflowRow[] {
  return db.prepare(`SELECT * FROM workflows ORDER BY created_at, id`).all() as WorkflowRow[];
}

/** "Lock & Queue" (fixate): validate the draft and freeze it as the next immutable version. */
export function publishWorkflow(db: DB, id: string, now: number = Date.now()): { version: number; contentHash: string } {
  return withImmediateTx(db, () => {
    const wf = getWorkflow(db, id);
    if (!wf) throw new WorkflowNotFound(`workflow "${id}" not found`);
    const guardrails = JSON.parse(wf.guardrails_json) as Guardrails;
    const v = validateGraph(JSON.parse(wf.draft_json), guardrails);
    if (!v.ok) throw new InvalidGraph(v.errors);
    const hash = contentHash(v.def, guardrails);
    const version = wf.latest_version + 1;
    db.prepare(
      `INSERT INTO workflow_versions (workflow_id, version, definition_json, guardrails_json, content_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, version, JSON.stringify(v.def), JSON.stringify(guardrails), hash, now);
    db.prepare(`UPDATE workflows SET latest_version = ?, updated_at = ? WHERE id = ?`).run(version, now, id);
    return { version, contentHash: hash };
  });
}

export function listWorkflowVersions(db: DB, workflowId: string): { version: number; content_hash: string; created_at: number }[] {
  return db
    .prepare(`SELECT version, content_hash, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version`)
    .all(workflowId) as { version: number; content_hash: string; created_at: number }[];
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export interface CreateRunInput {
  workflowId: string;
  version?: number;
  triggerKind: TriggerKind;
  triggerKey: string;
}

/** Create a PENDING run from a published version, or dedupe by (workflow_id, trigger_key). */
export function createRun(db: DB, req: CreateRunInput, now: number = Date.now()): { runId: string; deduplicated: boolean } {
  return withImmediateTx(db, () => {
    const existing = db
      .prepare(`SELECT id FROM workflow_runs WHERE workflow_id = ? AND trigger_key = ?`)
      .pluck()
      .get(req.workflowId, req.triggerKey) as string | undefined;
    if (existing) {
      appendEvent(db, { runId: existing, type: 'RUN_DEDUPLICATED', payload: { triggerKey: req.triggerKey }, now });
      return { runId: existing, deduplicated: true };
    }
    const wf = getWorkflow(db, req.workflowId);
    if (!wf) throw new WorkflowNotFound(`workflow "${req.workflowId}" not found`);
    const version = req.version ?? wf.latest_version;
    const ver = db
      .prepare(`SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?`)
      .get(req.workflowId, version) as
      | { version: number; definition_json: string; guardrails_json: string; content_hash: string }
      | undefined;
    if (!ver) throw new NotPublished(`workflow "${req.workflowId}" version ${version} is not published`);

    const def = JSON.parse(ver.definition_json) as WorkflowDef;
    const guardrails = JSON.parse(ver.guardrails_json) as Guardrails;
    const trigger = def.nodes.find((n) => n.config.kind === 'trigger');
    if (!trigger) throw new InvalidGraph([{ code: 'NO_TRIGGER', message: 'published version has no trigger' }]);

    const runId = newRunId();
    db.prepare(
      `INSERT INTO workflow_runs
         (id, workflow_id, workflow_version, definition_snapshot, guardrails_snapshot, content_hash,
          trigger_kind, trigger_key, status, cursor_node_id, context_json, next_wake_at, deadline_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 0, ?, ?)`,
    ).run(
      runId, wf.id, ver.version, ver.definition_json, ver.guardrails_json, ver.content_hash,
      req.triggerKind, req.triggerKey, trigger.id, JSON.stringify(EMPTY_RUN_CONTEXT),
      now + guardrails.maxRunMinutes * 60_000, now,
    );
    appendEvent(db, {
      runId, type: 'RUN_CREATED',
      payload: { workflowId: wf.id, version: ver.version, contentHash: ver.content_hash, triggerKind: req.triggerKind, triggerKey: req.triggerKey },
      now,
    });
    return { runId, deduplicated: false };
  });
}

export function getRun(db: DB, runId: string): RunRow | undefined {
  return db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(runId) as RunRow | undefined;
}

// ---------------------------------------------------------------------------
// §7.1 Claim + heartbeat
// ---------------------------------------------------------------------------

/**
 * Oldest claimable run first: status IN (PENDING, RUNNING, WAITING), next_wake_at <= now, lease free or expired.
 * lease_epoch+1 in the same tx; LEASE_CLAIMED / LEASE_RECLAIMED.
 */
export function claimRun(db: DB, worker: WorkerIdent, now: number, ttlMs: number): Claim | null {
  return withImmediateTx(db, () => {
    const cand = db
      .prepare(
        `SELECT id, lease_owner, last_worker_id, raid_index FROM workflow_runs
          WHERE status IN ('PENDING','RUNNING','WAITING')
            AND next_wake_at <= ?
            AND (lease_expires_at IS NULL OR lease_expires_at < ?)
          ORDER BY created_at LIMIT 1`,
      )
      .get(now, now) as { id: string; lease_owner: string | null; last_worker_id: string | null; raid_index: number } | undefined;
    if (!cand) return null;

    const epoch = db
      .prepare(
        `UPDATE workflow_runs
            SET lease_owner = ?, lease_epoch = lease_epoch + 1, lease_expires_at = ?, last_worker_id = ?
          WHERE id = ?
          RETURNING lease_epoch`,
      )
      .pluck()
      .get(worker.workerId, now + ttlMs, worker.workerId, cand.id) as number;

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
        ? leaseEvent(claim, 'LEASE_RECLAIMED', { raidIndex: cand.raid_index, payload: { previousOwner: cand.lease_owner, workerId: worker.workerId }, now })
        : leaseEvent(claim, 'LEASE_CLAIMED', { raidIndex: cand.raid_index, payload: { previousWorker: cand.last_worker_id, workerId: worker.workerId }, now }),
    );
    return claim;
  });
}

export type HeartbeatResult = 'OK' | 'FENCED' | 'RELEASED';

/**
 * Extend the lease if we still hold epoch `ctx.epoch`.
 * FENCED: another worker has a newer epoch (LEASE_FENCED is recorded). RELEASED: we released it ourselves.
 */
export function heartbeat(db: DB, ctx: LeaseCtx, now: number, ttlMs: number): HeartbeatResult {
  return withImmediateTx(db, () => {
    db.prepare(`UPDATE workers SET heartbeat_at = ? WHERE id = ?`).run(now, ctx.workerId);
    const changed = db
      .prepare(`UPDATE workflow_runs SET lease_expires_at = ? WHERE id = ? AND lease_owner = ? AND lease_epoch = ?`)
      .run(now + ttlMs, ctx.runId, ctx.workerId, ctx.epoch).changes;
    if (changed === 1) return 'OK';
    const cur = db.prepare(`SELECT lease_epoch FROM workflow_runs WHERE id = ?`).pluck().get(ctx.runId) as number | undefined;
    if (cur === ctx.epoch) return 'RELEASED';
    appendEvent(db, leaseEvent(ctx, 'LEASE_FENCED', { payload: { currentEpoch: cur ?? null }, now }));
    return 'FENCED';
  });
}

/** status RUNNING, wait_reason NULL, started_at if null. RUN_STARTED on the first start, else RUN_RESUMED. */
export function markRunning(db: DB, ctx: LeaseCtx, now: number = Date.now()): RunRow {
  return withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    if (!['PENDING', 'RUNNING', 'WAITING'].includes(run.status)) {
      throw new InvalidTransitionOrFenced(`run ${ctx.runId} is ${run.status}; cannot mark RUNNING`);
    }
    db.prepare(
      `UPDATE workflow_runs SET status = 'RUNNING', wait_reason = NULL, started_at = COALESCE(started_at, ?) WHERE id = ?`,
    ).run(now, ctx.runId);
    appendEvent(db, leaseEvent(ctx, run.started_at === null ? 'RUN_STARTED' : 'RUN_RESUMED', {
      raidIndex: run.raid_index, payload: { fromStatus: run.status }, now,
    }));
    return getRun(db, ctx.runId)!;
  });
}

/** pause_requested: 0 = none, 1 = pause at the next step boundary, 2 = cancel at the next step boundary (§8.2). */
export function pauseRequested(db: DB, runId: string): boolean {
  return ((db.prepare(`SELECT pause_requested FROM workflow_runs WHERE id = ?`).pluck().get(runId) as number | undefined) ?? 0) >= 1;
}

// ---------------------------------------------------------------------------
// Raids (tx-internal helpers + reads)
// ---------------------------------------------------------------------------

/** §7.3 rule 5: create the raid row as IN_PROGRESS with RAID_STARTED if it does not exist. Tx-internal. */
function ensureRaid(db: DB, ctx: LeaseCtx, raidIndex: number, now: number): void {
  const info = db
    .prepare(
      `INSERT INTO raid_iterations (run_id, raid_index, status, started_at) VALUES (?, ?, 'IN_PROGRESS', ?)
       ON CONFLICT (run_id, raid_index) DO NOTHING`,
    )
    .run(ctx.runId, raidIndex, now);
  if (info.changes === 1) appendEvent(db, leaseEvent(ctx, 'RAID_STARTED', { raidIndex, payload: { raidIndex }, now }));
}

/** §7.3 rule 6: raidDelta is ADDED to the raid row. Tx-internal. */
function addRaidDelta(db: DB, runId: string, raidIndex: number, d: RaidDelta): void {
  db.prepare(
    `UPDATE raid_iterations SET
        searches = searches + ?, skips = skips + ?, loot_gold = loot_gold + ?, loot_elixir = loot_elixir + ?,
        loot_dark = loot_dark + ?, trophies_delta = trophies_delta + ?, stars = stars + ?,
        walls_upgraded = walls_upgraded + ?, gems_spent = gems_spent + ?
      WHERE run_id = ? AND raid_index = ?`,
  ).run(
    d.searches ?? 0, d.skips ?? 0, d.lootGold ?? 0, d.lootElixir ?? 0, d.lootDark ?? 0, d.trophiesDelta ?? 0,
    d.stars ?? 0, d.wallsUpgraded ?? 0, d.gemsSpent ?? 0, runId, raidIndex,
  );
}

export function getRaids(db: DB, runId: string): RaidIterationRow[] {
  return db.prepare(`SELECT * FROM raid_iterations WHERE run_id = ? ORDER BY raid_index`).all(runId) as RaidIterationRow[];
}

/** raid_iterations COMPLETED, ascending. */
export function completedRaids(db: DB, runId: string): number[] {
  return db
    .prepare(`SELECT raid_index FROM raid_iterations WHERE run_id = ? AND status = 'COMPLETED' ORDER BY raid_index`)
    .pluck()
    .all(runId) as number[];
}

// ---------------------------------------------------------------------------
// §5.1 Steps
// ---------------------------------------------------------------------------

export function getStep(db: DB, runId: string, raidIndex: number, searchAttempt: number, nodeId: string): StepRow | undefined {
  return db
    .prepare(`SELECT * FROM step_executions WHERE run_id = ? AND raid_index = ? AND search_attempt = ? AND node_id = ?`)
    .get(runId, raidIndex, searchAttempt, nodeId) as StepRow | undefined;
}

export function getStepById(db: DB, stepId: string): StepRow | undefined {
  return db.prepare(`SELECT * FROM step_executions WHERE id = ?`).get(stepId) as StepRow | undefined;
}

export function getRunSteps(db: DB, runId: string): StepRow[] {
  return db.prepare(`SELECT * FROM step_executions WHERE run_id = ? ORDER BY started_at, rowid`).all(runId) as StepRow[];
}

export interface StartStepInput {
  node: { id: string; kind: NodeKind; label: string };
  raidIndex: number;
  searchAttempt: number;
  /** The row existed but was not COMPLETED (crash / retry): emit STEP_RECOVERING first. */
  recovering?: boolean;
  /** Re-run of a RUNNING step after a network interruption (§7.7): the attempt is not incremented. */
  sameAttempt?: boolean;
  maxAttempts?: number;
}

/**
 * ONE tx: insert or update the step row as RUNNING with attempt+1 (keeping output_json and intents),
 * create the raid row if needed, and append STEP_STARTED (after STEP_RECOVERING when recovering).
 */
export function startStep(db: DB, ctx: LeaseCtx, s: StartStepInput, now: number = Date.now()): StepRow {
  return withImmediateTx(db, () => {
    assertLease(db, ctx);
    ensureRaid(db, ctx, s.raidIndex, now);
    const key = stepKeyOf(ctx.runId, s.raidIndex, s.searchAttempt, s.node.id);
    const prev = getStep(db, ctx.runId, s.raidIndex, s.searchAttempt, s.node.id);
    if (prev?.status === 'COMPLETED') {
      throw new InvalidTransitionOrFenced(`step ${key} is COMPLETED; reuse it instead of starting it again`);
    }
    if (prev) {
      if (s.recovering) {
        appendEvent(db, leaseEvent(ctx, 'STEP_RECOVERING', {
          raidIndex: s.raidIndex, nodeId: s.node.id,
          payload: { stepKey: key, previousAttempt: prev.attempt, previousStatus: prev.status, previousEpoch: prev.lease_epoch }, now,
        }));
      }
      db.prepare(
        `UPDATE step_executions
            SET status = 'RUNNING', attempt = attempt + ?, worker_pid = ?, lease_epoch = ?, completed_at = NULL
          WHERE id = ?`,
      ).run(s.sameAttempt && prev.status === 'RUNNING' ? 0 : 1, ctx.pid, ctx.epoch, prev.id);
    } else {
      db.prepare(
        `INSERT INTO step_executions
           (id, run_id, raid_index, search_attempt, node_id, node_kind, label, step_key, status, attempt, max_attempts,
            worker_pid, lease_epoch, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RUNNING', 1, ?, ?, ?, ?)`,
      ).run(
        newStepId(), ctx.runId, s.raidIndex, s.searchAttempt, s.node.id, s.node.kind, s.node.label, key,
        s.maxAttempts ?? 4, ctx.pid, ctx.epoch, now,
      );
    }
    const row = getStep(db, ctx.runId, s.raidIndex, s.searchAttempt, s.node.id)!;
    appendEvent(db, leaseEvent(ctx, 'STEP_STARTED', {
      raidIndex: s.raidIndex, nodeId: s.node.id,
      payload: { stepKey: key, attempt: row.attempt, kind: s.node.kind, label: s.node.label, searchAttempt: s.searchAttempt }, now,
    }));
    return row;
  });
}

/** COMPLETED step seen at the cursor (checkpoint memoization): reused_count+1, STEP_REUSED. */
export function markStepReused(db: DB, ctx: LeaseCtx, stepId: string, now: number = Date.now()): StepRow {
  return withImmediateTx(db, () => {
    assertLease(db, ctx);
    const changed = db
      .prepare(`UPDATE step_executions SET reused_count = reused_count + 1 WHERE id = ? AND run_id = ? AND status = 'COMPLETED'`)
      .run(stepId, ctx.runId).changes;
    if (changed !== 1) throw new InvalidTransitionOrFenced(`step ${stepId} is not a COMPLETED step of run ${ctx.runId}`);
    const row = getStepById(db, stepId)!;
    appendEvent(db, leaseEvent(ctx, 'STEP_REUSED', {
      raidIndex: row.raid_index, nodeId: row.node_id,
      payload: { stepKey: row.step_key, reusedCount: row.reused_count, branchTaken: row.branch_taken }, now,
    }));
    return row;
  });
}

// ---------------------------------------------------------------------------
// §5.1 Intents (one row per irreversible game action, written BEFORE the tap)
// ---------------------------------------------------------------------------

export interface RecordIntentInput {
  step: Pick<StepRow, 'id' | 'step_key' | 'raid_index' | 'node_id'>;
  n: number;
  action: IntentAction;
  target: TapTarget;
  points: { x: number; y: number }[];
}

export function getIntent(db: DB, intentKey: string): IntentRow | undefined {
  return db.prepare(`SELECT * FROM action_intents WHERE intent_key = ?`).get(intentKey) as IntentRow | undefined;
}

export function getRunIntents(db: DB, runId: string): IntentRow[] {
  return db.prepare(`SELECT * FROM action_intents WHERE run_id = ? ORDER BY created_at, rowid`).all(runId) as IntentRow[];
}

/**
 * ONE tx: insert the action_intents row as INTENT and append INTENT_RECORDED.
 * A NOT_APPLIED row with the same key is re-armed for the single same-key re-send (§7.5); an APPLIED or
 * AMBIGUOUS row is never re-armed (InvalidTransitionOrFenced); an INTENT row is returned unchanged.
 */
export function recordIntent(db: DB, ctx: LeaseCtx, i: RecordIntentInput, now: number = Date.now()): IntentRow {
  return withImmediateTx(db, () => {
    assertLease(db, ctx);
    const key = intentKeyOf(i.step.step_key, i.n);
    const prev = getIntent(db, key);
    if (prev) {
      if (prev.status === 'INTENT') return prev;
      if (prev.status !== 'NOT_APPLIED') {
        throw new InvalidTransitionOrFenced(`intent ${key} is ${prev.status}; it cannot be re-sent`);
      }
      db.prepare(
        `UPDATE action_intents SET status = 'INTENT', verdict_source = NULL, resolved_at = NULL, lease_epoch = ?, points_json = ?
          WHERE intent_key = ?`,
      ).run(ctx.epoch, JSON.stringify(i.points), key);
    } else {
      db.prepare(
        `INSERT INTO action_intents
           (intent_key, run_id, step_id, raid_index, action, target, points_json, status, lease_epoch, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'INTENT', ?, ?)`,
      ).run(key, ctx.runId, i.step.id, i.step.raid_index, i.action, i.target, JSON.stringify(i.points), ctx.epoch, now);
    }
    appendEvent(db, leaseEvent(ctx, 'INTENT_RECORDED', {
      raidIndex: i.step.raid_index, nodeId: i.step.node_id,
      payload: { intentKey: key, action: i.action, target: i.target, points: i.points.length, resend: prev !== undefined }, now,
    }));
    return getIntent(db, key)!;
  });
}

export interface ResolveIntentInput {
  status: Exclude<IntentStatus, 'INTENT'>;
  verdictSource: VerdictSource;
  replayed: boolean;
  result: unknown;
  /** Required for LEDGER / SCREEN verdicts (INTENT_RECONCILED payload). */
  screen?: ScreenId;
}

/**
 * ONE tx: INTENT → APPLIED / NOT_APPLIED / AMBIGUOUS and append the event:
 * RESPONSE (the tap answer said applied/replayed) → INTENT_APPLIED; it is ONLY used for APPLIED, so the
 * timeline and I3 stay unambiguous. LEDGER / SCREEN (reconcile, §7.5) → INTENT_RECONCILED with the verdict.
 * Plus INTENT_REPLAYED_BY_GAME when the game answered replayed:true.
 */
export function resolveIntent(db: DB, ctx: LeaseCtx, intentKey: string, r: ResolveIntentInput, now: number = Date.now()): IntentRow {
  if (r.verdictSource === 'RESPONSE' && r.status !== 'APPLIED') {
    throw new Error(`resolveIntent: a RESPONSE verdict must be APPLIED; ${r.status} must be decided by reconcile (LEDGER/SCREEN)`);
  }
  return withImmediateTx(db, () => {
    assertLease(db, ctx);
    const prev = getIntent(db, intentKey);
    if (!prev || prev.run_id !== ctx.runId) throw new InvalidTransitionOrFenced(`intent ${intentKey} not found in run ${ctx.runId}`);
    if (prev.status !== 'INTENT') throw new InvalidTransitionOrFenced(`intent ${intentKey} is ${prev.status}, not INTENT`);
    db.prepare(
      `UPDATE action_intents
          SET status = ?, verdict_source = ?, replayed = MAX(replayed, ?), result_json = ?, resolved_at = ?
        WHERE intent_key = ?`,
    ).run(r.status, r.verdictSource, r.replayed ? 1 : 0, r.result === undefined ? null : JSON.stringify(r.result), now, intentKey);
    const step = getStepById(db, prev.step_id);
    const where = { raidIndex: prev.raid_index, nodeId: step?.node_id ?? null, now };
    if (r.verdictSource === 'RESPONSE') {
      appendEvent(db, leaseEvent(ctx, 'INTENT_APPLIED', {
        ...where, payload: { intentKey, action: prev.action, source: 'RESPONSE' },
      }));
    } else {
      if (!r.screen) throw new Error(`resolveIntent: a ${r.verdictSource} verdict needs the live screen`);
      appendEvent(db, leaseEvent(ctx, 'INTENT_RECONCILED', {
        ...where, payload: { intentKey, verdict: r.status, source: r.verdictSource, screen: r.screen },
      }));
    }
    if (r.replayed) {
      appendEvent(db, leaseEvent(ctx, 'INTENT_REPLAYED_BY_GAME', { ...where, payload: { intentKey, action: prev.action } }));
    }
    return getIntent(db, intentKey)!;
  });
}

// ---------------------------------------------------------------------------
// §5.1 commitStep: the core atomic checkpoint
// ---------------------------------------------------------------------------

/** What a node handler produced (§7.2 NodeResult, minus engine-only fields), plus alerts to enqueue. */
export interface CommitResult {
  branch: string;
  output: unknown;
  guardrails: GuardrailDecision[];
  obsBefore?: Observation;
  obsAfter?: Observation;
  frameBefore?: string;
  frameAfter?: string;
  sandbox?: SandboxResult;
  reconcile?: ReconcileRecord[];
  raidDelta?: RaidDelta;
  wait?: { untilMs: number; reason: 'DELAY' };
  alerts?: AlertSpec[];
}

/** The cursor after this step (§7.3 resolveNext). `completedRaid` = the raid that a `loop` just finished. */
export interface CommitNext {
  nodeId: string | null;
  raidIndex: number;
  searchAttempt: number;
  consecutiveSkips: number;
  context: RunContext;
  completedRaid?: number;
}

/**
 * ONE tx (§5.1): set the step COMPLETED with output, branch, observations, frames, guardrails and sandbox data;
 * advance the run cursor (cursor_node_id, raid_index, search_attempt, consecutive_skips, context_json);
 * upsert raid_iterations; append events; insert webhook_deliveries rows for alerts.
 *
 * With `r.wait`, the step stays RUNNING (output saved), the run goes WAITING / DELAY until `untilMs`, and the
 * lease is released; the cursor does not move.
 */
export function commitStep(
  db: DB,
  ctx: LeaseCtx,
  step: Pick<StepRow, 'id'>,
  r: CommitResult,
  next: CommitNext,
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    const cur = getStepById(db, step.id);
    if (!cur || cur.run_id !== ctx.runId) throw new InvalidTransitionOrFenced(`step ${step.id} not found in run ${ctx.runId}`);
    if (cur.status !== 'RUNNING') throw new InvalidTransitionOrFenced(`step ${cur.step_key} is ${cur.status}, not RUNNING`);
    const at = { raidIndex: cur.raid_index, nodeId: cur.node_id, now };
    const wfName = workflowName(db, run.workflow_id);

    if (r.wait) {
      db.prepare(`UPDATE step_executions SET output_json = ?, guardrail_json = ? WHERE id = ?`)
        .run(JSON.stringify(r.output ?? null), JSON.stringify(r.guardrails), cur.id);
      db.prepare(
        `UPDATE workflow_runs SET status = 'WAITING', wait_reason = 'DELAY', next_wake_at = ?, ${RELEASE_LEASE} WHERE id = ?`,
      ).run(r.wait.untilMs, ctx.runId);
      appendEvent(db, leaseEvent(ctx, 'RUN_WAITING', { ...at, payload: { reason: r.wait.reason, wakeAt: r.wait.untilMs, stepKey: cur.step_key } }));
      return;
    }

    db.prepare(
      `UPDATE step_executions SET
          status = 'COMPLETED', branch_taken = ?, output_json = ?, obs_before_json = ?, obs_after_json = ?,
          frame_before = ?, frame_after = ?, sandbox_json = ?, guardrail_json = ?,
          reconcile_json = COALESCE(?, reconcile_json), last_error = NULL, error_class = NULL, completed_at = ?
        WHERE id = ?`,
    ).run(
      r.branch,
      JSON.stringify(r.output ?? null),
      r.obsBefore ? JSON.stringify(r.obsBefore) : null,
      r.obsAfter ? JSON.stringify(r.obsAfter) : null,
      r.frameBefore ?? null,
      r.frameAfter ?? null,
      r.sandbox ? JSON.stringify(r.sandbox) : null,
      JSON.stringify(r.guardrails),
      r.reconcile ? JSON.stringify(r.reconcile) : null,
      now,
      cur.id,
    );

    ensureRaid(db, ctx, cur.raid_index, now);
    if (r.raidDelta) addRaidDelta(db, ctx.runId, cur.raid_index, r.raidDelta);

    if (r.sandbox) {
      // §7.8 fail-closed: every evaluation is recorded, errors included
      appendEvent(db, leaseEvent(ctx, 'SANDBOX_EVALUATED', {
        ...at, payload: { stepKey: cur.step_key, ok: r.sandbox.ok, verdict: r.sandbox.verdict, reason: r.sandbox.reason,
          durationMs: r.sandbox.durationMs, errorClass: r.sandbox.error?.class ?? null },
      }));
    }
    if (r.branch !== 'out') {
      appendEvent(db, leaseEvent(ctx, 'BRANCH_TAKEN', { ...at, payload: { stepKey: cur.step_key, branch: r.branch, next: next.nodeId } }));
    }
    const completedEventId = appendEvent(db, leaseEvent(ctx, 'STEP_COMPLETED', {
      ...at, payload: { stepKey: cur.step_key, attempt: cur.attempt, branch: r.branch, next: next.nodeId },
    }));

    if (next.completedRaid !== undefined) {
      const raid = next.completedRaid;
      ensureRaid(db, ctx, raid, now);
      db.prepare(
        `UPDATE raid_iterations SET status = 'COMPLETED', completed_at = ? WHERE run_id = ? AND raid_index = ? AND status = 'IN_PROGRESS'`,
      ).run(now, ctx.runId, raid);
      const row = db.prepare(`SELECT * FROM raid_iterations WHERE run_id = ? AND raid_index = ?`).get(ctx.runId, raid) as RaidIterationRow;
      const raidEventId = appendEvent(db, leaseEvent(ctx, 'RAID_COMPLETED', {
        raidIndex: raid, nodeId: cur.node_id, now,
        payload: {
          raidIndex: raid, lootGold: row.loot_gold, lootElixir: row.loot_elixir, lootDark: row.loot_dark,
          trophiesDelta: row.trophies_delta, stars: row.stars, wallsUpgraded: row.walls_upgraded, recovered: row.recovered === 1,
        },
      }));
      enqueueAlert(db, {
        kind: 'RAID_COMPLETED', eventId: raidEventId, runId: ctx.runId, workflowName: wfName,
        title: `Raid ${raid} complete`,
        description: `${row.stars}★ · +${row.loot_gold} gold · +${row.loot_elixir} elixir · +${row.loot_dark} dark`,
        fields: [
          { name: 'Trophies', value: String(row.trophies_delta), inline: true },
          { name: 'Walls', value: String(row.walls_upgraded), inline: true },
          { name: 'Recovered', value: row.recovered === 1 ? 'yes' : 'no', inline: true },
        ],
      }, ctx, now);
    }

    for (const a of r.alerts ?? []) {
      enqueueAlert(db, { ...a, eventId: completedEventId, runId: ctx.runId, workflowName: wfName }, ctx, now);
    }

    db.prepare(
      `UPDATE workflow_runs SET cursor_node_id = ?, raid_index = ?, search_attempt = ?, consecutive_skips = ?, context_json = ?
        WHERE id = ?`,
    ).run(next.nodeId, next.raidIndex, next.searchAttempt, next.consecutiveSkips, JSON.stringify(next.context), ctx.runId);
  });
}

/** Move the cursor without completing a step (e.g. RECOVERY_RESEARCH, §7.5). ONE tx with its event. */
export function moveCursor(
  db: DB,
  ctx: LeaseCtx,
  cur: { nodeId: string | null; raidIndex: number; searchAttempt: number; consecutiveSkips?: number },
  eventType: EventType,
  payload: Record<string, unknown> = {},
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    db.prepare(`UPDATE workflow_runs SET cursor_node_id = ?, raid_index = ?, search_attempt = ?, consecutive_skips = ? WHERE id = ?`)
      .run(cur.nodeId, cur.raidIndex, cur.searchAttempt, cur.consecutiveSkips ?? run.consecutive_skips, ctx.runId);
    appendEvent(db, leaseEvent(ctx, eventType, { raidIndex: cur.raidIndex, nodeId: cur.nodeId, payload, now }));
  });
}

/** Append one event under the lease fence (executor facts: TAP_SENT, SCREEN_OBSERVED, GUARDRAIL_BLOCKED, …). */
export function appendLeaseEvent(
  db: DB,
  ctx: LeaseCtx,
  e: Omit<EventInput, 'runId' | 'workerPid' | 'epoch'>,
  alert?: AlertSpec,
): number {
  return withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    const now = e.now ?? Date.now();
    const id = appendEvent(db, leaseEvent(ctx, e.type, { ...e, now }));
    if (alert) enqueueAlert(db, { ...alert, eventId: id, runId: ctx.runId, workflowName: workflowName(db, run.workflow_id) }, ctx, now);
    return id;
  });
}

/**
 * Circuit breaker OPEN (§7.7): BREAKER_OPENED; a RUNNING run becomes WAITING / NETWORK with RUN_WAITING.
 * The lease is kept (the worker keeps heartbeating), so no other worker claims the run.
 */
export function breakerOpened(db: DB, ctx: LeaseCtx, info: { failures: number; lastError: string }, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    appendEvent(db, leaseEvent(ctx, 'BREAKER_OPENED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: info, now }));
    if (run.status === 'RUNNING') {
      db.prepare(`UPDATE workflow_runs SET status = 'WAITING', wait_reason = 'NETWORK' WHERE id = ?`).run(ctx.runId);
      appendEvent(db, leaseEvent(ctx, 'RUN_WAITING', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: { reason: 'NETWORK' }, now }));
    }
  });
}

/** Circuit breaker CLOSED again: BREAKER_CLOSED; WAITING / NETWORK → RUNNING with RUN_RESUMED. */
export function breakerClosed(db: DB, ctx: LeaseCtx, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    appendEvent(db, leaseEvent(ctx, 'BREAKER_CLOSED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: {}, now }));
    if (run.status === 'WAITING' && run.wait_reason === 'NETWORK') {
      db.prepare(`UPDATE workflow_runs SET status = 'RUNNING', wait_reason = NULL WHERE id = ?`).run(ctx.runId);
      appendEvent(db, leaseEvent(ctx, 'RUN_RESUMED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: { fromStatus: 'WAITING', reason: 'NETWORK' }, now }));
    }
  });
}

/** Facts gathered while a step ran, persisted on its failure paths too. */
export interface StepFacts {
  guardrails?: GuardrailDecision[];
  reconcile?: ReconcileRecord[];
}

function saveFacts(db: DB, stepId: string, f: StepFacts): void {
  if (f.guardrails) db.prepare(`UPDATE step_executions SET guardrail_json = ? WHERE id = ?`).run(JSON.stringify(f.guardrails), stepId);
  if (f.reconcile) db.prepare(`UPDATE step_executions SET reconcile_json = ? WHERE id = ?`).run(JSON.stringify(f.reconcile), stepId);
}

function stepInRun(db: DB, ctx: LeaseCtx, stepId: string): StepRow {
  const s = getStepById(db, stepId);
  if (!s || s.run_id !== ctx.runId) throw new InvalidTransitionOrFenced(`step ${stepId} not found in run ${ctx.runId}`);
  return s;
}

/** Pause at a step boundary: PAUSED, pause_requested=0, lease released, RUN_PAUSED. */
export function pauseRun(db: DB, ctx: LeaseCtx, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    if (run.pause_requested === 2) {
      db.prepare(`UPDATE workflow_runs SET status = 'CANCELLED', pause_requested = 0, wait_reason = NULL, completed_at = ?, ${RELEASE_LEASE} WHERE id = ?`)
        .run(now, ctx.runId);
      appendEvent(db, leaseEvent(ctx, 'RUN_CANCELLED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: { atBoundary: true }, now }));
      return;
    }
    db.prepare(`UPDATE workflow_runs SET status = 'PAUSED', pause_requested = 0, wait_reason = NULL, ${RELEASE_LEASE} WHERE id = ?`).run(ctx.runId);
    appendEvent(db, leaseEvent(ctx, 'RUN_PAUSED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: {}, now }));
  });
}

/**
 * Guardrail stop (§7.4, §7.11): the step (if any) BLOCKED, the current raid ABORTED, run ABORTED_GUARDRAIL,
 * lease released; GUARDRAIL_ABORTED + RUN_ABORTED_GUARDRAIL (+ STEP_BLOCKED) and a GUARDRAIL_TRIGGERED alert.
 */
export function abortGuardrail(
  db: DB,
  ctx: LeaseCtx,
  a: { rule: GuardrailDecision['rule']; detail: string; stepId?: string } & StepFacts,
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    let nodeId: string | null = run.cursor_node_id;
    if (a.stepId) {
      const s = stepInRun(db, ctx, a.stepId);
      nodeId = s.node_id;
      saveFacts(db, s.id, a);
      db.prepare(`UPDATE step_executions SET status = 'BLOCKED', error_class = 'GUARDRAIL', last_error = ?, completed_at = ? WHERE id = ?`)
        .run(`${a.rule}: ${a.detail}`, now, s.id);
      appendEvent(db, leaseEvent(ctx, 'STEP_BLOCKED', { raidIndex: s.raid_index, nodeId, payload: { stepKey: s.step_key, rule: a.rule, detail: a.detail }, now }));
    }
    db.prepare(`UPDATE raid_iterations SET status = 'ABORTED', completed_at = ? WHERE run_id = ? AND raid_index = ? AND status = 'IN_PROGRESS'`)
      .run(now, ctx.runId, run.raid_index);
    db.prepare(
      `UPDATE workflow_runs SET status = 'ABORTED_GUARDRAIL', error_message = ?, completed_at = ?, wait_reason = NULL, ${RELEASE_LEASE} WHERE id = ?`,
    ).run(`${a.rule}: ${a.detail}`, now, ctx.runId);
    appendEvent(db, leaseEvent(ctx, 'GUARDRAIL_ABORTED', { raidIndex: run.raid_index, nodeId, payload: { rule: a.rule, detail: a.detail }, now }));
    const eventId = appendEvent(db, leaseEvent(ctx, 'RUN_ABORTED_GUARDRAIL', { raidIndex: run.raid_index, nodeId, payload: { rule: a.rule, detail: a.detail }, now }));
    enqueueAlert(db, {
      kind: 'GUARDRAIL_TRIGGERED', eventId, runId: ctx.runId, workflowName: workflowName(db, run.workflow_id),
      title: `Guardrail stopped the run: ${a.rule}`, description: a.detail,
      fields: [{ name: 'Raid', value: String(run.raid_index), inline: true }],
    }, ctx, now);
  });
}

/** GAME_STATE (or transient) error with attempts left: step RETRYING, run sleeps until now+delay, lease released. */
export function scheduleStepRetry(
  db: DB,
  ctx: LeaseCtx,
  stepId: string,
  info: { error: string; errorClass: ErrorClass; delayMs: number } & StepFacts,
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    assertLease(db, ctx);
    const s = stepInRun(db, ctx, stepId);
    if (s.status !== 'RUNNING') throw new InvalidTransitionOrFenced(`step ${s.step_key} is ${s.status}, not RUNNING`);
    saveFacts(db, s.id, info);
    db.prepare(`UPDATE step_executions SET status = 'RETRYING', last_error = ?, error_class = ? WHERE id = ?`).run(info.error, info.errorClass, s.id);
    db.prepare(`UPDATE workflow_runs SET next_wake_at = ?, ${RELEASE_LEASE} WHERE id = ?`).run(now + info.delayMs, ctx.runId);
    appendEvent(db, leaseEvent(ctx, 'STEP_RETRY_SCHEDULED', {
      raidIndex: s.raid_index, nodeId: s.node_id, now,
      payload: { stepKey: s.step_key, attempt: s.attempt, maxAttempts: s.max_attempts, delayMs: info.delayMs, wakeAt: now + info.delayMs, error: info.error, errorClass: info.errorClass },
    }));
  });
}

/** PERMANENT error: step FAILED, run FAILED, lease released; STEP_FAILED + RUN_FAILED + alert. */
export function failStep(
  db: DB,
  ctx: LeaseCtx,
  stepId: string,
  info: { error: string; errorClass: ErrorClass } & StepFacts,
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    const s = stepInRun(db, ctx, stepId);
    saveFacts(db, s.id, info);
    db.prepare(`UPDATE step_executions SET status = 'FAILED', last_error = ?, error_class = ?, completed_at = ? WHERE id = ?`)
      .run(info.error, info.errorClass, now, s.id);
    const message = `${s.label}: ${info.errorClass}: ${info.error}`;
    db.prepare(`UPDATE workflow_runs SET status = 'FAILED', error_message = ?, completed_at = ?, wait_reason = NULL, ${RELEASE_LEASE} WHERE id = ?`)
      .run(message, now, ctx.runId);
    const at = { raidIndex: s.raid_index, nodeId: s.node_id, now };
    appendEvent(db, leaseEvent(ctx, 'STEP_FAILED', { ...at, payload: { stepKey: s.step_key, error: info.error, errorClass: info.errorClass, attempt: s.attempt } }));
    const eventId = appendEvent(db, leaseEvent(ctx, 'RUN_FAILED', { ...at, payload: { error: message } }));
    enqueueAlert(db, {
      kind: 'RUN_FAILED', eventId, runId: ctx.runId, workflowName: workflowName(db, run.workflow_id),
      title: 'Run failed', description: message, fields: [{ name: 'Step', value: s.step_key }],
    }, ctx, now);
  });
}

/** UNCERTAIN (reconcile AMBIGUOUS) or GAME_STATE retries exhausted: step + run NEEDS_ATTENTION, lease released, alert. */
export function markStepNeedsAttention(
  db: DB,
  ctx: LeaseCtx,
  stepId: string,
  info: { error: string; errorClass: ErrorClass } & StepFacts,
  now: number = Date.now(),
): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    const s = stepInRun(db, ctx, stepId);
    saveFacts(db, s.id, info);
    db.prepare(`UPDATE step_executions SET status = 'NEEDS_ATTENTION', last_error = ?, error_class = ? WHERE id = ?`)
      .run(info.error, info.errorClass, s.id);
    const message = `${s.label}: ${info.error}`;
    db.prepare(`UPDATE workflow_runs SET status = 'NEEDS_ATTENTION', error_message = ?, wait_reason = NULL, ${RELEASE_LEASE} WHERE id = ?`)
      .run(message, ctx.runId);
    const at = { raidIndex: s.raid_index, nodeId: s.node_id, now };
    appendEvent(db, leaseEvent(ctx, 'STEP_NEEDS_ATTENTION', { ...at, payload: { stepKey: s.step_key, error: info.error, errorClass: info.errorClass } }));
    const eventId = appendEvent(db, leaseEvent(ctx, 'RUN_NEEDS_ATTENTION', { ...at, payload: { error: message } }));
    enqueueAlert(db, {
      kind: 'RUN_NEEDS_ATTENTION', eventId, runId: ctx.runId, workflowName: workflowName(db, run.workflow_id),
      title: 'Run needs attention', description: message, fields: [{ name: 'Step', value: s.step_key }],
    }, ctx, now);
  });
}

/** Intents recorded by one step, in creation order. */
export function getStepIntents(db: DB, stepId: string): IntentRow[] {
  return db.prepare(`SELECT * FROM action_intents WHERE step_id = ? ORDER BY created_at, rowid`).all(stepId) as IntentRow[];
}

/** Finalize: run COMPLETED, cursor NULL, lease released; RUN_COMPLETED + its alert in the same tx. */
export function completeRun(db: DB, ctx: LeaseCtx, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    const run = assertLease(db, ctx);
    if (run.status !== 'RUNNING') throw new InvalidTransitionOrFenced(`run ${ctx.runId} is ${run.status}, not RUNNING`);
    db.prepare(
      `UPDATE workflow_runs SET status = 'COMPLETED', cursor_node_id = NULL, wait_reason = NULL, completed_at = ?,
          error_message = NULL, ${RELEASE_LEASE} WHERE id = ?`,
    ).run(now, ctx.runId);
    const raids = completedRaids(db, ctx.runId);
    const eventId = appendEvent(db, leaseEvent(ctx, 'RUN_COMPLETED', { raidIndex: run.raid_index, payload: { raidsCompleted: raids.length }, now }));
    enqueueAlert(db, {
      kind: 'RUN_COMPLETED', eventId, runId: ctx.runId, workflowName: workflowName(db, run.workflow_id),
      title: 'Run complete', description: `${raids.length} raid(s) completed.`,
      fields: [{ name: 'Raids', value: String(raids.length), inline: true }],
    }, ctx, now);
  });
}

// ---------------------------------------------------------------------------
// Events (reads)
// ---------------------------------------------------------------------------

export interface StoredEvent {
  id: number;
  type: EventType;
  runId: string | null;
  raidIndex: number | null;
  nodeId: string | null;
  workerPid: number | null;
  serverPid: number | null;
  epoch: number | null;
  at: number;
  payload: unknown;
}

const toEvent = (r: EventRow): StoredEvent => ({
  id: r.id,
  type: r.event_type,
  runId: r.run_id,
  raidIndex: r.raid_index,
  nodeId: r.node_id,
  workerPid: r.worker_pid,
  serverPid: r.server_pid,
  epoch: r.lease_epoch,
  at: r.created_at,
  payload: JSON.parse(r.payload_json) as unknown,
});

/** Events with id > after, ascending; filtered by run when runId is given. */
export function getEvents(db: DB, q: { runId?: string; after?: number; limit?: number }): StoredEvent[] {
  const after = q.after ?? 0;
  const limit = q.limit ?? 10_000;
  const rows = (
    q.runId !== undefined
      ? db.prepare(`SELECT * FROM execution_events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?`).all(q.runId, after, limit)
      : db.prepare(`SELECT * FROM execution_events WHERE id > ? ORDER BY id LIMIT ?`).all(after, limit)
  ) as EventRow[];
  return rows.map(toEvent);
}

/** Append one event in its own tx (worker / server lifecycle facts that change no other row). */
export function recordEvent(db: DB, e: EventInput): number {
  return withImmediateTx(db, () => appendEvent(db, e));
}

// ---------------------------------------------------------------------------
// Workers, server boots
// ---------------------------------------------------------------------------

export function registerWorker(db: DB, worker: WorkerIdent, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    db.prepare(
      `INSERT INTO workers (id, pid, started_at, heartbeat_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at, heartbeat_at = excluded.heartbeat_at`,
    ).run(worker.workerId, worker.pid, now, now);
    appendEvent(db, { type: 'WORKER_STARTED', workerPid: worker.pid, payload: { workerId: worker.workerId, pid: worker.pid }, now });
  });
}

export function touchWorker(db: DB, workerId: string, now: number = Date.now()): void {
  db.prepare(`UPDATE workers SET heartbeat_at = ? WHERE id = ?`).run(now, workerId);
}

/** Insert a server_boots row and SERVER_BOOTED in one tx; returns the boot id and the boot count. */
export function recordServerBoot(db: DB, pid: number, now: number = Date.now(), recoveredRuns = 0): { bootId: number; bootCount: number } {
  return withImmediateTx(db, () => {
    const bootId = Number(
      db.prepare(`INSERT INTO server_boots (pid, booted_at, recovered_runs) VALUES (?, ?, ?)`).run(pid, now, recoveredRuns).lastInsertRowid,
    );
    const bootCount = db.prepare(`SELECT COUNT(*) FROM server_boots`).pluck().get() as number;
    appendEvent(db, { type: 'SERVER_BOOTED', serverPid: pid, payload: { bootId, bootCount, pid, recoveredRuns }, now });
    return { bootId, bootCount };
  });
}

// ---------------------------------------------------------------------------
// One-shot engine chaos (§5.1 chaos_flags)
// ---------------------------------------------------------------------------

export function addChaosFlag(
  db: DB,
  f: { point: ChaosPoint; raidIndex?: number | null; nodeKind?: NodeKind | null; effect: ChaosEffect },
  now: number = Date.now(),
): number {
  return withImmediateTx(db, () =>
    Number(
      db.prepare(`INSERT INTO chaos_flags (point, raid_index, node_kind, effect, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(f.point, f.raidIndex ?? null, f.nodeKind ?? null, f.effect, now).lastInsertRowid,
    ),
  );
}

export function listChaosFlags(db: DB): ChaosFlagRow[] {
  return db.prepare(`SELECT * FROM chaos_flags ORDER BY id`).all() as ChaosFlagRow[];
}

export function deleteChaosFlag(db: DB, id: number): boolean {
  return withImmediateTx(db, () => db.prepare(`DELETE FROM chaos_flags WHERE id = ?`).run(id).changes === 1);
}

/**
 * Find the oldest flag matching (point, raid or any, node kind or any) and DELETE it in a committed tx
 * before returning it, so the chaos fires at most once even if the process dies right after.
 */
export function takeChaosFlag(db: DB, at: { point: ChaosPoint; raidIndex: number; nodeKind: NodeKind }): ChaosFlagRow | null {
  return withImmediateTx(db, () => {
    const flag = db
      .prepare(
        `SELECT * FROM chaos_flags
          WHERE point = ? AND (raid_index IS NULL OR raid_index = ?) AND (node_kind IS NULL OR node_kind = ?)
          ORDER BY id LIMIT 1`,
      )
      .get(at.point, at.raidIndex, at.nodeKind) as ChaosFlagRow | undefined;
    if (!flag) return null;
    db.prepare(`DELETE FROM chaos_flags WHERE id = ?`).run(flag.id);
    return flag;
  });
}

/** Typed JSON column parse for read models. */
export function parseJson<T>(s: string | null): T | null {
  return s === null ? null : (JSON.parse(s) as T);
}

// ---------------------------------------------------------------------------
// Operator commands (§8.2), API process. Never hold a lease: they only change rows no worker is writing, or set
// pause_requested for the worker to honour at the next step boundary.
// ---------------------------------------------------------------------------

export class RunNotFound extends Error {
  override readonly name = 'RunNotFound';
}
export class InvalidState extends Error {
  override readonly name = 'InvalidState';
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const TERMINAL_STATUSES: readonly RunStatus[] = ['COMPLETED', 'FAILED', 'ABORTED_GUARDRAIL', 'CANCELLED'];

function runOrThrow(db: DB, runId: string): RunRow {
  const run = getRun(db, runId);
  if (!run) throw new RunNotFound(`run "${runId}" not found`);
  return run;
}

/** Pause: pause_requested = 1 (the worker pauses at the next step boundary). */
export function requestPause(db: DB, runId: string): RunRow {
  return withImmediateTx(db, () => {
    const run = runOrThrow(db, runId);
    if (!['PENDING', 'RUNNING', 'WAITING'].includes(run.status)) {
      throw new InvalidState('INVALID_STATE', `run ${runId} is ${run.status}; only PENDING/RUNNING/WAITING runs can pause`);
    }
    db.prepare(`UPDATE workflow_runs SET pause_requested = 1 WHERE id = ? AND pause_requested = 0`).run(runId);
    return getRun(db, runId)!;
  });
}

/** Resume: PAUSED → PENDING (claimable now); a not-yet-honoured pause request is withdrawn. */
export function resumeRun(db: DB, runId: string, now: number = Date.now()): RunRow {
  return withImmediateTx(db, () => {
    const run = runOrThrow(db, runId);
    if (run.status === 'PAUSED') {
      db.prepare(`UPDATE workflow_runs SET status = 'PENDING', pause_requested = 0, next_wake_at = 0, ${RELEASE_LEASE} WHERE id = ?`).run(runId);
      appendEvent(db, { runId, type: 'RUN_RESUMED', raidIndex: run.raid_index, payload: { fromStatus: 'PAUSED', by: 'OPERATOR' }, now });
    } else if (run.pause_requested === 1) {
      db.prepare(`UPDATE workflow_runs SET pause_requested = 0 WHERE id = ?`).run(runId);
    } else {
      throw new InvalidState('INVALID_STATE', `run ${runId} is ${run.status}; nothing to resume`);
    }
    return getRun(db, runId)!;
  });
}

/**
 * Cancel: PENDING / PAUSED / WAITING(DELAY) → CANCELLED now. RUNNING and WAITING(NETWORK) hold a live worker lease,
 * so they get pause_requested = 2 and are CANCELLED by the worker at the next step boundary.
 */
export function cancelRun(db: DB, runId: string, now: number = Date.now()): RunRow {
  return withImmediateTx(db, () => {
    const run = runOrThrow(db, runId);
    if (TERMINAL_STATUSES.includes(run.status)) throw new InvalidState('INVALID_STATE', `run ${runId} is already ${run.status}`);
    const live = run.status === 'RUNNING' || (run.status === 'WAITING' && run.wait_reason === 'NETWORK');
    if (live) {
      db.prepare(`UPDATE workflow_runs SET pause_requested = 2 WHERE id = ?`).run(runId);
    } else {
      db.prepare(
        `UPDATE workflow_runs SET status = 'CANCELLED', pause_requested = 0, wait_reason = NULL, completed_at = ?, ${RELEASE_LEASE}
          WHERE id = ?`,
      ).run(now, runId);
      appendEvent(db, { runId, type: 'RUN_CANCELLED', raidIndex: run.raid_index, payload: { fromStatus: run.status }, now });
    }
    return getRun(db, runId)!;
  });
}

/**
 * Resolve a NEEDS_ATTENTION step (§8.2). MARK_APPLIED: its open intents become APPLIED (the replay path reuses them).
 * RETRY_SAME_KEY: its open intents go back to INTENT (re-sent with the same Idempotency-Key; the game dedupes).
 * The run goes back to PENDING; OPERATOR_RESOLVED.
 */
export function resolveStep(db: DB, runId: string, stepId: string, decision: 'MARK_APPLIED' | 'RETRY_SAME_KEY', now: number = Date.now()): RunRow {
  return withImmediateTx(db, () => {
    const run = runOrThrow(db, runId);
    const step = db.prepare(`SELECT * FROM step_executions WHERE id = ? AND run_id = ?`).get(stepId, runId) as StepRow | undefined;
    if (!step) throw new RunNotFound(`step "${stepId}" not found in run ${runId}`);
    if (run.status !== 'NEEDS_ATTENTION' || step.status !== 'NEEDS_ATTENTION') {
      throw new InvalidState('INVALID_STATE', `run ${runId} / step ${stepId} is not NEEDS_ATTENTION`);
    }
    const open = db
      .prepare(`SELECT intent_key FROM action_intents WHERE step_id = ? AND status IN ('INTENT','AMBIGUOUS')`)
      .pluck()
      .all(stepId) as string[];
    if (decision === 'MARK_APPLIED') {
      db.prepare(`UPDATE action_intents SET status = 'APPLIED', resolved_at = ? WHERE step_id = ? AND status IN ('INTENT','AMBIGUOUS')`).run(now, stepId);
    } else {
      db.prepare(`UPDATE action_intents SET status = 'INTENT', verdict_source = NULL, resolved_at = NULL WHERE step_id = ? AND status = 'AMBIGUOUS'`).run(stepId);
    }
    db.prepare(
      `UPDATE workflow_runs SET status = 'PENDING', error_message = NULL, pause_requested = 0, next_wake_at = 0, ${RELEASE_LEASE}
        WHERE id = ?`,
    ).run(runId);
    appendEvent(db, {
      runId, type: 'OPERATOR_RESOLVED', raidIndex: step.raid_index, nodeId: step.node_id,
      payload: { stepId, stepKey: step.step_key, decision, intents: open }, now,
    });
    return getRun(db, runId)!;
  });
}

// ---------------------------------------------------------------------------
// Schedules (§8.1 CRUD; the 1 s tick is A-16's scheduler.ts)
// ---------------------------------------------------------------------------

export interface ScheduleRow {
  id: string;
  workflow_id: string;
  cron_expr: string;
  enabled: 0 | 1;
  next_run_at: number;
  last_fired_at: number | null;
  created_at: number;
}

export function listSchedules(db: DB, workflowId?: string): ScheduleRow[] {
  return (workflowId
    ? db.prepare(`SELECT * FROM schedules WHERE workflow_id = ? ORDER BY created_at`).all(workflowId)
    : db.prepare(`SELECT * FROM schedules ORDER BY created_at`).all()) as ScheduleRow[];
}

export function createSchedule(db: DB, s: { workflowId: string; cronExpr: string; nextRunAt: number }, now: number = Date.now()): ScheduleRow {
  return withImmediateTx(db, () => {
    if (!getWorkflow(db, s.workflowId)) throw new WorkflowNotFound(`workflow "${s.workflowId}" not found`);
    const id = `sch_${nanoid(8)}`;
    db.prepare(`INSERT INTO schedules (id, workflow_id, cron_expr, enabled, next_run_at, created_at) VALUES (?, ?, ?, 1, ?, ?)`)
      .run(id, s.workflowId, s.cronExpr, s.nextRunAt, now);
    return db.prepare(`SELECT * FROM schedules WHERE id = ?`).get(id) as ScheduleRow;
  });
}

/** Enable / disable; re-enabling recomputes next_run_at (passed in by the caller from croner). */
export function setScheduleEnabled(db: DB, id: string, enabled: boolean, nextRunAt?: number): ScheduleRow | undefined {
  return withImmediateTx(db, () => {
    const changed = db
      .prepare(`UPDATE schedules SET enabled = ?, next_run_at = COALESCE(?, next_run_at) WHERE id = ?`)
      .run(enabled ? 1 : 0, nextRunAt ?? null, id).changes;
    return changed ? (db.prepare(`SELECT * FROM schedules WHERE id = ?`).get(id) as ScheduleRow) : undefined;
  });
}

export interface ScheduleFire {
  scheduleId: string;
  workflowId: string;
  triggerKey: string;
  runId: string | null;
  deduplicated: boolean;
  skipped: 'NOT_PUBLISHED' | null;
  nextRunAt: number | null;
}

/**
 * §8.1 scheduler tick, ONE BEGIN IMMEDIATE tx: every enabled schedule with next_run_at <= now creates a SCHEDULE run
 * (trigger_key = schedule:<id>:<next_run_at>) against the latest published version, or is skipped if none exists.
 * next_run_at is then recomputed from *now* (so a schedule missed during downtime fires once) and last_fired_at set.
 * `nextRun(expr, now)` must be synchronous (croner); null disables the schedule (it never fires again).
 */
export function fireDueSchedules(db: DB, now: number, nextRun: (cronExpr: string, from: number) => number | null): ScheduleFire[] {
  return withImmediateTx(db, () => {
    const due = db
      .prepare(`SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at, id`)
      .all(now) as ScheduleRow[];
    const out: ScheduleFire[] = [];
    for (const s of due) {
      const triggerKey = `schedule:${s.id}:${s.next_run_at}`;
      const published = db.prepare(`SELECT 1 FROM workflow_versions WHERE workflow_id = ? LIMIT 1`).get(s.workflow_id) !== undefined;
      const created = published ? createRun(db, { workflowId: s.workflow_id, triggerKind: 'SCHEDULE', triggerKey }, now) : null;
      let next: number | null = null;
      try { next = nextRun(s.cron_expr, now); } catch { next = null; }
      db.prepare(`UPDATE schedules SET next_run_at = COALESCE(?, next_run_at), enabled = ?, last_fired_at = COALESCE(?, last_fired_at) WHERE id = ?`)
        .run(next, next === null ? 0 : 1, created ? now : null, s.id);
      out.push({
        scheduleId: s.id, workflowId: s.workflow_id, triggerKey, runId: created?.runId ?? null,
        deduplicated: created?.deduplicated ?? false, skipped: created ? null : 'NOT_PUBLISHED', nextRunAt: next,
      });
    }
    return out;
  });
}

export function deleteSchedule(db: DB, id: string): boolean {
  return withImmediateTx(db, () => db.prepare(`DELETE FROM schedules WHERE id = ?`).run(id).changes === 1);
}

// ---------------------------------------------------------------------------
// Settings, alerts (§8.4)
// ---------------------------------------------------------------------------

export function getSetting<T>(db: DB, key: string): T | null {
  const v = db.prepare(`SELECT value_json FROM settings WHERE key = ?`).pluck().get(key) as string | undefined;
  return v === undefined ? null : (JSON.parse(v) as T);
}

export function putSetting(db: DB, key: string, value: unknown): void {
  withImmediateTx(db, () => {
    if (value === null) db.prepare(`DELETE FROM settings WHERE key = ?`).run(key);
    else db.prepare(`INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`)
      .run(key, JSON.stringify(value));
  });
}

export function listDeliveries(db: DB, limit = 100): WebhookDeliveryRow[] {
  return db.prepare(`SELECT * FROM webhook_deliveries ORDER BY id DESC LIMIT ?`).all(limit) as WebhookDeliveryRow[];
}

/** A TEST alert: its own (system) event + a PENDING delivery, one tx. */
export function enqueueTestAlert(db: DB, now: number = Date.now()): number {
  return withImmediateTx(db, () => {
    const eventId = appendEvent(db, { type: 'WEBHOOK_QUEUED', payload: { test: true }, now });
    return enqueueAlert(db, {
      kind: 'TEST', eventId, runId: null, workflowName: null,
      title: 'RaidLedger test alert', description: 'If you can read this, alerts are wired up.', fields: [],
    }, null, now);
  });
}

/** Deliveries due for a dispatch attempt (§9.8): PENDING/RETRYING with next_retry_at <= now, oldest first. */
export function dueDeliveries(db: DB, now: number, limit = 5): WebhookDeliveryRow[] {
  return db
    .prepare(`SELECT * FROM webhook_deliveries WHERE status IN ('PENDING','RETRYING') AND next_retry_at <= ? ORDER BY id LIMIT ?`)
    .all(now, limit) as WebhookDeliveryRow[];
}

export type DeliveryOutcome =
  | { status: 'DELIVERED'; httpStatus: number }
  | { status: 'RETRYING'; httpStatus: number | null; nextRetryAt: number; error: string }
  | { status: 'FAILED_PERMANENT'; httpStatus: number | null; error: string }
  | { status: 'LOCAL_ONLY' };

/**
 * Record one dispatch result in ONE tx (attempts+1 unless LOCAL_ONLY) and emit WEBHOOK_DELIVERED / WEBHOOK_FAILED.
 * Only rows still PENDING/RETRYING are touched, so a concurrent requeue or demo reset is never overwritten.
 */
export function recordDeliveryOutcome(db: DB, id: number, o: DeliveryOutcome, now: number = Date.now()): boolean {
  return withImmediateTx(db, () => {
    const row = db.prepare(`SELECT * FROM webhook_deliveries WHERE id = ? AND status IN ('PENDING','RETRYING')`).get(id) as
      | WebhookDeliveryRow | undefined;
    if (!row) return false;
    if (o.status === 'LOCAL_ONLY') {
      db.prepare(`UPDATE webhook_deliveries SET status = 'LOCAL_ONLY' WHERE id = ?`).run(id);
      return true;
    }
    const attempts = row.attempts + 1;
    db.prepare(
      `UPDATE webhook_deliveries SET status = ?, attempts = ?, http_status = ?, next_retry_at = ?, last_error = ?, delivered_at = ?
       WHERE id = ?`,
    ).run(
      o.status, attempts, o.httpStatus, o.status === 'RETRYING' ? o.nextRetryAt : row.next_retry_at,
      o.status === 'DELIVERED' ? null : o.error, o.status === 'DELIVERED' ? now : null, id,
    );
    if (o.status !== 'RETRYING') {
      appendEvent(db, {
        runId: row.run_id, type: o.status === 'DELIVERED' ? 'WEBHOOK_DELIVERED' : 'WEBHOOK_FAILED',
        payload: { deliveryId: id, eventId: row.event_id, kind: row.kind, httpStatus: o.httpStatus, attempts,
                   ...(o.status === 'FAILED_PERMANENT' ? { error: o.error } : {}) },
        now,
      });
    }
    return true;
  });
}

/** LOCAL_ONLY → PENDING (after a webhook URL is configured). Returns the number requeued. */
export function requeueLocalOnly(db: DB): number {
  return withImmediateTx(db, () =>
    db.prepare(`UPDATE webhook_deliveries SET status = 'PENDING', next_retry_at = 0 WHERE status = 'LOCAL_ONLY'`).run().changes,
  );
}

// ---------------------------------------------------------------------------
// Demo reset (§8.3): wipe run history, keep server_boots (boot count), re-seed the template workflows.
// ---------------------------------------------------------------------------

export function activeRunCount(db: DB): number {
  return db.prepare(`SELECT COUNT(*) FROM workflow_runs WHERE status IN ('RUNNING','WAITING')`).pluck().get() as number;
}

export function resetDemo(
  db: DB, templates: { id: string; name: string; definition: WorkflowDef; guardrails: Guardrails }[], now: number = Date.now(),
): string[] {
  const ids = withImmediateTx(db, () => {
    for (const t of ['webhook_deliveries', 'execution_events', 'action_intents', 'step_executions', 'raid_iterations',
      'workflow_runs', 'chaos_flags', 'schedules', 'workflow_versions', 'workflows']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    return templates.map((t) => createWorkflow(db, { id: `wf_${t.id}`, name: t.name, draft: t.definition, guardrails: t.guardrails }, now).id);
  });
  for (const id of ids) {
    try {
      publishWorkflow(db, id, now);
    } catch {
      /* an invalid template stays a draft */
    }
  }
  return ids;
}
