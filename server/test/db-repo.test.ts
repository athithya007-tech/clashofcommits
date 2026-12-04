/**
 * A-T-SCHEMA + A-T-FENCE (PRD §5.1, §5.2, §13.1).
 * Schema v2 + PRAGMAs, withImmediateTx atomicity, and lease_epoch write fencing on
 * startStep / recordIntent / resolveIntent / commitStep.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkflowTemplate, type RunContext } from '../../shared/types';
import { SCHEMA_VERSION, openEngineDb, withImmediateTx, type DB } from '../src/db';
import {
  InvalidTransitionOrFenced,
  appendEvent,
  claimRun,
  commitStep,
  completeRun,
  completedRaids,
  contentHash,
  createRun,
  createWorkflow,
  getEvents,
  getIntent,
  getRaids,
  getRun,
  getStep,
  heartbeat,
  intentKeyOf,
  markRunning,
  markStepReused,
  publishWorkflow,
  recordIntent,
  recordServerBoot,
  resolveIntent,
  startStep,
  stepKeyOf,
  takeChaosFlag,
  addChaosFlag,
  type Claim,
  type WorkerIdent,
} from '../src/repo';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T1 = WorkflowTemplate.parse(
  JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')),
);

const W1: WorkerIdent = { workerId: 'worker-1', pid: 1001 };
const W2: WorkerIdent = { workerId: 'worker-2', pid: 1002 };
const TTL = 4000;
const T0 = 1_700_000_000_000;

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a03-'));
  db = openEngineDb(join(dir, 'engine.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function seedRun(): string {
  createWorkflow(db, { id: T1.id, name: T1.name, draft: T1.definition, guardrails: T1.guardrails }, T0);
  publishWorkflow(db, T1.id, T0);
  return createRun(db, { workflowId: T1.id, triggerKind: 'MANUAL', triggerKey: 'manual:1' }, T0).runId;
}

function claimOrThrow(w: WorkerIdent, now: number): Claim {
  const c = claimRun(db, w, now, TTL);
  if (!c) throw new Error('expected a claim');
  return c;
}

const NODE_VERIFY = { id: 'verify', kind: 'verify_army', label: 'Verify Army & Spells' } as const;
const NODE_DEPLOY = { id: 'deploy', kind: 'deploy_pattern', label: 'Deploy: Perimeter Barch' } as const;

function eventTypes(runId: string): string[] {
  return getEvents(db, { runId }).map((e) => e.type);
}

// ---------------------------------------------------------------------------
// A-T-SCHEMA
// ---------------------------------------------------------------------------

describe('A-T-SCHEMA: engine.db schema v2', () => {
  it('applies WAL / synchronous=FULL / busy_timeout=5000 / foreign_keys=ON', () => {
    expect(String(db.pragma('journal_mode', { simple: true })).toLowerCase()).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2); // FULL
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(2);
  });

  it('creates every §5.1 table', () => {
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).pluck().all() as string[]).sort();
    expect(tables).toEqual(
      [
        'action_intents', 'chaos_flags', 'execution_events', 'raid_iterations', 'schedules', 'server_boots',
        'settings', 'step_executions', 'webhook_deliveries', 'workers', 'workflow_runs', 'workflow_versions', 'workflows',
      ].sort(),
    );
  });

  it('workflow_runs has the durable loop cursor and lease columns', () => {
    const cols = (db.prepare(`PRAGMA table_info(workflow_runs)`).all() as { name: string; dflt_value: string | null }[]);
    const byName = new Map(cols.map((c) => [c.name, c.dflt_value]));
    for (const c of ['cursor_node_id', 'raid_index', 'search_attempt', 'consecutive_skips', 'context_json',
      'lease_owner', 'lease_expires_at', 'lease_epoch', 'wait_reason', 'deadline_at', 'pause_requested',
      'guardrails_snapshot', 'content_hash', 'trigger_kind']) {
      expect(byName.has(c), c).toBe(true);
    }
    expect(byName.get('raid_index')).toBe('1');
    expect(byName.get('search_attempt')).toBe('0');
    expect(byName.get('consecutive_skips')).toBe('0');
  });

  it('reopening an existing file is idempotent', () => {
    db.close();
    db = openEngineDb(join(dir, 'engine.db'));
    db.close();
    db = openEngineDb(join(dir, 'engine.db'));
    expect(db.pragma('user_version', { simple: true })).toBe(2);
  });

  it('enforces CHECK constraints and foreign keys', () => {
    expect(() =>
      db.prepare(`INSERT INTO chaos_flags (point, effect, created_at) VALUES ('NOWHERE','KILL_WORKER',1)`).run(),
    ).toThrow(/CHECK/);
    expect(() =>
      db.prepare(
        `INSERT INTO raid_iterations (run_id, raid_index, status, started_at) VALUES ('run_missing', 1, 'IN_PROGRESS', 1)`,
      ).run(),
    ).toThrow(/FOREIGN KEY/);
    const runId = seedRun();
    expect(() => db.prepare(`UPDATE workflow_runs SET status = 'DONE' WHERE id = ?`).run(runId)).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE workflow_runs SET wait_reason = 'NAP' WHERE id = ?`).run(runId)).toThrow(/CHECK/);
  });
});

// ---------------------------------------------------------------------------
// withImmediateTx
// ---------------------------------------------------------------------------

describe('withImmediateTx', () => {
  it('rolls back every write when the function throws', () => {
    const runId = seedRun();
    const before = getEvents(db, { runId }).length;
    expect(() =>
      withImmediateTx(db, () => {
        appendEvent(db, { runId, type: 'RUN_STARTED', now: T0 });
        db.prepare(`UPDATE workflow_runs SET raid_index = 7 WHERE id = ?`).run(runId);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(getEvents(db, { runId })).toHaveLength(before);
    expect(getRun(db, runId)?.raid_index).toBe(1);
  });

  it('refuses an async function (never await inside a transaction)', () => {
    expect(() => withImmediateTx(db, (async () => 1) as unknown as () => number)).toThrow();
  });

  it('appendEvent refuses to run outside a transaction', () => {
    const runId = seedRun();
    expect(() => appendEvent(db, { runId, type: 'RUN_STARTED', now: T0 })).toThrow(/transaction/);
  });
});

// ---------------------------------------------------------------------------
// Workflows, versions, runs
// ---------------------------------------------------------------------------

describe('workflows, versions and runs', () => {
  it('publish freezes an immutable version with a canonical sha256 content hash', () => {
    createWorkflow(db, { id: T1.id, name: T1.name, draft: T1.definition, guardrails: T1.guardrails }, T0);
    const v1 = publishWorkflow(db, T1.id, T0);
    expect(v1.version).toBe(1);
    expect(v1.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(v1.contentHash).toBe(contentHash(T1.definition, T1.guardrails));
    // key order does not change the hash
    const reordered = JSON.parse(JSON.stringify({ guardrails: T1.guardrails, definition: T1.definition })) as typeof T1;
    expect(contentHash(reordered.definition, reordered.guardrails)).toBe(v1.contentHash);
    expect(publishWorkflow(db, T1.id, T0 + 1).version).toBe(2);
  });

  it('createRun snapshots the version, sets the cursor at the trigger and the deadline', () => {
    const runId = seedRun();
    const run = getRun(db, runId)!;
    expect(run.status).toBe('PENDING');
    expect(run.cursor_node_id).toBe('start');
    expect(run.raid_index).toBe(1);
    expect(run.search_attempt).toBe(0);
    expect(run.consecutive_skips).toBe(0);
    expect(run.deadline_at).toBe(T0 + 60 * 60_000);
    expect(JSON.parse(run.guardrails_snapshot)).toEqual(T1.guardrails);
    expect(JSON.parse(run.context_json)).toEqual({ gemsAtStart: null, village: null, army: null, base: null, lastBattle: null });
    expect(eventTypes(runId)).toEqual(['RUN_CREATED']);
  });

  it('dedupes runs by (workflow_id, trigger_key)', () => {
    const runId = seedRun();
    const again = createRun(db, { workflowId: T1.id, triggerKind: 'MANUAL', triggerKey: 'manual:1' }, T0 + 5);
    expect(again).toEqual({ runId, deduplicated: true });
    expect(eventTypes(runId)).toEqual(['RUN_CREATED', 'RUN_DEDUPLICATED']);
  });

  it('refuses to create a run for an unpublished workflow', () => {
    createWorkflow(db, { id: T1.id, name: T1.name, draft: T1.definition, guardrails: T1.guardrails }, T0);
    expect(() => createRun(db, { workflowId: T1.id, triggerKind: 'MANUAL', triggerKey: 'k' }, T0)).toThrow(/NOT_PUBLISHED|not published/i);
  });

  it('step and intent keys follow §5.2', () => {
    expect(stepKeyOf('run_abc', 4, 2, 'deploy')).toBe('run_abc/r4/s2/deploy');
    expect(intentKeyOf('run_abc/r4/s2/deploy', 0)).toBe('run_abc/r4/s2/deploy/a0');
  });
});

// ---------------------------------------------------------------------------
// Claim, steps, intents, commit
// ---------------------------------------------------------------------------

describe('claim + step lifecycle', () => {
  it('claimRun bumps lease_epoch; a reclaim after expiry is LEASE_RECLAIMED', () => {
    const runId = seedRun();
    const c1 = claimOrThrow(W1, T0);
    expect(c1).toMatchObject({ runId, epoch: 1, reclaimed: false });
    expect(claimRun(db, W2, T0 + 100, TTL)).toBeNull(); // lease is live
    const c2 = claimOrThrow(W2, T0 + TTL + 1);
    expect(c2).toMatchObject({ runId, epoch: 2, reclaimed: true, previousOwner: 'worker-1' });
    expect(eventTypes(runId)).toEqual(['RUN_CREATED', 'LEASE_CLAIMED', 'LEASE_RECLAIMED']);
  });

  it('never claims PAUSED, CANCELLED or terminal runs, nor WAITING before next_wake_at', () => {
    const runId = seedRun();
    for (const s of ['PAUSED', 'CANCELLED', 'COMPLETED', 'FAILED', 'NEEDS_ATTENTION', 'ABORTED_GUARDRAIL']) {
      db.prepare(`UPDATE workflow_runs SET status = ? WHERE id = ?`).run(s, runId);
      expect(claimRun(db, W1, T0, TTL), s).toBeNull();
    }
    db.prepare(`UPDATE workflow_runs SET status = 'WAITING', wait_reason = 'DELAY', next_wake_at = ? WHERE id = ?`).run(T0 + 5000, runId);
    expect(claimRun(db, W1, T0, TTL)).toBeNull();
    expect(claimRun(db, W1, T0 + 5000, TTL)).not.toBeNull();
  });

  it('startStep creates the raid row, is deterministic on retry and keeps output_json', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const s1 = startStep(db, c, { node: NODE_VERIFY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    expect(s1.step_key).toBe(`${runId}/r1/s0/verify`);
    expect(s1.attempt).toBe(1);
    expect(s1.status).toBe('RUNNING');
    expect(s1.lease_epoch).toBe(1);
    db.prepare(`UPDATE step_executions SET output_json = '{"wakeAt":42}' WHERE id = ?`).run(s1.id);
    const s2 = startStep(db, c, { node: NODE_VERIFY, raidIndex: 1, searchAttempt: 0, recovering: true }, T0 + 2);
    expect(s2.id).toBe(s1.id);
    expect(s2.step_key).toBe(s1.step_key);
    expect(s2.attempt).toBe(2);
    expect(s2.output_json).toBe('{"wakeAt":42}');
    expect(getRaids(db, runId)).toMatchObject([{ raid_index: 1, status: 'IN_PROGRESS' }]);
    expect(eventTypes(runId)).toEqual([
      'RUN_CREATED', 'LEASE_CLAIMED', 'RUN_STARTED', 'RAID_STARTED', 'STEP_STARTED', 'STEP_RECOVERING', 'STEP_STARTED',
    ]);
  });

  it('recordIntent → resolveIntent → commitStep advances the cursor, raid totals and outbox atomically', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    db.prepare(`UPDATE workflow_runs SET cursor_node_id = 'deploy', raid_index = 4, search_attempt = 2 WHERE id = ?`).run(runId);
    const step = startStep(db, c, { node: NODE_DEPLOY, raidIndex: 4, searchAttempt: 2 }, T0 + 1);
    const ikey = intentKeyOf(step.step_key, 0);
    const intent = recordIntent(db, c, {
      step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 320, y: 216 }],
    }, T0 + 2);
    expect(intent).toMatchObject({ intent_key: ikey, status: 'INTENT', lease_epoch: 1, raid_index: 4 });
    resolveIntent(db, c, ikey, { status: 'APPLIED', verdictSource: 'RESPONSE', replayed: false, result: null }, T0 + 3);
    expect(getIntent(db, ikey)).toMatchObject({ status: 'APPLIED', verdict_source: 'RESPONSE', resolved_at: T0 + 3 });

    const ctx: RunContext = {
      gemsAtStart: 500, village: null, army: null, base: null,
      lastBattle: { gold: 400_000, elixir: 380_000, dark: 2_000, trophiesDelta: 16, stars: 2 },
    };
    commitStep(db, c, step, {
      branch: 'out', output: { stars: 2 }, guardrails: [],
      raidDelta: { lootGold: 400_000, lootElixir: 380_000, lootDark: 2_000, trophiesDelta: 16, stars: 2 },
      alerts: [{ kind: 'CUSTOM', title: 'Deployed', description: 'raid 4', fields: [] }],
    }, { nodeId: 'home', raidIndex: 4, searchAttempt: 2, consecutiveSkips: 0, context: ctx }, T0 + 4);

    const run = getRun(db, runId)!;
    expect(run).toMatchObject({ cursor_node_id: 'home', raid_index: 4, search_attempt: 2, consecutive_skips: 0 });
    expect(JSON.parse(run.context_json)).toEqual(ctx);
    expect(getStep(db, runId, 4, 2, 'deploy')).toMatchObject({ status: 'COMPLETED', branch_taken: 'out', completed_at: T0 + 4 });
    expect(getRaids(db, runId)).toMatchObject([{ raid_index: 4, loot_gold: 400_000, stars: 2, trophies_delta: 16 }]);
    const deliveries = db.prepare(`SELECT kind, status, event_id FROM webhook_deliveries`).all() as { kind: string; status: string; event_id: number }[];
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ kind: 'CUSTOM', status: 'PENDING' });
    const types = eventTypes(runId);
    expect(types).toContain('INTENT_RECORDED');
    expect(types).toContain('INTENT_APPLIED');
    expect(types).toContain('STEP_COMPLETED');
    expect(types).toContain('WEBHOOK_QUEUED');
  });

  it('commitStep completes a raid on loop → raid+1 and emits RAID_COMPLETED with an alert', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const loop = { id: 'loop10', kind: 'loop', label: 'Loop for 10 Raids' } as const;
    const step = startStep(db, c, { node: loop, raidIndex: 1, searchAttempt: 3 }, T0 + 1);
    commitStep(db, c, step, { branch: 'loop', output: null, guardrails: [] },
      { nodeId: 'verify', raidIndex: 2, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(getRun(db, runId)!.context_json), completedRaid: 1 },
      T0 + 2);
    expect(completedRaids(db, runId)).toEqual([1]);
    expect(getRun(db, runId)).toMatchObject({ raid_index: 2, search_attempt: 0, cursor_node_id: 'verify' });
    expect(eventTypes(runId)).toContain('RAID_COMPLETED');
    expect(db.prepare(`SELECT kind FROM webhook_deliveries`).pluck().all()).toEqual(['RAID_COMPLETED']);
  });

  it('a wait result keeps the step RUNNING, sets WAITING/DELAY and releases the lease', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const delay = { id: 'nap', kind: 'delay', label: 'Delay' } as const;
    const step = startStep(db, c, { node: delay, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    commitStep(db, c, step, { branch: 'out', output: { wakeAt: T0 + 5000 }, guardrails: [], wait: { untilMs: T0 + 5000, reason: 'DELAY' } },
      { nodeId: 'nap', raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(getRun(db, runId)!.context_json) }, T0 + 2);
    expect(getRun(db, runId)).toMatchObject({ status: 'WAITING', wait_reason: 'DELAY', next_wake_at: T0 + 5000, lease_owner: null });
    expect(getStep(db, runId, 1, 0, 'nap')).toMatchObject({ status: 'RUNNING', output_json: JSON.stringify({ wakeAt: T0 + 5000 }) });
  });

  it('markStepReused increments reused_count; completeRun finishes the run with an alert', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const step = startStep(db, c, { node: NODE_VERIFY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    commitStep(db, c, step, { branch: 'ready', output: null, guardrails: [] },
      { nodeId: null, raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(getRun(db, runId)!.context_json) }, T0 + 2);
    expect(markStepReused(db, c, step.id, T0 + 3).reused_count).toBe(1);
    completeRun(db, c, T0 + 4);
    expect(getRun(db, runId)).toMatchObject({ status: 'COMPLETED', completed_at: T0 + 4, lease_owner: null, cursor_node_id: null });
    expect(eventTypes(runId)).toContain('RUN_COMPLETED');
    expect(db.prepare(`SELECT kind FROM webhook_deliveries`).pluck().all()).toContain('RUN_COMPLETED');
  });
});

// ---------------------------------------------------------------------------
// A-T-FENCE
// ---------------------------------------------------------------------------

describe('A-T-FENCE: lease_epoch write fencing', () => {
  function fencedSetup() {
    const runId = seedRun();
    const old = claimOrThrow(W1, T0);
    markRunning(db, old, T0);
    const step = startStep(db, old, { node: NODE_DEPLOY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    const ikey = intentKeyOf(step.step_key, 0);
    recordIntent(db, old, { step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 2);
    const fresh = claimOrThrow(W2, T0 + TTL + 1); // the old worker's lease expired; W2 takes over (epoch 2)
    return { runId, old, fresh, step, ikey };
  }

  function snapshot(runId: string) {
    return {
      run: getRun(db, runId),
      steps: db.prepare(`SELECT * FROM step_executions WHERE run_id = ?`).all(runId),
      intents: db.prepare(`SELECT * FROM action_intents WHERE run_id = ?`).all(runId),
      raids: getRaids(db, runId),
      events: getEvents(db, { runId }).length,
      deliveries: db.prepare(`SELECT COUNT(*) FROM webhook_deliveries`).pluck().get(),
    };
  }

  it('startStep with a stale epoch throws and writes nothing', () => {
    const { runId, old } = fencedSetup();
    const before = snapshot(runId);
    expect(() => startStep(db, old, { node: NODE_VERIFY, raidIndex: 2, searchAttempt: 0 }, T0 + 10_000)).toThrow(InvalidTransitionOrFenced);
    expect(snapshot(runId)).toEqual(before);
  });

  it('recordIntent with a stale epoch throws and writes nothing', () => {
    const { runId, old, step } = fencedSetup();
    const before = snapshot(runId);
    expect(() =>
      recordIntent(db, old, { step, n: 1, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 10_000),
    ).toThrow(InvalidTransitionOrFenced);
    expect(snapshot(runId)).toEqual(before);
  });

  it('resolveIntent with a stale epoch throws and writes nothing', () => {
    const { runId, old, ikey } = fencedSetup();
    const before = snapshot(runId);
    expect(() =>
      resolveIntent(db, old, ikey, { status: 'APPLIED', verdictSource: 'RESPONSE', replayed: false, result: null }, T0 + 10_000),
    ).toThrow(InvalidTransitionOrFenced);
    expect(snapshot(runId)).toEqual(before);
  });

  it('commitStep with a stale epoch throws and leaves cursor, step, raid row and outbox untouched', () => {
    const { runId, old, step } = fencedSetup();
    const before = snapshot(runId);
    expect(() =>
      commitStep(db, old, step, {
        branch: 'out', output: { stars: 3 }, guardrails: [],
        raidDelta: { lootGold: 1 }, alerts: [{ kind: 'CUSTOM', title: 't', description: 'd', fields: [] }],
      }, { nodeId: 'home', raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(before.run!.context_json) }, T0 + 10_000),
    ).toThrow(InvalidTransitionOrFenced);
    expect(snapshot(runId)).toEqual(before);
  });

  it('the new epoch holder can still write, and heartbeat reports FENCED for the old one', () => {
    const { runId, old, fresh, step, ikey } = fencedSetup();
    expect(heartbeat(db, old, T0 + 10_000, TTL)).toBe('FENCED');
    expect(eventTypes(runId)).toContain('LEASE_FENCED');
    expect(heartbeat(db, fresh, T0 + 10_000, TTL)).toBe('OK');
    resolveIntent(db, fresh, ikey, { status: 'APPLIED', verdictSource: 'LEDGER', replayed: false, result: { stars: 3 }, screen: 'BATTLE_END' }, T0 + 10_001);
    expect(eventTypes(runId)).toContain('INTENT_RECONCILED');
    const again = startStep(db, fresh, { node: NODE_DEPLOY, raidIndex: 1, searchAttempt: 0, recovering: true }, T0 + 10_002);
    expect(again.id).toBe(step.id);
    expect(again.lease_epoch).toBe(2);
    commitStep(db, fresh, again, { branch: 'out', output: null, guardrails: [] },
      { nodeId: 'home', raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(getRun(db, runId)!.context_json) }, T0 + 10_003);
    expect(getRun(db, runId)?.cursor_node_id).toBe('home');
  });

  it('a COMPLETED step cannot be started or committed again', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const step = startStep(db, c, { node: NODE_VERIFY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    const next = { nodeId: 'search', raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: JSON.parse(getRun(db, runId)!.context_json) as RunContext };
    commitStep(db, c, step, { branch: 'ready', output: null, guardrails: [] }, next, T0 + 2);
    expect(() => startStep(db, c, { node: NODE_VERIFY, raidIndex: 1, searchAttempt: 0 }, T0 + 3)).toThrow(InvalidTransitionOrFenced);
    expect(() => commitStep(db, c, step, { branch: 'ready', output: null, guardrails: [] }, next, T0 + 3)).toThrow(InvalidTransitionOrFenced);
  });

  it('INTENT_APPLIED is only for APPLIED; a NOT_APPLIED verdict comes from reconcile as INTENT_RECONCILED', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const step = startStep(db, c, { node: NODE_DEPLOY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    const ikey = intentKeyOf(step.step_key, 0);
    recordIntent(db, c, { step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 2);
    expect(() =>
      resolveIntent(db, c, ikey, { status: 'NOT_APPLIED', verdictSource: 'RESPONSE', replayed: false, result: null }, T0 + 3),
    ).toThrow(/RESPONSE/);
    resolveIntent(db, c, ikey, { status: 'NOT_APPLIED', verdictSource: 'LEDGER', replayed: false, result: null, screen: 'MATCH_FOUND' }, T0 + 3);
    const evs = getEvents(db, { runId });
    expect(evs.map((e) => e.type)).not.toContain('INTENT_APPLIED');
    expect(evs.find((e) => e.type === 'INTENT_RECONCILED')?.payload).toEqual({ intentKey: ikey, verdict: 'NOT_APPLIED', source: 'LEDGER', screen: 'MATCH_FOUND' });
    // the same key may be re-armed once for the same-key re-send
    expect(recordIntent(db, c, { step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 4).status).toBe('INTENT');
  });

  it('an APPLIED intent is never re-armed', () => {
    const runId = seedRun();
    const c = claimOrThrow(W1, T0);
    markRunning(db, c, T0);
    const step = startStep(db, c, { node: NODE_DEPLOY, raidIndex: 1, searchAttempt: 0 }, T0 + 1);
    const ikey = intentKeyOf(step.step_key, 0);
    recordIntent(db, c, { step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 2);
    resolveIntent(db, c, ikey, { status: 'APPLIED', verdictSource: 'RESPONSE', replayed: false, result: null }, T0 + 3);
    expect(() =>
      recordIntent(db, c, { step, n: 0, action: 'BATTLE_START', target: 'FIELD', points: [{ x: 300, y: 100 }] }, T0 + 4),
    ).toThrow(InvalidTransitionOrFenced);
    expect(getIntent(db, ikey)?.status).toBe('APPLIED');
    expect(runId).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// server_boots + chaos_flags
// ---------------------------------------------------------------------------

describe('server_boots and one-shot chaos flags', () => {
  it('recordServerBoot counts boots and emits SERVER_BOOTED', () => {
    expect(recordServerBoot(db, 4242, T0)).toMatchObject({ bootCount: 1 });
    expect(recordServerBoot(db, 4343, T0 + 1)).toMatchObject({ bootCount: 2 });
    expect(getEvents(db, {}).filter((e) => e.type === 'SERVER_BOOTED')).toHaveLength(2);
  });

  it('takeChaosFlag deletes the matching flag in a committed tx before returning it', () => {
    const id = addChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern', effect: 'KILL_WORKER' }, T0);
    expect(takeChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 3, nodeKind: 'deploy_pattern' })).toBeNull();
    const flag = takeChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern' });
    expect(flag).toMatchObject({ id, effect: 'KILL_WORKER' });
    expect(db.prepare(`SELECT COUNT(*) FROM chaos_flags`).pluck().get()).toBe(0);
    expect(takeChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern' })).toBeNull();
  });
});
