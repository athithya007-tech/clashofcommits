/** §5.1 commitStep (the atomic checkpoint) and the run terminal / wait / breaker transitions. Part of the repo layer (see ../repo.ts). */
import type { ErrorClass, EventType, GuardrailDecision, Observation, RaidDelta, ReconcileRecord, RunContext, SandboxResult } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { type AlertSpec, appendEvent, assertLease, enqueueAlert, type EventInput, type LeaseCtx, leaseEvent, workflowName } from './core';
import { InvalidTransitionOrFenced } from './errors';
import type { IntentRow, RaidIterationRow, StepRow } from './rows';
import { addRaidDelta, completedRaids, ensureRaid, getStepById } from './runs';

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
        `UPDATE workflow_runs SET status = 'WAITING', wait_reason = 'DELAY', next_wake_at = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`,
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
      db.prepare(`UPDATE workflow_runs SET status = 'CANCELLED', pause_requested = 0, wait_reason = NULL, completed_at = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`)
        .run(now, ctx.runId);
      appendEvent(db, leaseEvent(ctx, 'RUN_CANCELLED', { raidIndex: run.raid_index, nodeId: run.cursor_node_id, payload: { atBoundary: true }, now }));
      return;
    }
    db.prepare(`UPDATE workflow_runs SET status = 'PAUSED', pause_requested = 0, wait_reason = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`).run(ctx.runId);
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
      `UPDATE workflow_runs SET status = 'ABORTED_GUARDRAIL', error_message = ?, completed_at = ?, wait_reason = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`,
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
    db.prepare(`UPDATE workflow_runs SET next_wake_at = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`).run(now + info.delayMs, ctx.runId);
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
    db.prepare(`UPDATE workflow_runs SET status = 'FAILED', error_message = ?, completed_at = ?, wait_reason = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`)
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
    db.prepare(`UPDATE workflow_runs SET status = 'NEEDS_ATTENTION', error_message = ?, wait_reason = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`)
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
          error_message = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`,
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
