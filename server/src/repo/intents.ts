/** §5.1 action intents: one row per irreversible game action, written BEFORE the tap, then resolved. Part of the repo layer (see ../repo.ts). */
import { type IntentAction, type IntentStatus, type ScreenId, type TapTarget, type VerdictSource } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendEvent, assertLease, intentKeyOf, type LeaseCtx, leaseEvent } from './core';
import { InvalidTransitionOrFenced } from './errors';
import { type IntentRow, type StepRow } from './rows';
import { getStepById } from './runs';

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
