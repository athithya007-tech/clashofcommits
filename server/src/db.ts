/**
 * engine.db access: PRAGMAs, schema v2 (PRD.md v1.1 §5.1, verbatim), and the only transaction helper.
 * Only the API process and the worker process open this file. The game never does.
 * All writes go through server/src/repo.ts inside withImmediateTx; never `await` inside a transaction.
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type DB = Database.Database;

export const SCHEMA_VERSION = 2;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Runtime data directory: $DATA_DIR, else <repo>/data. */
export function dataDir(): string {
  return process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(REPO_ROOT, 'data');
}

/** `${DATA_DIR}/engine.db` */
export function defaultEngineDbPath(): string {
  return resolve(dataDir(), 'engine.db');
}

// §5.1 — PRAGMAs are applied per connection; they stay exactly as in Round 1.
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
  draft_json      TEXT NOT NULL,
  guardrails_json TEXT NOT NULL,
  latest_version  INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  workflow_id     TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  guardrails_json TEXT NOT NULL,
  content_hash    TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, version)
);

CREATE TABLE IF NOT EXISTS schedules (
  id            TEXT PRIMARY KEY,
  workflow_id   TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  cron_expr     TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  next_run_at   INTEGER NOT NULL,
  last_fired_at INTEGER,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                  TEXT PRIMARY KEY,
  workflow_id         TEXT NOT NULL REFERENCES workflows(id),
  workflow_version    INTEGER NOT NULL,
  definition_snapshot TEXT NOT NULL,
  guardrails_snapshot TEXT NOT NULL,
  content_hash        TEXT NOT NULL,
  trigger_kind        TEXT NOT NULL CHECK (trigger_kind IN ('MANUAL','SCHEDULE','JUDGE')),
  trigger_key         TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN
                        ('PENDING','RUNNING','WAITING','PAUSED','COMPLETED','FAILED',
                         'NEEDS_ATTENTION','ABORTED_GUARDRAIL','CANCELLED')),
  wait_reason         TEXT CHECK (wait_reason IN ('DELAY','NETWORK') OR wait_reason IS NULL),
  cursor_node_id      TEXT,
  raid_index          INTEGER NOT NULL DEFAULT 1,
  search_attempt      INTEGER NOT NULL DEFAULT 0,
  consecutive_skips   INTEGER NOT NULL DEFAULT 0,
  context_json        TEXT NOT NULL DEFAULT '{}',
  lease_owner         TEXT,
  lease_expires_at    INTEGER,
  lease_epoch         INTEGER NOT NULL DEFAULT 0,
  last_worker_id      TEXT,
  next_wake_at        INTEGER NOT NULL DEFAULT 0,
  deadline_at         INTEGER NOT NULL,
  pause_requested     INTEGER NOT NULL DEFAULT 0,
  error_message       TEXT,
  created_at          INTEGER NOT NULL,
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (workflow_id, trigger_key)
);
CREATE INDEX IF NOT EXISTS idx_runs_claim ON workflow_runs(status, next_wake_at, lease_expires_at, created_at);

CREATE TABLE IF NOT EXISTS raid_iterations (
  run_id          TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  raid_index      INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED','ABORTED')),
  searches        INTEGER NOT NULL DEFAULT 0,
  skips           INTEGER NOT NULL DEFAULT 0,
  loot_gold       INTEGER NOT NULL DEFAULT 0,
  loot_elixir     INTEGER NOT NULL DEFAULT 0,
  loot_dark       INTEGER NOT NULL DEFAULT 0,
  trophies_delta  INTEGER NOT NULL DEFAULT 0,
  stars           INTEGER NOT NULL DEFAULT 0,
  walls_upgraded  INTEGER NOT NULL DEFAULT 0,
  gems_spent      INTEGER NOT NULL DEFAULT 0,
  recovered       INTEGER NOT NULL DEFAULT 0,
  started_at      INTEGER NOT NULL,
  completed_at    INTEGER,
  PRIMARY KEY (run_id, raid_index)
);

CREATE TABLE IF NOT EXISTS step_executions (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  raid_index      INTEGER NOT NULL,
  search_attempt  INTEGER NOT NULL,
  node_id         TEXT NOT NULL,
  node_kind       TEXT NOT NULL,
  label           TEXT NOT NULL,
  step_key        TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL CHECK (status IN
                    ('RUNNING','RETRYING','COMPLETED','FAILED','NEEDS_ATTENTION','BLOCKED')),
  attempt         INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 4,
  branch_taken    TEXT,
  output_json     TEXT,
  obs_before_json TEXT,
  obs_after_json  TEXT,
  frame_before    TEXT,
  frame_after     TEXT,
  sandbox_json    TEXT,
  guardrail_json  TEXT NOT NULL DEFAULT '[]',
  reconcile_json  TEXT,
  last_error      TEXT,
  error_class     TEXT CHECK (error_class IN
                    ('TRANSIENT_NETWORK','GAME_STATE','GUARDRAIL','SANDBOX','UNCERTAIN','PERMANENT')
                    OR error_class IS NULL),
  reused_count    INTEGER NOT NULL DEFAULT 0,
  worker_pid      INTEGER,
  lease_epoch     INTEGER,
  started_at      INTEGER NOT NULL,
  completed_at    INTEGER,
  UNIQUE (run_id, raid_index, search_attempt, node_id)
);
CREATE INDEX IF NOT EXISTS idx_steps_run ON step_executions(run_id, started_at);

CREATE TABLE IF NOT EXISTS action_intents (
  intent_key     TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id        TEXT NOT NULL REFERENCES step_executions(id) ON DELETE CASCADE,
  raid_index     INTEGER NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('BATTLE_START','TRAIN','WALL_UPGRADE')),
  target         TEXT NOT NULL,
  points_json    TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('INTENT','APPLIED','NOT_APPLIED','AMBIGUOUS')),
  verdict_source TEXT CHECK (verdict_source IN ('RESPONSE','LEDGER','SCREEN') OR verdict_source IS NULL),
  replayed       INTEGER NOT NULL DEFAULT 0,
  result_json    TEXT,
  lease_epoch    INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  resolved_at    INTEGER
);

CREATE TABLE IF NOT EXISTS execution_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT,
  raid_index   INTEGER,
  node_id      TEXT,
  event_type   TEXT NOT NULL,
  worker_pid   INTEGER,
  server_pid   INTEGER,
  lease_epoch  INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON execution_events(run_id, id);
-- hot lookups: per-run intents (verify/RunDetail), outbox and scheduler ticks (1 s each)
CREATE INDEX IF NOT EXISTS idx_intents_run ON action_intents(run_id, raid_index);
CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      INTEGER NOT NULL,
  run_id        TEXT,
  kind          TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('PENDING','RETRYING','DELIVERED','LOCAL_ONLY','FAILED_PERMANENT')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  http_status   INTEGER,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    INTEGER NOT NULL,
  delivered_at  INTEGER,
  UNIQUE (event_id, kind)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_due ON webhook_deliveries(status, next_retry_at);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY, pid INTEGER NOT NULL, started_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_boots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, booted_at INTEGER NOT NULL,
  recovered_runs INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chaos_flags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  point      TEXT NOT NULL CHECK (point IN ('BEFORE_ACTION','AFTER_ACTION_BEFORE_CHECKPOINT')),
  raid_index INTEGER,
  node_kind  TEXT,
  effect     TEXT NOT NULL CHECK (effect IN ('KILL_WORKER','KILL_SERVER','NETWORK_DOWN_8S_THEN_KILL_WORKER','JUDGE_FULL')),
  created_at INTEGER NOT NULL
);
`;

/**
 * Open (or create) engine.db, apply the PRAGMAs and schema v2. Safe to call repeatedly.
 * Refuses a file whose user_version is neither 0 (new) nor SCHEMA_VERSION: the Round-1 schema is replaced, not migrated.
 */
export function openEngineDb(path: string = defaultEngineDbPath()): DB {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  try {
    for (const p of PRAGMAS) db.pragma(p);
    const mode = String(db.pragma('journal_mode', { simple: true })).toLowerCase();
    if (mode !== 'wal') throw new Error(`engine.db: expected journal_mode=wal, got ${mode}`);
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version !== 0 && version !== SCHEMA_VERSION) {
      throw new Error(`engine.db: schema version ${version} is not ${SCHEMA_VERSION}; run \`npm run reset\``);
    }
    db.exec(ENGINE_SCHEMA_SQL);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/**
 * Run fn inside a BEGIN IMMEDIATE transaction (write lock taken up front); commit on return, roll back on throw.
 * fn must be synchronous: never await / fetch() inside it. better-sqlite3 rejects a promise-returning fn.
 */
export function withImmediateTx<T>(db: DB, fn: () => T): T {
  return db.transaction(fn).immediate();
}
