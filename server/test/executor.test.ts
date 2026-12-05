/**
 * A-05: ActionExecutor (PRD §7.4 gate checks, §7.5 intent protocol + reconcile) against a fake game adapter.
 * The repo and engine.db are real.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUTTONS, WALL_COST, buttonCenter, deployPointToPixel, rectContains } from '../../shared/game-contract';
import {
  EMPTY_RUN_CONTEXT,
  WorkflowTemplate,
  type ButtonId,
  type ChaosPoint,
  type Guardrails,
  type Observation,
  type RunContext,
  type ScreenId,
  type TapTarget,
} from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { GameStateError, GuardrailViolation, ResearchNeeded, Uncertain } from '../src/engine/errors';
import {
  ActionExecutor,
  TapRateLimiter,
  type ExecAdapter,
  type ExecutorDeps,
  type LedgerLookup,
  type TapResponse,
} from '../src/engine/executor';
import { screenFsm } from '../src/engine/fsm';
import {
  claimRun,
  createRun,
  createWorkflow,
  getEvents,
  getIntent,
  intentKeyOf,
  markRunning,
  publishWorkflow,
  startStep,
  type Claim,
  type StepRow,
} from '../src/repo';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T1 = WorkflowTemplate.parse(
  JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')),
);
const T0 = 1_700_000_000_000;
const TTL = 4000;

// ---------------------------------------------------------------------------
// Fake game (worker-facing surface only)
// ---------------------------------------------------------------------------

interface TapLog { target: TapTarget | null; points: { x: number; y: number }[]; key: string | null; intentStatusAtTap: string | null }

class FakeGame implements ExecAdapter {
  screen: ScreenId = 'MATCH_FOUND';
  values: Record<string, number> = {};
  ledger = new Map<string, { action: string; result: unknown }>();
  taps: TapLog[] = [];
  ledgerSupported = true;
  /** next tap is ignored (freeze / popup): accepted:false */
  dropNextTap = false;
  /** screen to show after the next applied deploy instead of IN_BATTLE */
  afterDeployScreen: ScreenId = 'IN_BATTLE';
  /** lookups before a BATTLE_START ledger entry gets its result */
  battleResolvesAfterLookups = 0;
  lookups = 0;
  constructor(private readonly db: () => DB) {}

  async capture(): Promise<Buffer> {
    return Buffer.from(JSON.stringify({ screen: this.screen, values: this.values }));
  }

  private log(target: TapTarget | null, points: { x: number; y: number }[], key: string | null): void {
    this.taps.push({ target, points, key, intentStatusAtTap: key ? getIntent(this.db(), key)?.status ?? null : null });
  }

  async tap(p: { x: number; y: number }, opts: { intentKey?: string } = {}): Promise<TapResponse> {
    const target = (Object.keys(BUTTONS) as TapTarget[]).find(
      (t) => t !== 'FIELD' && BUTTONS[t].screens.includes(this.screen as never) && rectContains(BUTTONS[t].rect, p),
    ) ?? null;
    this.log(target, [p], opts.intentKey ?? null);
    const none: TapResponse = { accepted: false, applied: false, replayed: false, action: null, target: null };
    if (this.dropNextTap) { this.dropNextTap = false; return none; }
    if (!target) return none;
    if (opts.intentKey && this.ledger.has(opts.intentKey)) {
      const e = this.ledger.get(opts.intentKey)!;
      return { accepted: true, applied: false, replayed: true, action: e.action as TapResponse['action'], target, result: e.result };
    }
    const nav = (s: ScreenId): TapResponse => { this.screen = s; return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target }; };
    switch (target as ButtonId) {
      case 'HOME_ARMY': return nav('ARMY');
      case 'ARMY_CLOSE': return nav('HOME');
      case 'HOME_ATTACK': return nav('MATCH_FOUND');
      case 'MATCH_NEXT': return nav('MATCH_FOUND');
      case 'MATCH_END': return nav('HOME');
      case 'GEM_CANCEL': return nav('ARMY');
      case 'HOME_WALL': {
        if (opts.intentKey) this.ledger.set(opts.intentKey, { action: 'WALL_UPGRADE', result: { gold: 700_000 } });
        this.values = { ...this.values, 'home.gold': (this.values['home.gold'] ?? 1_200_000) - WALL_COST };
        return { accepted: true, applied: true, replayed: false, action: 'WALL_UPGRADE', target, result: { gold: 700_000 } };
      }
      case 'ARMY_TRAIN': {
        if (opts.intentKey) this.ledger.set(opts.intentKey, { action: 'TRAIN', result: null });
        return { accepted: true, applied: true, replayed: false, action: 'TRAIN', target, result: null };
      }
      default: return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
    }
  }

  async tapSequence(points: { x: number; y: number }[], opts: { intentKey: string }): Promise<TapResponse> {
    this.log('FIELD', points, opts.intentKey);
    if (this.ledger.has(opts.intentKey)) {
      const e = this.ledger.get(opts.intentKey)!;
      return { accepted: true, applied: false, replayed: true, action: 'BATTLE_START', target: 'FIELD', result: e.result };
    }
    if (this.dropNextTap) { this.dropNextTap = false; return { accepted: false, applied: false, replayed: false, action: null, target: null }; }
    if (this.screen !== 'MATCH_FOUND') return { accepted: false, applied: false, replayed: false, action: null, target: null };
    this.ledger.set(opts.intentKey, { action: 'BATTLE_START', result: null });
    this.screen = this.afterDeployScreen;
    return { accepted: true, applied: true, replayed: false, action: 'BATTLE_START', target: 'FIELD', result: null };
  }

  async lookupIntent(key: string): Promise<LedgerLookup> {
    this.lookups++;
    if (!this.ledgerSupported) return { supported: false };
    const e = this.ledger.get(key);
    if (!e) return { supported: true, found: false };
    if (e.action === 'BATTLE_START' && e.result === null && this.lookups > this.battleResolvesAfterLookups) {
      e.result = { stars: 2, gold: 300_000 };
      this.screen = 'BATTLE_END';
    }
    return { supported: true, found: true, entry: { key, action: e.action, appliedAt: 1, result: e.result } };
  }

  async restartApp(): Promise<void> { this.screen = 'HOME'; }
}

const observer = (png: Buffer, at: number): Observation => {
  const s = JSON.parse(png.toString()) as { screen: ScreenId; values: Record<string, number> };
  return {
    screen: s.screen, confidence: 1, frameSha: createHash('sha256').update(png).digest('hex'), dhash: '0'.repeat(16),
    values: s.values, collectorsFull: null, spellsReady: null, trophySign: null, at,
  };
};

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let dir: string;
let db: DB;
let clock: number;
let game: FakeGame;
let claim: Claim;
let ctx: RunContext;
let runId: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a05-'));
  db = openEngineDb(join(dir, 'engine.db'));
  clock = T0;
  game = new FakeGame(() => db);
  createWorkflow(db, { id: 'wf', name: 'wf', draft: T1.definition, guardrails: T1.guardrails }, clock);
  publishWorkflow(db, 'wf', clock);
  runId = createRun(db, { workflowId: 'wf', triggerKind: 'MANUAL', triggerKey: 'k' }, clock).runId;
  claim = claimRun(db, { workerId: 'worker-1', pid: 1001 }, clock, TTL)!;
  markRunning(db, claim, clock);
  ctx = { ...EMPTY_RUN_CONTEXT, gemsAtStart: 500, village: { gold: 1_200_000, elixir: 1_100_000, dark: 20_000, gems: 500, trophies: 2150, goldStoragePct: 15, elixirStoragePct: 14 } };
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function stepFor(nodeId: string, kind: 'deploy_pattern' | 'train_army' | 'wall_dump' | 'verify_army' | 'click_next', c: Claim = claim): StepRow {
  return startStep(db, c, { node: { id: nodeId, kind, label: nodeId }, raidIndex: 1, searchAttempt: 0, recovering: false }, clock);
}

function exec(step: StepRow, extra: Partial<ExecutorDeps> = {}, c: Claim = claim, g: Guardrails = T1.guardrails): ActionExecutor {
  return new ActionExecutor({
    db, claim: c, step, nodeKind: step.node_kind, g, getCtx: () => ctx, adapter: game, observer,
    now: () => clock, sleep: async (ms) => { clock += ms; },
    timeouts: { navigateMs: 2000, postActionMs: 2000, ledgerPollMs: 5000, pollMs: 100 },
    ...extra,
  });
}

const deployPoints = T1.definition.nodes.find((n) => n.id === 'deploy')!.config;
const points = deployPoints.kind === 'deploy_pattern' ? deployPoints.points.map(deployPointToPixel) : [];
const types = () => getEvents(db, { runId }).map((e) => e.type);

// ---------------------------------------------------------------------------
// §7.4 gate checks
// ---------------------------------------------------------------------------

describe('navigate + gate checks (§7.4)', () => {
  it('taps the button centre after recording every gate decision and emits TAP_SENT', async () => {
    game.screen = 'HOME';
    const ex = exec(stepFor('verify', 'verify_army'));
    const o = await ex.navigate('HOME_ARMY', ['ARMY']);
    expect(o.screen).toBe('ARMY');
    expect(game.taps).toEqual([{ target: 'HOME_ARMY', points: [buttonCenter('HOME_ARMY')], key: null, intentStatusAtTap: null }]);
    const rules = ex.facts().guardrails!.map((d) => `${d.rule}:${d.passed}`);
    expect(rules).toEqual(expect.arrayContaining([
      'FORBIDDEN_TARGET:true', 'PRE_ACTION_SCREEN_ASSERTION:true', 'NAMED_TARGET_ONLY:true', 'ZERO_GEM_SPEND_LOCK:true', 'TAP_RATE_LIMIT:true',
    ]));
    const tap = getEvents(db, { runId }).find((e) => e.type === 'TAP_SENT');
    expect(tap?.payload).toEqual({ target: 'HOME_ARMY', points: 1, intentKey: null, accepted: true, applied: false, replayed: false });
  });

  it('FORBIDDEN_TARGET: GEM_CONFIRM / BATTLE_SURRENDER are never tapped', async () => {
    game.screen = 'GEM_CONFIRM';
    const ex = exec(stepFor('train', 'train_army'));
    await expect(ex.navigate('GEM_CONFIRM', ['ARMY'])).rejects.toBeInstanceOf(GuardrailViolation);
    game.screen = 'IN_BATTLE';
    await expect(ex.navigate('BATTLE_SURRENDER', ['HOME'])).rejects.toThrow(/FORBIDDEN_TARGET/);
    expect(game.taps).toHaveLength(0);
  });

  it('irreversible buttons cannot be tapped through navigate()', async () => {
    game.screen = 'HOME';
    const ex = exec(stepFor('walls', 'wall_dump'));
    await expect(ex.navigate('HOME_WALL', ['HOME'])).rejects.toThrow(/irreversible/i);
    expect(game.taps).toHaveLength(0);
  });

  it('PRE_ACTION_SCREEN_ASSERTION: wrong screen → ensure once, then GAME_STATE without tapping', async () => {
    game.screen = 'HOME';
    const ex = exec(stepFor('next', 'click_next'));
    await expect(ex.navigate('MATCH_NEXT', ['MATCH_FOUND'])).rejects.toBeInstanceOf(GameStateError);
    expect(game.taps).toHaveLength(0);
    expect(ex.facts().guardrails!.some((d) => d.rule === 'PRE_ACTION_SCREEN_ASSERTION' && !d.passed)).toBe(true);
  });

  it('ZERO_GEM_SPEND_LOCK: gems below gemsAtStart blocks every tap', async () => {
    game.screen = 'HOME';
    ctx = { ...ctx, village: { ...ctx.village!, gems: 475 } };
    const ex = exec(stepFor('verify', 'verify_army'));
    await expect(ex.navigate('HOME_ARMY', ['ARMY'])).rejects.toThrow(/ZERO_GEM_SPEND_LOCK/);
    expect(game.taps).toHaveLength(0);
  });

  it('ZERO_GEM_SPEND_LOCK on a GEM_CONFIRM screen: GEM_CANCEL is tapped, GUARDRAIL_BLOCKED + alert', async () => {
    game.screen = 'GEM_CONFIRM';
    const ex = exec(stepFor('train', 'train_army'), { ensure: async (e) => e.observe() }); // FSM that leaves the popup up
    await expect(ex.navigate('ARMY_CLOSE', ['HOME'])).rejects.toBeInstanceOf(GameStateError);
    expect(game.taps.map((t) => t.target)).toEqual(['GEM_CANCEL']);
    expect(types()).toContain('GUARDRAIL_BLOCKED');
    expect(db.prepare(`SELECT kind FROM webhook_deliveries`).pluck().all()).toContain('GUARDRAIL_TRIGGERED');
  });

  it('NAMED_TARGET_ONLY: deploy points outside FIELD are a violation', async () => {
    const ex = exec(stepFor('deploy', 'deploy_pattern'));
    await expect(ex.irreversible({ action: 'BATTLE_START', points: [{ x: 10, y: 10 }], requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE'] }))
      .rejects.toThrow(/NAMED_TARGET_ONLY/);
    expect(game.taps).toHaveLength(0);
  });

  it('TAP_RATE_LIMIT: sleeps until a slot is free (a deploy batch counts as one tap)', async () => {
    game.screen = 'HOME';
    const g = { ...T1.guardrails, maxTapsPerSecond: 2 };
    const limiter = new TapRateLimiter();
    const ex = exec(stepFor('verify', 'verify_army'), { rateLimiter: limiter }, claim, g);
    const start = clock;
    await ex.navigate('HOME_ARMY', ['ARMY']);
    await ex.navigate('ARMY_CLOSE', ['HOME']);
    await ex.navigate('HOME_ARMY', ['ARMY']);
    expect(game.taps).toHaveLength(3);
    expect(clock - start).toBeGreaterThanOrEqual(1000);
  });
});

// ---------------------------------------------------------------------------
// §7.5 intent protocol
// ---------------------------------------------------------------------------

describe('irreversible() intent protocol (§7.5)', () => {
  it('an APPLIED BATTLE_START with no result yet: a re-call polls the ledger for the result and never taps', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const first = await exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END'] });
    expect(first.result).toBeNull();
    const tapsBefore = game.taps.length;
    game.battleResolvesAfterLookups = game.lookups + 2;
    const again = await exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END'] });
    expect(again).toMatchObject({ verdict: 'APPLIED', source: 'RESPONSE', result: { stars: 2, gold: 300_000 } });
    expect(game.taps.length).toBe(tapsBefore);
  });

  it('records the intent BEFORE the tap, sends the key, runs chaos hooks in order, resolves APPLIED/RESPONSE', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    const hooks: { point: ChaosPoint; status: string | undefined }[] = [];
    const ex = exec(step, { chaos: async (point) => { hooks.push({ point, status: getIntent(db, key)?.status }); } });
    const out = await ex.irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END'] });
    expect(out).toMatchObject({ verdict: 'APPLIED', source: 'RESPONSE', intentKey: key, replayed: false });
    expect(game.taps).toHaveLength(1);
    expect(game.taps[0]).toMatchObject({ target: 'FIELD', key, intentStatusAtTap: 'INTENT' });
    expect(game.taps[0]!.points).toHaveLength(12);
    expect(hooks).toEqual([{ point: 'BEFORE_ACTION', status: 'INTENT' }, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', status: 'INTENT' }]);
    expect(getIntent(db, key)).toMatchObject({ status: 'APPLIED', verdict_source: 'RESPONSE', action: 'BATTLE_START', target: 'FIELD' });
    const t = types();
    expect(t.indexOf('INTENT_RECORDED')).toBeLessThan(t.indexOf('TAP_SENT'));
    expect(t.indexOf('TAP_SENT')).toBeLessThan(t.indexOf('INTENT_APPLIED'));
  });

  it('an APPLIED intent returns without tapping again', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const a = { action: 'BATTLE_START' as const, points, requiredScreen: 'MATCH_FOUND' as const, expectAfter: ['IN_BATTLE' as const] };
    await exec(step).irreversible(a);
    const again = await exec(step).irreversible(a);
    expect(again.verdict).toBe('APPLIED');
    expect(game.taps).toHaveLength(1);
  });

  it('replay path: the game already applied the key → replayed:true → APPLIED, row.replayed=1, INTENT_REPLAYED_BY_GAME', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    game.ledger.set(key, { action: 'BATTLE_START', result: { stars: 3 } });
    const out = await exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END', 'MATCH_FOUND'] });
    expect(out).toMatchObject({ verdict: 'APPLIED', replayed: true, result: { stars: 3 } });
    expect(getIntent(db, key)?.replayed).toBe(1);
    expect(types()).toContain('INTENT_REPLAYED_BY_GAME');
  });

  it('crash in AFTER_ACTION_BEFORE_CHECKPOINT → next worker reconciles from the LEDGER, waits for the battle result, never re-taps', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    const a = { action: 'BATTLE_START' as const, points, requiredScreen: 'MATCH_FOUND' as const, expectAfter: ['IN_BATTLE' as const, 'BATTLE_END' as const] };
    const crash = new Error('SIGKILL');
    await expect(exec(step, { chaos: async (p) => { if (p === 'AFTER_ACTION_BEFORE_CHECKPOINT') throw crash; } }).irreversible(a)).rejects.toBe(crash);
    expect(getIntent(db, key)?.status).toBe('INTENT');

    clock += TTL + 1;
    const c2 = claimRun(db, { workerId: 'worker-2', pid: 1002 }, clock, TTL)!;
    const step2 = startStep(db, c2, { node: { id: 'deploy', kind: 'deploy_pattern', label: 'deploy' }, raidIndex: 1, searchAttempt: 0, recovering: true }, clock);
    game.battleResolvesAfterLookups = 3;
    const ex2 = exec(step2, {}, c2);
    const out = await ex2.irreversible(a);
    expect(out).toMatchObject({ verdict: 'APPLIED', source: 'LEDGER', result: { stars: 2, gold: 300_000 } });
    expect(game.taps).toHaveLength(1);
    expect(getIntent(db, key)).toMatchObject({ status: 'APPLIED', verdict_source: 'LEDGER', lease_epoch: 1 });
    const rec = getEvents(db, { runId }).find((e) => e.type === 'INTENT_RECONCILED');
    expect(rec?.payload).toMatchObject({ intentKey: key, verdict: 'APPLIED', source: 'LEDGER' });
    expect(ex2.facts().reconcile).toEqual([expect.objectContaining({ intentKey: key, verdict: 'APPLIED', source: 'LEDGER' })]);
  });

  it('not found + requiredScreen still showing → NOT_APPLIED, one same-key re-send → APPLIED', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    game.dropNextTap = true; // frozen: accepted:false, screen stays MATCH_FOUND
    const out = await exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'MATCH_FOUND'] });
    expect(out).toMatchObject({ verdict: 'APPLIED', source: 'RESPONSE' });
    expect(game.taps.map((t) => t.key)).toEqual([key, key]);
    const verdicts = getEvents(db, { runId }).filter((e) => e.type === 'INTENT_RECONCILED').map((e) => (e.payload as { verdict: string }).verdict);
    expect(verdicts).toEqual(['NOT_APPLIED']);
  });

  it('a second failed re-send gives GAME_STATE (bounded), intent NOT_APPLIED', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    let drops = 2;
    const orig = game.tapSequence.bind(game);
    game.tapSequence = async (p, o) => { if (drops-- > 0) game.dropNextTap = true; return orig(p, o); };
    await expect(exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'MATCH_FOUND'] }))
      .rejects.toBeInstanceOf(GameStateError);
    expect(getIntent(db, intentKeyOf(step.step_key, 0))?.status).toBe('NOT_APPLIED');
    expect(game.taps).toHaveLength(2);
  });

  it('not found + HOME + BATTLE_START → NOT_APPLIED + base lost → ResearchNeeded', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    game.tapSequence = async (p, o) => { game.taps.push({ target: 'FIELD', points: p, key: o.intentKey, intentStatusAtTap: 'INTENT' }); game.screen = 'HOME'; return { accepted: false, applied: false, replayed: false, action: null, target: null }; };
    await expect(exec(step).irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE'] }))
      .rejects.toBeInstanceOf(ResearchNeeded);
    expect(getIntent(db, intentKeyOf(step.step_key, 0))?.status).toBe('NOT_APPLIED');
  });

  it('ensure(["MATCH_FOUND"]) returning HOME before BATTLE_START → ResearchNeeded without recording intent or tapping', async () => {
    game.screen = 'HOME';
    const step = stepFor('deploy', 'deploy_pattern');
    const ex = exec(step, { ensure: screenFsm({ reloadMs: 100 }) });
    await expect(ex.irreversible({ action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE'] }))
      .rejects.toBeInstanceOf(ResearchNeeded);
    expect(getIntent(db, intentKeyOf(step.step_key, 0))).toBeUndefined();
    expect(game.taps).toHaveLength(0);
  });

  it('not found + HOME + TRAIN → NOT_APPLIED → GAME_STATE (re-run the step from the top)', async () => {
    game.screen = 'ARMY';
    const step = stepFor('train', 'train_army');
    game.tap = async (p, o) => { game.taps.push({ target: 'ARMY_TRAIN', points: [p], key: o?.intentKey ?? null, intentStatusAtTap: 'INTENT' }); game.screen = 'HOME'; return { accepted: false, applied: false, replayed: false, action: null, target: null }; };
    await expect(exec(step).irreversible({ action: 'TRAIN', button: 'ARMY_TRAIN', requiredScreen: 'ARMY', expectAfter: ['ARMY', 'GEM_CONFIRM', 'HOME'] }))
      .rejects.toBeInstanceOf(GameStateError);
    expect(getIntent(db, intentKeyOf(step.step_key, 0))?.status).toBe('NOT_APPLIED');
  });

  it('ledger unsupported (ADB) + IN_BATTLE for BATTLE_START → APPLIED from SCREEN', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    const a = { action: 'BATTLE_START' as const, points, requiredScreen: 'MATCH_FOUND' as const, expectAfter: ['IN_BATTLE' as const] };
    await expect(exec(step, { chaos: async (p) => { if (p === 'AFTER_ACTION_BEFORE_CHECKPOINT') throw new Error('kill'); } }).irreversible(a)).rejects.toThrow('kill');
    game.ledgerSupported = false;
    const out = await exec(step).irreversible(a);
    expect(out).toMatchObject({ verdict: 'APPLIED', source: 'SCREEN' });
    expect(getIntent(db, key)).toMatchObject({ status: 'APPLIED', verdict_source: 'SCREEN' });
  });

  it('ledger unsupported + gold dropped by WALL_COST → APPLIED from SCREEN', async () => {
    game.screen = 'HOME';
    game.values = { 'home.gold': 1_200_000 };
    const step = stepFor('walls', 'wall_dump');
    const a = { action: 'WALL_UPGRADE' as const, button: 'HOME_WALL' as const, requiredScreen: 'HOME' as const, expectAfter: ['HOME' as const] };
    await expect(exec(step, { chaos: async (p) => { if (p === 'AFTER_ACTION_BEFORE_CHECKPOINT') throw new Error('kill'); } }).irreversible(a)).rejects.toThrow('kill');
    game.ledgerSupported = false;
    const out = await exec(step).irreversible(a);
    expect(out).toMatchObject({ verdict: 'APPLIED', source: 'SCREEN' });
    expect(game.taps).toHaveLength(1);
  });

  it('anything else → AMBIGUOUS → Uncertain; an AMBIGUOUS intent is never tapped again', async () => {
    const step = stepFor('deploy', 'deploy_pattern');
    const key = intentKeyOf(step.step_key, 0);
    const a = { action: 'BATTLE_START' as const, points, requiredScreen: 'MATCH_FOUND' as const, expectAfter: ['IN_BATTLE' as const, 'ARMY' as const] };
    await expect(exec(step, { chaos: async (p) => { if (p === 'AFTER_ACTION_BEFORE_CHECKPOINT') throw new Error('kill'); } }).irreversible(a)).rejects.toThrow('kill');
    game.ledger.delete(key);   // ledger says "not found"…
    game.screen = 'ARMY';      // …and the screen proves nothing
    await expect(exec(step).irreversible(a)).rejects.toBeInstanceOf(Uncertain);
    expect(getIntent(db, key)?.status).toBe('AMBIGUOUS');
    await expect(exec(step).irreversible(a)).rejects.toBeInstanceOf(Uncertain);
    expect(game.taps).toHaveLength(1);
  });

  it('wall_dump uses a0, a1… so each wall gets its own key', async () => {
    game.screen = 'HOME';
    const step = stepFor('walls', 'wall_dump');
    const ex = exec(step);
    for (const n of [0, 1]) {
      await ex.irreversible({ action: 'WALL_UPGRADE', button: 'HOME_WALL', requiredScreen: 'HOME', expectAfter: ['HOME'], n });
    }
    expect(game.taps.map((t) => t.key)).toEqual([intentKeyOf(step.step_key, 0), intentKeyOf(step.step_key, 1)]);
  });
});

// ---------------------------------------------------------------------------
// A-08: the screen FSM wired into the executor (ensure → FSM; FSM taps pass the gate)
// ---------------------------------------------------------------------------

describe('ensure() through the screen FSM (A-08)', () => {
  it('ARMY → HOME via ARMY_CLOSE: SCREEN_RECOVERY + a gated TAP_SENT', async () => {
    game.screen = 'ARMY';
    const ex = exec(stepFor('verify', 'verify_army'), { ensure: screenFsm({ reloadMs: 100 }) });
    expect((await ex.ensure(['HOME'])).screen).toBe('HOME');
    expect(game.taps.map((t) => t.target)).toEqual(['ARMY_CLOSE']);
    expect(types()).toEqual(expect.arrayContaining(['SCREEN_RECOVERY', 'TAP_SENT']));
    expect(ex.facts().guardrails!.map((d) => d.rule)).toEqual(expect.arrayContaining(['FORBIDDEN_TARGET', 'PRE_ACTION_SCREEN_ASSERTION', 'NAMED_TARGET_ONLY', 'TAP_RATE_LIMIT']));
  });

  it('GEM_CONFIRM → GEM_CANCEL with GUARDRAIL_BLOCKED and a queued GUARDRAIL_TRIGGERED alert', async () => {
    game.screen = 'GEM_CONFIRM';
    const ex = exec(stepFor('train', 'train_army'), { ensure: screenFsm({ reloadMs: 100 }) });
    expect((await ex.ensure(['ARMY'])).screen).toBe('ARMY');
    expect(game.taps.map((t) => t.target)).toEqual(['GEM_CANCEL']);
    const ev = getEvents(db, { runId });
    expect(ev.find((e) => e.type === 'GUARDRAIL_BLOCKED')?.payload).toMatchObject({ rule: 'ZERO_GEM_SPEND_LOCK' });
    expect(ev.find((e) => e.type === 'SCREEN_RECOVERY')?.payload).toMatchObject({ from: 'GEM_CONFIRM', action: 'TAP_CANCEL_GEM' });
    expect(types()).toContain('WEBHOOK_QUEUED');
  });

  it('restartApp() resets the cached observation', async () => {
    game.screen = 'ARMY';
    const ex = exec(stepFor('verify', 'verify_army'));
    await ex.observe();
    await ex.restartApp();
    expect((await ex.observe()).screen).toBe('HOME');
  });
});
