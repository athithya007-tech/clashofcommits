/** Operator commands (§8.2) and schedules (§8.1). Never hold a lease. Part of the repo layer (see ../repo.ts). */
import { nanoid } from 'nanoid';
import type { RunStatus } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendEvent } from './core';
import { WorkflowNotFound } from './errors';
import type { RunRow, StepRow } from './rows';
import { createRun, getRun, getWorkflow } from './workflows';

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
      db.prepare(`UPDATE workflow_runs SET status = 'PENDING', pause_requested = 0, next_wake_at = 0, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`).run(runId);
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
        `UPDATE workflow_runs SET status = 'CANCELLED', pause_requested = 0, wait_reason = NULL, completed_at = ?, lease_owner = NULL, lease_expires_at = NULL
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
      `UPDATE workflow_runs SET status = 'PENDING', error_message = NULL, pause_requested = 0, next_wake_at = 0, lease_owner = NULL, lease_expires_at = NULL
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
