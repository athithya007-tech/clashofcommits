/**
 * A-04: graph walker + cursor rules (PRD §7.2, §7.3, §7.9 delay, §7.11). A-T-CURSOR.
 * Node handlers are fakes here (the real ones are A-07); the walker, repo and engine.db are real.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_RUN_CONTEXT,
  type Guardrails,
  WorkflowTemplate,
  type NodeKind,
  type WorkflowDef,
  type WorkflowNode,
} from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { GameStateError, GuardrailViolation, ResearchNeeded, Uncertain } from '../src/engine/errors';
import {
  processClaimedRun,
  resolveNext,
  type Cursor,
  type FactSource,
  type NodeHandler,
  type WalkerDeps,
} from '../src/engine/walker';
import {
  claimRun,
  createRun,
  createWorkflow,
  getEvents,
  getRaids,
  getRun,
  getRunSteps,
  getStep,
  publishWorkflow,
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
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a04-'));
  db = openEngineDb(join(dir, 'engine.db'));
  clock = T0;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

type Exec = FactSource;
const noFacts: Exec = { facts: () => ({ guardrails: [], reconcile: [] }) };

function seed(def: WorkflowDef = T1.definition, guardrails: Guardrails = T1.guardrails, id = 'wf'): string {
  createWorkflow(db, { id, name: id, draft: def, guardrails }, clock);
  publishWorkflow(db, id, clock);
  return createRun(db, { workflowId: id, triggerKind: 'MANUAL', triggerKey: `k-${clock}` }, clock).runId;
}

function claim(w: WorkerIdent = W1): Claim {
  const c = claimRun(db, w, clock, TTL);
  if (!c) throw new Error('expected a claim');
  return c;
}

function deps(handlers: Partial<Record<NodeKind, NodeHandler<Exec>>>, extra: Partial<WalkerDeps<Exec>> = {}): WalkerDeps<Exec> {
  return {
    db,
    handlers,
    makeExec: () => noFacts,
    isFenced: () => false,
    now: () => clock,
    random: () => 0.5,
    ...extra,
  };
}

/** Fake T1 handlers: every raid searches twice (first base rejected, second accepted). */
function t1Handlers(calls: Record<string, number> = {}): Partial<Record<NodeKind, NodeHandler<Exec>>> {
  const count = (k: string) => { calls[k] = (calls[k] ?? 0) + 1; };
  return {
    trigger: async () => { count('trigger'); return { branch: 'out', output: null, guardrails: [] }; },
    verify_army: async () => { count('verify'); return { branch: 'ready', output: null, guardrails: [], ctxPatch: { army: { percent: 100, spellsReady: true } } }; },
    search_match: async ({ cur }) => {
      count('search');
      return {
        branch: 'out', output: null, guardrails: [], raidDelta: { searches: 1 },
        ctxPatch: { base: { gold: 500_000, elixir: 400_000, dark: 1000, collectorsFull: cur.search >= 1 ? 3 : 0, deadBase: cur.search >= 1 } },
      };
    },
    condition: async ({ ctx }) => { count('condition'); return { branch: ctx.base?.deadBase ? 'yes' : 'no', output: null, guardrails: [] }; },
    click_next: async () => { count('next'); return { branch: 'out', output: null, guardrails: [], raidDelta: { skips: 1 }, skipsInc: 1 }; },
    deploy_pattern: async () => {
      count('deploy');
      return {
        branch: 'out', output: { stars: 2 }, guardrails: [],
        ctxPatch: { lastBattle: { gold: 100, elixir: 200, dark: 3, trophiesDelta: 16, stars: 2 } },
        raidDelta: { lootGold: 100, lootElixir: 200, lootDark: 3, trophiesDelta: 16, stars: 2 },
      };
    },
    return_home: async () => {
      count('home');
      return {
        branch: 'out', output: null, guardrails: [],
        ctxPatch: { village: { gold: 1_200_000, elixir: 1_100_000, dark: 20_000, gems: 500, trophies: 2150, goldStoragePct: 15, elixirStoragePct: 14 } },
      };
    },
    wall_dump: async () => { count('walls'); return { branch: 'out', output: null, guardrails: [], raidDelta: { wallsUpgraded: 0 } }; },
    loop: async ({ node, cur }) => {
      count('loop');
      if (node.config.kind !== 'loop') throw new Error('not a loop');
      return { branch: cur.raid < node.config.count ? 'loop' : 'done', output: null, guardrails: [] };
    },
    notify: async ({ node }) => {
      count('notify');
      if (node.config.kind !== 'notify') throw new Error('not notify');
      return { branch: 'out', output: { title: node.config.title }, guardrails: [], alerts: [{ kind: 'CUSTOM', title: node.config.title, description: node.config.message, fields: [] }] };
    },
  };
}

function types(runId: string): string[] {
  return getEvents(db, { runId }).map((e) => e.type);
}

const node = (id: string, config: WorkflowNode['config']): WorkflowNode => ({ id, label: id, position: { x: 0, y: 0 }, config });

// ---------------------------------------------------------------------------
// A-T-CURSOR: resolveNext
// ---------------------------------------------------------------------------

describe('A-T-CURSOR: resolveNext (§7.3)', () => {
  const def = T1.definition;
  const byId = (id: string) => def.nodes.find((n) => n.id === id)!;
  const base: Cursor = { nodeId: 'x', raid: 3, search: 2, skips: 4, ctx: EMPTY_RUN_CONTEXT };

  it('follows the branch handle', () => {
    expect(resolveNext(def, byId('loot'), 'yes', base, {})).toMatchObject({ nodeId: 'deploy', raid: 3, search: 2, skips: 4 });
    expect(resolveNext(def, byId('loot'), 'no', base, {})).toMatchObject({ nodeId: 'next', raid: 3, search: 2, skips: 4 });
    expect(resolveNext(def, byId('verify'), 'not_ready', base, {}).nodeId).toBe('train');
  });

  it('click_next goes back to search_match with search+1 and skips+1', () => {
    expect(resolveNext(def, byId('next'), 'out', base, { skipsInc: 1 })).toMatchObject({ nodeId: 'search', raid: 3, search: 3, skips: 5 });
  });

  it('loop/loop starts the next raid with search=0, skips=0 and completes the current raid', () => {
    const n = resolveNext(def, byId('loop10'), 'loop', base, {});
    expect(n).toMatchObject({ nodeId: 'verify', raid: 4, search: 0, skips: 0, completedRaid: 3 });
  });

  it('loop/done completes the current raid and goes to the done target (or ends)', () => {
    expect(resolveNext(def, byId('loop10'), 'done', base, {})).toMatchObject({ nodeId: 'done', raid: 3, completedRaid: 3 });
    const open: WorkflowDef = { nodes: def.nodes, edges: def.edges.filter((e) => e.id !== 'e13') };
    expect(resolveNext(open, byId('loop10'), 'done', base, {})).toMatchObject({ nodeId: null, completedRaid: 3 });
  });

  it('an open handle ends the run', () => {
    expect(resolveNext(def, byId('done'), 'out', base, {}).nodeId).toBeNull();
  });

  it('merges ctxPatch and sets gemsAtStart once from the first village read', () => {
    const village = { gold: 1, elixir: 2, dark: 3, gems: 500, trophies: 2000, goldStoragePct: 0, elixirStoragePct: 0 };
    const a = resolveNext(def, byId('home'), 'out', base, { ctxPatch: { village } });
    expect(a.ctx.village).toEqual(village);
    expect(a.ctx.gemsAtStart).toBe(500);
    const b = resolveNext(def, byId('home'), 'out', { ...base, ctx: a.ctx }, { ctxPatch: { village: { ...village, gems: 475 } } });
    expect(b.ctx.gemsAtStart).toBe(500);
    expect(b.ctx.village?.gems).toBe(475);
  });
});

// ---------------------------------------------------------------------------
// processClaimedRun
// ---------------------------------------------------------------------------

describe('processClaimedRun', () => {
  it('walks T1 for 10 raids: durable cursor, raid rows, unique step keys, outbox', async () => {
    const runId = seed();
    const calls: Record<string, number> = {};
    expect(await processClaimedRun(deps(t1Handlers(calls)), claim())).toBe('COMPLETED');

    const run = getRun(db, runId)!;
    expect(run).toMatchObject({ status: 'COMPLETED', cursor_node_id: null, raid_index: 10, lease_owner: null });
    expect(JSON.parse(run.context_json).gemsAtStart).toBe(500);
    const raids = getRaids(db, runId);
    expect(raids).toHaveLength(10);
    for (const r of raids) expect(r).toMatchObject({ status: 'COMPLETED', searches: 2, skips: 1, loot_gold: 100, stars: 2 });
    expect(calls).toMatchObject({ trigger: 1, verify: 10, search: 20, condition: 20, next: 10, deploy: 10, home: 10, walls: 10, loop: 10, notify: 1 });

    const steps = getRunSteps(db, runId);
    expect(new Set(steps.map((s) => s.step_key)).size).toBe(steps.length);
    expect(steps.every((s) => s.status === 'COMPLETED' && s.attempt === 1)).toBe(true);
    expect(getStep(db, runId, 4, 1, 'deploy')?.step_key).toBe(`${runId}/r4/s1/deploy`);
    expect(getStep(db, runId, 4, 0, 'next')?.branch_taken).toBe('out');

    const t = types(runId);
    expect(t.filter((x) => x === 'RAID_STARTED')).toHaveLength(10);
    expect(t.filter((x) => x === 'RAID_COMPLETED')).toHaveLength(10);
    expect(t.at(-2)).toBe('RUN_COMPLETED');
    const kinds = db.prepare(`SELECT kind FROM webhook_deliveries ORDER BY id`).pluck().all() as string[];
    expect(kinds.filter((k) => k === 'RAID_COMPLETED')).toHaveLength(10);
    expect(kinds).toContain('CUSTOM');
    expect(kinds.at(-1)).toBe('RUN_COMPLETED');
  });

  it('a worker that dies mid-raid is resumed by the next claim: RAIDS_REUSED, STEP_RECOVERING, no re-run of finished steps', async () => {
    const runId = seed();
    const calls: Record<string, number> = {};
    const h = t1Handlers(calls);
    let crashed = false;
    let release: () => void = () => {};
    const deploy = h.deploy_pattern!;
    h.deploy_pattern = async (x) => {
      if (x.cur.raid === 2 && !crashed) {
        crashed = true;
        await new Promise<void>((r) => { release = r; }); // the worker "dies" here: never returns in time
        return deploy(x);
      }
      return deploy(x);
    };
    const dead = processClaimedRun(deps(h), claim(W1));
    await new Promise((r) => setTimeout(r, 20));
    expect(crashed).toBe(true);

    clock += TTL + 1; // lease expired
    const c2 = claim(W2);
    expect(c2.reclaimed).toBe(true);
    expect(await processClaimedRun(deps(h), c2)).toBe('COMPLETED');

    const reused = getEvents(db, { runId }).find((e) => e.type === 'RAIDS_REUSED');
    expect(reused?.payload).toEqual({ completedRaids: [1], resumingRaid: 2 });
    expect(types(runId)).toContain('STEP_RECOVERING');
    expect(getStep(db, runId, 2, 1, 'deploy')).toMatchObject({ status: 'COMPLETED', attempt: 2, lease_epoch: 2 });
    expect(calls.trigger).toBe(1);
    expect(calls.verify).toBe(10);
    expect(getRaids(db, runId).filter((r) => r.status === 'COMPLETED')).toHaveLength(10);

    release(); // the zombie wakes up: every write is fenced
    expect(await dead).toBe('FENCED');
    expect(getRun(db, runId)?.status).toBe('COMPLETED');
  });

  it('a COMPLETED step at the cursor is reused (STEP_REUSED) without calling its handler', async () => {
    const def: WorkflowDef = {
      nodes: [node('start', { kind: 'trigger' }), node('read', { kind: 'read_village' }), node('bye', { kind: 'notify', title: 't', message: '' })],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' }, { id: 'e2', source: 'read', sourceHandle: 'out', target: 'bye' }],
    };
    const runId = seed(def);
    let reads = 0;
    const handlers: Partial<Record<NodeKind, NodeHandler<Exec>>> = {
      trigger: async () => ({ branch: 'out', output: null, guardrails: [] }),
      read_village: async () => { reads++; return { branch: 'out', output: null, guardrails: [] }; },
      notify: async () => ({ branch: 'out', output: null, guardrails: [] }),
    };
    expect(await processClaimedRun(deps(handlers), claim())).toBe('COMPLETED');
    // put the run back on `read` (as if the cursor write had been lost) and run it again
    db.prepare(`UPDATE workflow_runs SET status = 'PENDING', cursor_node_id = 'read' WHERE id = ?`).run(runId);
    expect(await processClaimedRun(deps(handlers), claim())).toBe('COMPLETED');
    expect(reads).toBe(1);
    expect(getStep(db, runId, 1, 0, 'read')?.reused_count).toBe(1);
    expect(types(runId)).toContain('STEP_REUSED');
  });

  it('delay: WAITING/DELAY with next_wake_at, lease released; resumes at wake time without resetting the timer', async () => {
    const def: WorkflowDef = {
      nodes: [node('start', { kind: 'trigger' }), node('nap', { kind: 'delay', ms: 5000, jitterMs: 0 }), node('bye', { kind: 'notify', title: 't', message: '' })],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'nap' }, { id: 'e2', source: 'nap', sourceHandle: 'out', target: 'bye' }],
    };
    const runId = seed(def);
    const handlers: Partial<Record<NodeKind, NodeHandler<Exec>>> = {
      trigger: async () => ({ branch: 'out', output: null, guardrails: [] }),
      delay: async ({ step, node: n, now }) => {
        if (n.config.kind !== 'delay') throw new Error('x');
        const stored = step.output_json ? (JSON.parse(step.output_json) as { wakeAt: number }) : null;
        const wakeAt = stored?.wakeAt ?? step.started_at + n.config.ms;
        return now >= wakeAt
          ? { branch: 'out', output: { wakeAt }, guardrails: [] }
          : { branch: 'out', output: { wakeAt }, guardrails: [], wait: { untilMs: wakeAt, reason: 'DELAY' } };
      },
      notify: async () => ({ branch: 'out', output: null, guardrails: [] }),
    };
    expect(await processClaimedRun(deps(handlers), claim())).toBe('WAITING');
    expect(getRun(db, runId)).toMatchObject({ status: 'WAITING', wait_reason: 'DELAY', next_wake_at: T0 + 5000, lease_owner: null });

    clock = T0 + 2000;
    expect(claimRun(db, W2, clock, TTL)).toBeNull(); // not before wake time

    clock = T0 + 5000;
    expect(await processClaimedRun(deps(handlers), claim(W2))).toBe('COMPLETED');
    const nap = getStep(db, runId, 1, 0, 'nap')!;
    expect(nap).toMatchObject({ status: 'COMPLETED', attempt: 2 });
    expect(JSON.parse(nap.output_json!)).toEqual({ wakeAt: T0 + 5000 });
    expect(types(runId)).not.toContain('STEP_RECOVERING');
    expect(types(runId)).toContain('RUN_WAITING');
  });

  it('GuardrailViolation → step BLOCKED, run ABORTED_GUARDRAIL, GUARDRAIL_TRIGGERED alert', async () => {
    const runId = seed();
    const h = t1Handlers();
    h.search_match = async () => { throw new GuardrailViolation('MIN_TROPHY_FLOOR', 'trophies 1700 < floor 1800'); };
    expect(await processClaimedRun(deps(h), claim())).toBe('ABORTED_GUARDRAIL');
    expect(getRun(db, runId)).toMatchObject({ status: 'ABORTED_GUARDRAIL', lease_owner: null });
    expect(getStep(db, runId, 1, 0, 'search')).toMatchObject({ status: 'BLOCKED', error_class: 'GUARDRAIL' });
    expect(getRaids(db, runId)[0]?.status).toBe('ABORTED');
    expect(db.prepare(`SELECT kind FROM webhook_deliveries`).pluck().all()).toContain('GUARDRAIL_TRIGGERED');
  });

  it('MAX_RUN_DURATION: past deadline_at the walker aborts before the next step', async () => {
    const runId = seed();
    clock = T0 + 61 * 60_000;
    expect(await processClaimedRun(deps(t1Handlers()), claim())).toBe('ABORTED_GUARDRAIL');
    expect(getRun(db, runId)?.error_message).toMatch(/MAX_RUN_DURATION/);
    expect(getRunSteps(db, runId)).toHaveLength(0);
  });

  it('pause_requested pauses at the next step boundary', async () => {
    const runId = seed();
    const h = t1Handlers();
    const v = h.verify_army!;
    h.verify_army = async (x) => { db.prepare(`UPDATE workflow_runs SET pause_requested = 1 WHERE id = ?`).run(runId); return v(x); };
    expect(await processClaimedRun(deps(h), claim())).toBe('PAUSED');
    expect(getRun(db, runId)).toMatchObject({ status: 'PAUSED', pause_requested: 0, cursor_node_id: 'search', lease_owner: null });
  });

  it('GameStateError → RETRY_SCHEDULED with backoff; after max_attempts → NEEDS_ATTENTION', async () => {
    const runId = seed();
    const h = t1Handlers();
    h.verify_army = async () => { throw new GameStateError('ARMY never showed'); };
    expect(await processClaimedRun(deps(h), claim())).toBe('RETRY_SCHEDULED');
    expect(getStep(db, runId, 1, 0, 'verify')).toMatchObject({ status: 'RETRYING', error_class: 'GAME_STATE', attempt: 1 });
    expect(getRun(db, runId)).toMatchObject({ next_wake_at: T0 + 1000, lease_owner: null });
    for (const expected of ['RETRY_SCHEDULED', 'RETRY_SCHEDULED', 'NEEDS_ATTENTION']) {
      clock = getRun(db, runId)!.next_wake_at;
      expect(await processClaimedRun(deps(h), claim())).toBe(expected);
    }
    expect(getStep(db, runId, 1, 0, 'verify')).toMatchObject({ status: 'NEEDS_ATTENTION', attempt: 4 });
    expect(getRun(db, runId)?.status).toBe('NEEDS_ATTENTION');
  });

  it('Uncertain → step + run NEEDS_ATTENTION with an alert', async () => {
    const runId = seed();
    const h = t1Handlers();
    h.deploy_pattern = async () => { throw new Uncertain('ledger says nothing, screen is UNKNOWN'); };
    expect(await processClaimedRun(deps(h), claim())).toBe('NEEDS_ATTENTION');
    expect(getStep(db, runId, 1, 1, 'deploy')).toMatchObject({ status: 'NEEDS_ATTENTION', error_class: 'UNCERTAIN' });
    expect(db.prepare(`SELECT kind FROM webhook_deliveries`).pluck().all()).toContain('RUN_NEEDS_ATTENTION');
  });

  it('ResearchNeeded → RECOVERY_RESEARCH: cursor back to search_match with search+1, the run continues', async () => {
    const runId = seed();
    const h = t1Handlers();
    const d = h.deploy_pattern!;
    let once = false;
    h.deploy_pattern = async (x) => {
      if (!once) { once = true; throw new ResearchNeeded('base lost after reload; no troops spent'); }
      return d(x);
    };
    expect(await processClaimedRun(deps(h), claim())).toBe('COMPLETED');
    expect(types(runId)).toContain('RECOVERY_RESEARCH');
    expect(getStep(db, runId, 1, 2, 'search')?.status).toBe('COMPLETED');
    expect(getStep(db, runId, 1, 2, 'deploy')?.status).toBe('COMPLETED');
  });

  it('an unexpected error → step FAILED, run FAILED', async () => {
    const runId = seed();
    const h = t1Handlers();
    h.verify_army = async () => { throw new TypeError('bug'); };
    expect(await processClaimedRun(deps(h), claim())).toBe('FAILED');
    expect(getRun(db, runId)?.status).toBe('FAILED');
    expect(getStep(db, runId, 1, 0, 'verify')).toMatchObject({ status: 'FAILED', error_class: 'PERMANENT' });
  });

  it('a fenced worker stops without writing', async () => {
    const runId = seed();
    const before = getEvents(db, { runId }).length;
    const c = claim();
    expect(await processClaimedRun(deps(t1Handlers(), { isFenced: () => true }), c)).toBe('FENCED');
    // only RUN_STARTED (markRunning happens before the first boundary check) — no steps
    expect(getRunSteps(db, runId)).toHaveLength(0);
    expect(getEvents(db, { runId }).length).toBeLessThanOrEqual(before + 2);
  });

  it('exec facts (guardrail decisions) are merged into the committed step', async () => {
    const runId = seed();
    const decision = { rule: 'TAP_RATE_LIMIT' as const, passed: true, detail: 'ok', at: T0 };
    const ex: Exec = { facts: () => ({ guardrails: [decision], reconcile: [] }) };
    await processClaimedRun(deps(t1Handlers(), { makeExec: () => ex }), claim());
    expect(JSON.parse(getStep(db, runId, 1, 0, 'verify')!.guardrail_json)).toEqual([decision]);
  });
});
