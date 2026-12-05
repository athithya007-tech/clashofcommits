/** Settings, alert deliveries (§8.4) and the demo reset (§8.3). Part of the repo layer (see ../repo.ts). */
import type { Guardrails, WorkflowDef } from '../../../shared/types';
import { noteExpectedError } from '../../../shared/errors';
import { withImmediateTx, type DB } from '../db';
import { appendEvent, enqueueAlert } from './core';
import type { WebhookDeliveryRow } from './rows';
import { createWorkflow, publishWorkflow } from './workflows';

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
    db.prepare('DELETE FROM webhook_deliveries').run();
    db.prepare('DELETE FROM execution_events').run();
    db.prepare('DELETE FROM action_intents').run();
    db.prepare('DELETE FROM step_executions').run();
    db.prepare('DELETE FROM raid_iterations').run();
    db.prepare('DELETE FROM workflow_runs').run();
    db.prepare('DELETE FROM chaos_flags').run();
    db.prepare('DELETE FROM schedules').run();
    db.prepare('DELETE FROM workflow_versions').run();
    db.prepare('DELETE FROM workflows').run();
    return templates.map((t) => createWorkflow(db, { id: `wf_${t.id}`, name: t.name, draft: t.definition, guardrails: t.guardrails }, now).id);
  });
  for (const id of ids) {
    try {
      publishWorkflow(db, id, now);
    } catch (err) {
      /* an invalid template stays a draft */
      noteExpectedError('settings:publish-template', err);
    }
  }
  return ids;
}
