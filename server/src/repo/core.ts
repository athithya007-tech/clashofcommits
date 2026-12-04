/** Shared transaction internals: worker identity, lease events, ids/keys, the event log, the alert outbox and fencing. Part of the repo layer (see ../repo.ts). */
import { createHash } from 'node:crypto';
import { nanoid } from 'nanoid';
import { type AlertKind, type EventType, type Guardrails, type WorkflowDef } from '../../../shared/types';
import { type DB } from '../db';
import { InvalidTransitionOrFenced } from './errors';
import { type RunRow } from './rows';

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

export function leaseEvent(ctx: LeaseCtx, type: EventType, extra: Omit<EventInput, 'runId' | 'type'> = {}): EventInput {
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
export function assertLease(db: DB, ctx: LeaseCtx): RunRow {
  assertInTx(db, 'assertLease');
  const run = db
    .prepare(`SELECT * FROM workflow_runs WHERE id = ? AND lease_owner = ? AND lease_epoch = ?`)
    .get(ctx.runId, ctx.workerId, ctx.epoch) as RunRow | undefined;
  if (!run) {
    throw new InvalidTransitionOrFenced(`run ${ctx.runId}: lease ${ctx.workerId}@${ctx.epoch} is stale or not held`);
  }
  return run;
}

export const RELEASE_LEASE = 'lease_owner = NULL, lease_expires_at = NULL';

export function workflowName(db: DB, workflowId: string): string | null {
  return (db.prepare(`SELECT name FROM workflows WHERE id = ?`).pluck().get(workflowId) as string | undefined) ?? null;
}
