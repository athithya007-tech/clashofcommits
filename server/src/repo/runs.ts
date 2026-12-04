/** §7.1 claim + heartbeat, raid rows and step rows (start / recover / reuse). Part of the repo layer (see ../repo.ts). */
import { type NodeKind, type RaidDelta } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendEvent, assertLease, type Claim, type LeaseCtx, leaseEvent, newStepId, stepKeyOf, type WorkerIdent } from './core';
import { InvalidTransitionOrFenced } from './errors';
import { type RaidIterationRow, type RunRow, type StepRow } from './rows';
import { getRun } from './workflows';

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
export function ensureRaid(db: DB, ctx: LeaseCtx, raidIndex: number, now: number): void {
  const info = db
    .prepare(
      `INSERT INTO raid_iterations (run_id, raid_index, status, started_at) VALUES (?, ?, 'IN_PROGRESS', ?)
       ON CONFLICT (run_id, raid_index) DO NOTHING`,
    )
    .run(ctx.runId, raidIndex, now);
  if (info.changes === 1) appendEvent(db, leaseEvent(ctx, 'RAID_STARTED', { raidIndex, payload: { raidIndex }, now }));
}

/** §7.3 rule 6: raidDelta is ADDED to the raid row. Tx-internal. */
export function addRaidDelta(db: DB, runId: string, raidIndex: number, d: RaidDelta): void {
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
