/**
 * engine.db access: PRAGMAs, schema (SPEC.md §4.1, verbatim), transactions, seed and reset.
 * Only the API process and the worker process open this file. The mock never does.
 */
import Database from 'better-sqlite3';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkflowDef } from '../../shared/types';

export type DB = Database.Database;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** engine.db location: $ENGINE_DB, else <repo>/engine.db. */
export function defaultEngineDbPath(): string {
  return process.env.ENGINE_DB ? resolve(process.env.ENGINE_DB) : resolve(REPO_ROOT, 'engine.db');
}

/** mock.db location: $MOCK_DB, else <repo>/mock.db. Only reset scripts touch this path from the engine side. */
export function defaultMockDbPath(): string {
  return process.env.MOCK_DB ? resolve(process.env.MOCK_DB) : resolve(REPO_ROOT, 'mock.db');
}

// §4.1 — PRAGMAs are applied per connection; schema is idempotent (IF NOT EXISTS).
const PRAGMAS = [
  'journal_mode = WAL',
  'synchronous = FULL',
  'busy_timeout = 5000',
  'foreign_keys = ON',
] as const;

export const ENGINE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workflows (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  definition_json TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                  TEXT PRIMARY KEY,
  workflow_id         TEXT NOT NULL REFERENCES workflows(id),
  workflow_version    INTEGER NOT NULL,
  definition_snapshot TEXT NOT NULL,
  trigger_key         TEXT NOT NULL,
  input_json          TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','NEEDS_ATTENTION')),
  lease_owner         TEXT,
  lease_expires_at    INTEGER,
  lease_epoch         INTEGER NOT NULL DEFAULT 0,
  last_worker_id      TEXT,
  next_wake_at        INTEGER NOT NULL DEFAULT 0,
  error_message       TEXT,
  created_at          INTEGER NOT NULL,
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (workflow_id, trigger_key)
);
CREATE INDEX IF NOT EXISTS idx_runs_claim ON workflow_runs(status, next_wake_at, lease_expires_at);

CREATE TABLE IF NOT EXISTS step_executions (
  id                  TEXT PRIMARY KEY,
  run_id              TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id             TEXT NOT NULL,
  step_index          INTEGER NOT NULL,
  step_type           TEXT NOT NULL CHECK (step_type IN ('receive_order','generate_qr','send_email','update_sheet')),
  step_label          TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','RETRYING','COMPLETED','FAILED','NEEDS_ATTENTION')),
  idempotency_key     TEXT NOT NULL UNIQUE,
  provider_idempotent INTEGER NOT NULL DEFAULT 1,
  attempt             INTEGER NOT NULL DEFAULT 0,
  max_attempts        INTEGER NOT NULL DEFAULT 5,
  backoff_ms          INTEGER NOT NULL DEFAULT 1000,
  output_json         TEXT,
  last_error          TEXT,
  error_class         TEXT CHECK (error_class IN ('RETRYABLE','PERMANENT','UNCERTAIN') OR error_class IS NULL),
  dispatched_at       INTEGER,
  deduped_on_retry    INTEGER NOT NULL DEFAULT 0,
  reused_count        INTEGER NOT NULL DEFAULT 0,
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (run_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_steps_run_order ON step_executions(run_id, step_index);

CREATE TABLE IF NOT EXISTS execution_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id      TEXT,
  event_type   TEXT NOT NULL,
  attempt      INTEGER,
  worker_id    TEXT,
  worker_pid   INTEGER,
  lease_epoch  INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON execution_events(run_id, id);

CREATE TABLE IF NOT EXISTS workers (
  id           TEXT PRIMARY KEY,
  pid          INTEGER NOT NULL,
  started_at   INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chaos_flags (
  node_id TEXT PRIMARY KEY,
  point   TEXT NOT NULL CHECK (point IN ('AFTER_EFFECT_BEFORE_CHECKPOINT'))
);
`;

/** Open (or create) engine.db, apply PRAGMAs and the §4.1 schema. Safe to call repeatedly. */
export function openEngineDb(path: string = defaultEngineDbPath()): DB {
  const db = new Database(path);
  for (const p of PRAGMAS) db.pragma(p);
  const mode = db.pragma('journal_mode', { simple: true });
  if (String(mode).toLowerCase() !== 'wal') {
    db.close();
    throw new Error(`engine.db: expected journal_mode=wal, got ${String(mode)}`);
  }
  db.exec(ENGINE_SCHEMA_SQL);
  return db;
}

/**
 * Run fn inside a BEGIN IMMEDIATE transaction (write lock taken up front).
 * fn must be synchronous: never await / fetch() inside it.
 */
export function withImmediateTx<T>(db: DB, fn: () => T): T {
  return db.transaction(fn).immediate();
}

// ---------------------------------------------------------------------------
// Default workflow seed
// ---------------------------------------------------------------------------

export const DEFAULT_WORKFLOW_ID = 'event-ticket-fulfillment';
export const DEFAULT_WORKFLOW_NAME = 'Event Ticket Fulfillment';

export function defaultWorkflowDefinition(): WorkflowDef {
  const keyed = { maxAttempts: 5, backoffMs: 1000, providerIdempotent: true };
  return {
    nodes: [
      { id: 'receive_order', type: 'receive_order', label: 'Receive Order', config: { maxAttempts: 5, backoffMs: 1000, providerIdempotent: false } },
      { id: 'generate_qr', type: 'generate_qr', label: 'Generate QR Pass', config: { ...keyed } },
      { id: 'send_email', type: 'send_email', label: 'Send Email', config: { ...keyed } },
      { id: 'update_sheet', type: 'update_sheet', label: 'Update Sheet', config: { ...keyed } },
    ],
    edges: [
      { source: 'receive_order', target: 'generate_qr' },
      { source: 'generate_qr', target: 'send_email' },
      { source: 'send_email', target: 'update_sheet' },
    ],
  };
}

/** Insert the default workflow if it does not exist. Returns true if a row was inserted. */
export function seedDefaultWorkflow(db: DB, now: number = Date.now()): boolean {
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO workflows (id, name, version, definition_json, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?)`,
    )
    .run(DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME, JSON.stringify(defaultWorkflowDefinition()), now, now);
  return info.changes === 1;
}

/**
 * Wipe runs, steps, events and chaos flags, then restore the default workflow.
 * The workers registry is left alone (a live worker keeps its row).
 */
export function resetEngine(db: DB): void {
  withImmediateTx(db, () => {
    db.exec(`
      DELETE FROM execution_events;
      DELETE FROM step_executions;
      DELETE FROM workflow_runs;
      DELETE FROM chaos_flags;
      DELETE FROM workflows;
    `);
    seedDefaultWorkflow(db);
  });
}
