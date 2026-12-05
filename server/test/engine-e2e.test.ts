/**
 * Integration (A-07..A-10 with Track 2's game, the "integration with B's game" check of A-10): the walker drives
 * template T1 through the real stack (node handlers → ActionExecutor → screen FSM → circuit breaker →
 * MockGameAdapter → vision) against mock/src/server.ts on a loopback port with a fast pace. The full 10-raid
 * T-E2E-1 with the real worker process is G2 (A-11); here the loop count is reduced to keep the suite quick.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockServer, type MockServerHandle } from '../../mock/src/server';
import { WorkflowTemplate, type Guardrails, type WorkflowDef } from '../../shared/types';
import { MockGameAdapter } from '../src/adapters/MockGameAdapter';
import { openEngineDb, type DB } from '../src/db';
import { CircuitBreaker } from '../src/engine/breaker';
import { ActionExecutor, TapRateLimiter } from '../src/engine/executor';
import { screenFsm } from '../src/engine/fsm';
import { createNodeHandlers, type EngineExec } from '../src/engine/nodes';
import { processClaimedRun, type WalkerDeps } from '../src/engine/walker';
import {
  claimRun,
  createRun,
  createWorkflow,
  getEvents,
  getRaids,
  getRun,
  getRunIntents,
  publishWorkflow,
  type Claim,
} from '../src/repo';
import { observe } from '../src/vision/observe';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T1 = WorkflowTemplate.parse(JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')));
const PACE = { searchMs: 40, battleMs: 200, trainMs: 120, reloadMs: 60 };
const RAIDS = 3;

let dir: string;
let db: DB;
let game: MockServerHandle;
let url: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-e2e-'));
  db = openEngineDb(join(dir, 'engine.db'));
  game = createMockServer({ dbPath: join(dir, 'mock.db'), pace: PACE, seed: 42 });
  url = `http://127.0.0.1:${(await game.start(0, '127.0.0.1')).port}`;
});
afterEach(async () => {
  await game.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function t1(raids: number): { def: WorkflowDef; g: Guardrails } {
  const def = structuredClone(T1.definition);
  for (const n of def.nodes) if (n.config.kind === 'loop') n.config.count = raids;
  return { def, g: { ...T1.guardrails, maxTapsPerSecond: 10 } };
}

function startRun(raids: number): Claim {
  const { def, g } = t1(raids);
  createWorkflow(db, { id: 'wf', name: 'Dead Base Farmer', draft: def, guardrails: g }, Date.now());
  publishWorkflow(db, 'wf', Date.now());
  createRun(db, { workflowId: 'wf', triggerKind: 'MANUAL', triggerKey: 'e2e' }, Date.now());
  return claimRun(db, { workerId: 'w-e2e', pid: process.pid }, Date.now(), 60_000)!;
}

/** The worker's composition (A-11 wires the same in worker.ts). */
function engine(claim: Claim): WalkerDeps<EngineExec> {
  const raw = new MockGameAdapter({ baseUrl: url });
  const run = getRun(db, claim.runId)!;
  const breaker = new CircuitBreaker({
    db, claim, probe: async () => { await raw.health(); }, check: async () => { await raw.capture(); },
    now: Date.now, sleep, deadlineAt: run.deadline_at,
  });
  const adapter = breaker.wrap(raw);
  const limiter = new TapRateLimiter();
  return {
    db,
    handlers: createNodeHandlers({ db, battleTimeoutMs: PACE.battleMs + 10_000 }),
    makeExec: ({ claim: c, node, step, cur, g }) => new ActionExecutor({
      db, claim: c, step, nodeKind: node.config.kind, g, getCtx: () => cur.ctx, adapter, observer: observe,
      now: Date.now, sleep, ensure: screenFsm({ reloadMs: PACE.reloadMs }), rateLimiter: limiter,
      timeouts: { navigateMs: 3000, postActionMs: 3000, ledgerPollMs: 5000, pollMs: 40 },
    }),
    isFenced: () => false,
    now: Date.now,
  };
}

async function evidence(): Promise<{ totals: Record<string, number>; village: Record<string, number> }> {
  return (await fetch(`${url}/admin/evidence`)).json() as Promise<{ totals: Record<string, number>; village: Record<string, number> }>;
}

describe('T1 against the real game', () => {
  it(`${RAIDS} raids complete; one battle per raid, zero gems spent, every intent APPLIED`, async () => {
    const claim = startRun(RAIDS);
    const outcome = await processClaimedRun(engine(claim), claim);
    const run = getRun(db, claim.runId)!;
    expect([outcome, run.status], run.error_message ?? '').toEqual(['COMPLETED', 'COMPLETED']);

    const raids = getRaids(db, claim.runId);
    expect(raids.map((r) => r.status)).toEqual(Array(RAIDS).fill('COMPLETED'));
    expect(raids.every((r) => r.stars >= 0 && r.searches >= 1)).toBe(true);

    const intents = getRunIntents(db, claim.runId);
    expect(intents.every((i) => i.status === 'APPLIED')).toBe(true);
    const battles = intents.filter((i) => i.action === 'BATTLE_START');
    expect(battles).toHaveLength(RAIDS);

    const ev = await evidence();
    expect(ev.totals.battles).toBe(RAIDS);
    expect(ev.totals.gemsSpent).toBe(0);
    expect(ev.totals.wallUpgrades).toBe(intents.filter((i) => i.action === 'WALL_UPGRADE').length);
    expect(ev.totals.trains).toBe(intents.filter((i) => i.action === 'TRAIN').length);

    const types = getEvents(db, { runId: claim.runId, limit: 100_000 }).map((e) => e.type);
    expect(types.filter((t) => t === 'RAID_COMPLETED')).toHaveLength(RAIDS);
    expect(types).toContain('RUN_COMPLETED');
    expect(types).not.toContain('GUARDRAIL_ABORTED');
  }, 60_000);

  it('NETWORK_DOWN mid-run → BREAKER_OPENED/CLOSED, no step retry spent, run completes', async () => {
    const claim = startRun(2);
    const walking = processClaimedRun(engine(claim), claim);
    await sleep(1200);
    await fetch(`${url}/admin/chaos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'NETWORK_DOWN', durationMs: 1500 }) });
    const outcome = await walking;
    const run = getRun(db, claim.runId)!;
    if (outcome !== 'COMPLETED') {
      const dbg = getEvents(db, { runId: claim.runId, limit: 100_000 }).slice(-25).map((e) => `${e.type} ${JSON.stringify(e.payload).slice(0, 160)}`);
      console.log(`DEBUG ${dbg.join(' || ')}`);
    }
    expect([outcome, run.status], run.error_message ?? '').toEqual(['COMPLETED', 'COMPLETED']);
    const types = getEvents(db, { runId: claim.runId, limit: 100_000 }).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['BREAKER_OPENED', 'BREAKER_HALF_OPEN', 'BREAKER_CLOSED']));
    expect(types).not.toContain('STEP_RETRY_SCHEDULED');
    expect((await evidence()).totals.battles).toBe(2);
  }, 60_000);
});
