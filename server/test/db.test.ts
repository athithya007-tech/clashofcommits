import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_WORKFLOW_ID,
  openEngineDb,
  resetEngine,
  seedDefaultWorkflow,
  withImmediateTx,
  type DB,
} from '../src/db';
import { WorkflowDef } from '../../shared/types';

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stepledger-db-'));
  db = openEngineDb(join(dir, 'engine.db'));
  seedDefaultWorkflow(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function insertRun(status: string, trigger = 'ORD-1'): void {
  db.prepare(
    `INSERT INTO workflow_runs (id, workflow_id, workflow_version, definition_snapshot, trigger_key, input_json, status, created_at)
     VALUES (?, ?, 1, '{}', ?, '{}', ?, ?)`,
  ).run(`run-${trigger}`, DEFAULT_WORKFLOW_ID, trigger, status, Date.now());
}

function insertStep(runId: string, status: string): void {
  db.prepare(
    `INSERT INTO step_executions (id, run_id, node_id, step_index, step_type, step_label, status, idempotency_key)
     VALUES (?, ?, 'generate_qr', 1, 'generate_qr', 'Generate QR Pass', ?, ?)`,
  ).run(`${runId}-s`, runId, status, `${runId}:generate_qr`);
}

describe('openEngineDb', () => {
  it('uses WAL with synchronous=FULL and foreign keys on', () => {
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2); // FULL
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('creates every §4.1 table and is idempotent on reopen', () => {
    const names = () =>
      (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map(
        (r) => r.name,
      );
    expect(names()).toEqual(['chaos_flags', 'execution_events', 'step_executions', 'workers', 'workflow_runs', 'workflows']);
    const again = openEngineDb(join(dir, 'engine.db'));
    again.close();
    expect(names()).toHaveLength(6);
  });
});

describe('CHECK constraints', () => {
  it('rejects an unknown run status', () => {
    expect(() => insertRun('EXPLODED')).toThrow(/CHECK constraint failed/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM workflow_runs').get()).toEqual({ n: 0 });
  });

  it('rejects an unknown step status', () => {
    insertRun('PENDING');
    expect(() => insertStep('run-ORD-1', 'DONE')).toThrow(/CHECK constraint failed/);
  });

  it('accepts every legal step status', () => {
    insertRun('PENDING');
    for (const s of ['PENDING', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED', 'NEEDS_ATTENTION']) {
      insertStep('run-ORD-1', s);
      db.prepare('DELETE FROM step_executions').run();
    }
  });

  it('rejects an unknown chaos point and error class', () => {
    expect(() => db.prepare(`INSERT INTO chaos_flags (node_id, point) VALUES ('x', 'BEFORE_EFFECT')`).run()).toThrow(/CHECK/);
    insertRun('PENDING');
    insertStep('run-ORD-1', 'PENDING');
    expect(() => db.prepare(`UPDATE step_executions SET error_class='MAYBE'`).run()).toThrow(/CHECK/);
  });

  it('blocks a duplicate trigger key for the same workflow', () => {
    insertRun('PENDING', 'ORD-901');
    expect(() =>
      db
        .prepare(
          `INSERT INTO workflow_runs (id, workflow_id, workflow_version, definition_snapshot, trigger_key, input_json, status, created_at)
           VALUES ('other', ?, 1, '{}', 'ORD-901', '{}', 'PENDING', 0)`,
        )
        .run(DEFAULT_WORKFLOW_ID),
    ).toThrow(/UNIQUE constraint failed/);
  });
});

describe('withImmediateTx', () => {
  it('rolls back everything when fn throws', () => {
    expect(() =>
      withImmediateTx(db, () => {
        insertRun('PENDING', 'ORD-A');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.prepare('SELECT COUNT(*) AS n FROM workflow_runs').get()).toEqual({ n: 0 });
  });

  it('commits and returns the value', () => {
    const v = withImmediateTx(db, () => {
      insertRun('PENDING', 'ORD-B');
      return 42;
    });
    expect(v).toBe(42);
    expect(db.prepare('SELECT COUNT(*) AS n FROM workflow_runs').get()).toEqual({ n: 1 });
  });
});

describe('seedDefaultWorkflow / resetEngine', () => {
  it('seeds a valid 4-node linear Event Ticket Fulfillment workflow, once', () => {
    expect(seedDefaultWorkflow(db)).toBe(false);
    const row = db.prepare('SELECT * FROM workflows').get() as { id: string; name: string; definition_json: string };
    expect(row.id).toBe(DEFAULT_WORKFLOW_ID);
    expect(row.name).toBe('Event Ticket Fulfillment');
    const def = WorkflowDef.parse(JSON.parse(row.definition_json));
    expect(def.nodes.map((n) => n.type)).toEqual(['receive_order', 'generate_qr', 'send_email', 'update_sheet']);
    expect(def.edges).toHaveLength(3);
    for (const n of def.nodes) {
      expect(n.config.maxAttempts).toBe(5);
      expect(n.config.backoffMs).toBe(1000);
      expect(n.config.providerIdempotent).toBe(n.type !== 'receive_order');
    }
  });

  it('resetEngine wipes runs and reseeds the workflow', () => {
    insertRun('PENDING', 'ORD-C');
    insertStep('run-ORD-C', 'PENDING');
    db.prepare(`INSERT INTO chaos_flags (node_id, point) VALUES ('generate_qr', 'AFTER_EFFECT_BEFORE_CHECKPOINT')`).run();
    db.prepare(`UPDATE workflows SET name='edited'`).run();
    resetEngine(db);
    for (const t of ['workflow_runs', 'step_executions', 'execution_events', 'chaos_flags']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    }
    expect((db.prepare('SELECT name FROM workflows').get() as { name: string }).name).toBe('Event Ticket Fulfillment');
  });
});
