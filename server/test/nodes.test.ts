/**
 * A-07: node handlers (PRD.md v1.1 §7.9) against a scripted Exec. engine.db and the repo are real (wall_dump counts
 * the step's APPLIED intents; delay reads the step row). The full stack against the real game is in adapter.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STORAGE_CAP, WALL_COST, deployPointToPixel, type Pt } from '../../shared/game-contract';
import {
  EMPTY_RUN_CONTEXT,
  WorkflowTemplate,
  type ButtonId,
  type GuardrailDecision,
  type GuardrailRule,
  type NodeConfig,
  type Observation,
  type RunContext,
  type SandboxResult,
  type ScriptInput,
  type ScreenId,
} from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { GameStateError, GuardrailViolation } from '../src/engine/errors';
import type { Exec, IntentOutcome, IrreversibleAction } from '../src/engine/executor';
import { createNodeHandlers, evaluateCondition, stepSeed, type EngineExec } from '../src/engine/nodes';
import type { Cursor, HandlerInput, NodeResult } from '../src/engine/walker';
import {
  claimRun,
  commitStep,
  createRun,
  createWorkflow,
  getEvents,
  getRun,
  getStep,
  markRunning,
  publishWorkflow,
  recordIntent,
  resolveIntent,
  startStep,
  type Claim,
  type StepRow,
} from '../src/repo';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T1 = WorkflowTemplate.parse(JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')));
const T0 = 1_700_000_000_000;

let dir: string;
let db: DB;
let claim: Claim;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a07-'));
  db = openEngineDb(join(dir, 'engine.db'));
  createWorkflow(db, { id: 'wf', name: 'wf', draft: T1.definition, guardrails: T1.guardrails }, T0);
  publishWorkflow(db, 'wf', T0);
  createRun(db, { workflowId: 'wf', triggerKind: 'MANUAL', triggerKey: 'k' }, T0);
  claim = claimRun(db, { workerId: 'w', pid: 1 }, T0, 4000)!;
  markRunning(db, claim, T0);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Scripted Exec: a tiny screen model + the FSM moves the handlers rely on
// ---------------------------------------------------------------------------

type Values = Record<string, number>;

class FakeExec implements Exec, EngineExec {
  screen: ScreenId = 'HOME';
  values: Partial<Record<ScreenId, Values>> = {
    HOME: { 'home.gold': 2_000_000, 'home.elixir': 1_600_000, 'home.dark': 20_000, 'home.gems': 500, 'home.trophies': 2000 },
    ARMY: { 'army.percent': 100 },
    MATCH_FOUND: { 'match.gold': 500_000, 'match.elixir': 450_000, 'match.dark': 1_000 },
    BATTLE_END: { 'end.stars': 2, 'end.gold': 300_000, 'end.elixir': 280_000, 'end.dark': 900, 'end.trophies': 17 },
  };
  collectorsFull = 2;
  spellsReady = true;
  trophySign: '+' | '-' = '+';
  frame = 0;
  calls: string[] = [];
  decisions: GuardrailDecision[] = [];
  /** called on every observe() inside waitFor (simulates time passing) */
  onPoll: (() => void) | null = null;
  /** result of irreversible(); default APPLIED by RESPONSE */
  onIrreversible: (a: IrreversibleAction) => IntentOutcome = (a) => ({
    intentKey: `k/a${a.n ?? 0}`, verdict: 'APPLIED', source: 'RESPONSE', result: null, replayed: false,
  });
  /** screen after an applied irreversible */
  afterIrreversible: Partial<Record<IrreversibleAction['action'], ScreenId>> = { TRAIN: 'ARMY', BATTLE_START: 'BATTLE_END', WALL_UPGRADE: 'HOME' };

  facts() { return { guardrails: this.decisions, reconcile: [] }; }

  async observe(): Promise<Observation> {
    const v = this.values[this.screen] ?? {};
    return {
      screen: this.screen, confidence: 1, frameSha: `sha-${this.screen}-${this.frame}`, dhash: '0000000000000000',
      values: { ...v },
      collectorsFull: this.screen === 'MATCH_FOUND' ? this.collectorsFull : null,
      spellsReady: this.screen === 'ARMY' ? this.spellsReady : null,
      trophySign: this.screen === 'BATTLE_END' ? this.trophySign : null,
      at: T0,
    };
  }

  async ensure(expected: ScreenId[]): Promise<Observation> {
    this.calls.push(`ensure:${expected.join('|')}`);
    if (!expected.includes(this.screen)) {
      if (expected.includes('ARMY') && this.screen === 'HOME') this.screen = 'ARMY';
      else if (expected.includes('HOME') && ['ARMY', 'BATTLE_END', 'MATCH_FOUND'].includes(this.screen)) this.screen = 'HOME';
      else throw new GameStateError(`fake FSM: ${this.screen} → ${expected.join('|')}`);
    }
    return this.observe();
  }

  async navigate(button: ButtonId, expectAfter: ScreenId[]): Promise<Observation> {
    this.calls.push(`navigate:${button}`);
    const to: Partial<Record<ButtonId, ScreenId>> = {
      HOME_ARMY: 'ARMY', ARMY_CLOSE: 'HOME', HOME_ATTACK: 'MATCH_FOUND', MATCH_NEXT: 'MATCH_FOUND', MATCH_END: 'HOME', END_RETURN_HOME: 'HOME',
    };
    this.screen = to[button] ?? this.screen;
    this.frame++;
    const o = await this.observe();
    if (!expectAfter.includes(o.screen)) throw new GameStateError(`fake navigate: ${o.screen}`);
    return o;
  }

  async irreversible(a: IrreversibleAction): Promise<IntentOutcome> {
    this.calls.push(`irreversible:${a.action}:${a.n ?? 0}`);
    const out = this.onIrreversible(a);
    this.screen = this.afterIrreversible[a.action] ?? this.screen;
    if (a.action === 'WALL_UPGRADE') this.values.HOME!['home.gold']! -= WALL_COST;
    this.lastIrreversible = a;
    return out;
  }
  lastIrreversible: IrreversibleAction | null = null;

  async waitFor(pred: (o: Observation) => boolean, timeoutMs: number): Promise<Observation> {
    this.calls.push(`waitFor:${timeoutMs}`);
    for (let i = 0; i < 10; i++) {
      const o = await this.observe();
      if (pred(o)) return o;
      this.onPoll?.();
    }
    throw new GameStateError(`fake waitFor timed out (${timeoutMs} ms)`);
  }

  guard(rule: GuardrailRule, passed: boolean, detail: string): void {
    this.decisions.push({ rule, passed, detail, at: T0 });
    if (!passed) throw new GuardrailViolation(rule, detail);
  }
}

const village = (over: Partial<NonNullable<RunContext['village']>> = {}): NonNullable<RunContext['village']> => ({
  gold: 2_000_000, elixir: 1_600_000, dark: 20_000, gems: 500, trophies: 2000,
  goldStoragePct: 25, elixirStoragePct: 20, ...over,
});

function stepFor(nodeId: string, kind: NodeConfig['kind'], raid = 1, search = 0): StepRow {
  return startStep(db, claim, { node: { id: nodeId, kind, label: nodeId }, raidIndex: raid, searchAttempt: search }, T0);
}

interface Call { exec?: FakeExec; ctx?: RunContext; cur?: Partial<Cursor>; now?: number; step?: StepRow; config: NodeConfig; deps?: Parameters<typeof createNodeHandlers>[0] }
async function run(c: Call): Promise<NodeResult & { exec: FakeExec }> {
  const exec = c.exec ?? new FakeExec();
  const ctx = c.ctx ?? { ...EMPTY_RUN_CONTEXT, gemsAtStart: 500, village: village() };
  const node = { id: c.config.kind === 'trigger' ? 'start' : `n_${c.config.kind}`, label: c.config.kind, position: { x: 0, y: 0 }, config: c.config };
  const step = c.step ?? stepFor(node.id, c.config.kind, c.cur?.raid ?? 1, c.cur?.search ?? 0);
  const cur: Cursor = { nodeId: node.id, raid: 1, search: 0, skips: 0, ctx, ...c.cur };
  const handlers = createNodeHandlers(c.deps ?? { db });
  const input: HandlerInput<EngineExec> = {
    exec, ctx, node, step, cur, g: T1.guardrails, claim, run: getRun(db, claim.runId)!, now: c.now ?? T0,
  };
  const r = await handlers[c.config.kind](input);
  return { ...r, exec };
}

// ---------------------------------------------------------------------------

describe('trigger, loop, notify', () => {
  it('trigger → out', async () => {
    expect((await run({ config: { kind: 'trigger' } })).branch).toBe('out');
  });
  it('loop: raid < count → loop, else done', async () => {
    expect((await run({ config: { kind: 'loop', count: 10 }, cur: { raid: 3 } })).branch).toBe('loop');
    expect((await run({ config: { kind: 'loop', count: 10 }, cur: { raid: 10 } })).branch).toBe('done');
  });
  it('notify: output {title, message} and a CUSTOM alert for the commit', async () => {
    const r = await run({ config: { kind: 'notify', title: 'Done', message: '10 raids' } });
    expect(r).toMatchObject({ branch: 'out', output: { title: 'Done', message: '10 raids' } });
    expect(r.alerts).toEqual([{ kind: 'CUSTOM', title: 'Done', description: '10 raids', fields: [] }]);
  });
});

describe('read_village', () => {
  it('ensures HOME and reads the HUD into ctx.village (storage % of STORAGE_CAP)', async () => {
    const exec = new FakeExec();
    exec.screen = 'ARMY';
    const r = await run({ exec, config: { kind: 'read_village' }, ctx: EMPTY_RUN_CONTEXT });
    expect(exec.calls[0]).toBe('ensure:HOME');
    expect(r.ctxPatch?.village).toEqual({
      gold: 2_000_000, elixir: 1_600_000, dark: 20_000, gems: 500, trophies: 2000,
      goldStoragePct: Math.round((100 * 2_000_000) / STORAGE_CAP), elixirStoragePct: Math.round((100 * 1_600_000) / STORAGE_CAP),
    });
    expect(r.obsAfter?.screen).toBe('HOME');
  });
  it('an unreadable HUD region is a GAME_STATE error', async () => {
    const exec = new FakeExec();
    delete exec.values.HOME!['home.gems'];
    await expect(run({ exec, config: { kind: 'read_village' } })).rejects.toBeInstanceOf(GameStateError);
  });
});

describe('verify_army', () => {
  it('opens ARMY, reads percent + spells, closes, branch ready', async () => {
    const r = await run({ config: { kind: 'verify_army', requireSpells: true, waitForReadyMs: 15_000 } });
    expect(r.branch).toBe('ready');
    expect(r.ctxPatch?.army).toEqual({ percent: 100, spellsReady: true });
    expect(r.exec.calls).toEqual(['ensure:ARMY', 'waitFor:15000', 'navigate:ARMY_CLOSE']);
    expect(r.exec.screen).toBe('HOME');
  });
  it('not ready within waitForReadyMs → not_ready (still closes)', async () => {
    const exec = new FakeExec();
    exec.values.ARMY = { 'army.percent': 40 };
    const r = await run({ exec, config: { kind: 'verify_army', requireSpells: true, waitForReadyMs: 1000 } });
    expect(r.branch).toBe('not_ready');
    expect(r.ctxPatch?.army).toEqual({ percent: 40, spellsReady: true });
    expect(exec.calls.at(-1)).toBe('navigate:ARMY_CLOSE');
  });
  it('spells not ready only matter when requireSpells', async () => {
    const exec = new FakeExec();
    exec.spellsReady = false;
    expect((await run({ exec, config: { kind: 'verify_army', requireSpells: false, waitForReadyMs: 0 } })).branch).toBe('ready');
    const exec2 = new FakeExec();
    exec2.spellsReady = false;
    expect((await run({ exec: exec2, config: { kind: 'verify_army', requireSpells: true, waitForReadyMs: 0 } })).branch).toBe('not_ready');
  });
});

describe('train_army', () => {
  it('percent < 100: TRAIN intent on ARMY, waits until ready, closes', async () => {
    const exec = new FakeExec();
    exec.values.ARMY = { 'army.percent': 60 };
    exec.onPoll = () => { exec.values.ARMY = { 'army.percent': 100 }; };
    const r = await run({ exec, config: { kind: 'train_army', waitUntilReady: true, timeoutMs: 15_000 } });
    expect(exec.lastIrreversible).toMatchObject({ action: 'TRAIN', button: 'ARMY_TRAIN', requiredScreen: 'ARMY', expectAfter: ['ARMY', 'GEM_CONFIRM'] });
    expect(exec.calls).toEqual(['ensure:ARMY', 'irreversible:TRAIN:0', 'ensure:ARMY', 'waitFor:15000', 'ensure:ARMY', 'navigate:ARMY_CLOSE']);
    expect(r).toMatchObject({ branch: 'out', ctxPatch: { army: { percent: 100, spellsReady: true } } });
  });
  it('percent already 100: no tap', async () => {
    const r = await run({ config: { kind: 'train_army', waitUntilReady: true, timeoutMs: 15_000 } });
    expect(r.exec.calls.some((c) => c.startsWith('irreversible'))).toBe(false);
  });
  it('never ready within timeoutMs → GAME_STATE', async () => {
    const exec = new FakeExec();
    exec.values.ARMY = { 'army.percent': 60 };
    await expect(run({ exec, config: { kind: 'train_army', waitUntilReady: true, timeoutMs: 2000 } })).rejects.toBeInstanceOf(GameStateError);
  });
});

describe('search_match', () => {
  it('from HOME: trophy floor, ATTACK, wait for MATCH_FOUND, read base', async () => {
    const r = await run({ config: { kind: 'search_match' } });
    expect(r.exec.decisions.map((d) => [d.rule, d.passed])).toEqual([['MIN_TROPHY_FLOOR', true]]);
    expect(r.exec.calls).toEqual(['ensure:MATCH_FOUND|HOME', 'navigate:HOME_ATTACK', 'waitFor:5000']);
    expect(r.ctxPatch?.base).toEqual({ gold: 500_000, elixir: 450_000, dark: 1_000, collectorsFull: 2, deadBase: true });
    expect(r.raidDelta).toEqual({ searches: 1 });
  });
  it('already on MATCH_FOUND: only reads the base', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    exec.collectorsFull = 1;
    const r = await run({ exec, config: { kind: 'search_match' } });
    expect(exec.calls).toEqual(['ensure:MATCH_FOUND|HOME']);
    expect(r.ctxPatch?.base?.deadBase).toBe(false);
  });
  it('trophies below the floor → MIN_TROPHY_FLOOR before any tap', async () => {
    const exec = new FakeExec();
    await expect(run({ exec, config: { kind: 'search_match' }, ctx: { ...EMPTY_RUN_CONTEXT, village: village({ trophies: 1500 }) } }))
      .rejects.toMatchObject({ rule: 'MIN_TROPHY_FLOOR' });
    expect(exec.calls).toEqual([]);
  });
  it('no village yet: reads HOME first and patches it', async () => {
    const r = await run({ config: { kind: 'search_match' }, ctx: EMPTY_RUN_CONTEXT });
    expect(r.exec.calls[0]).toBe('ensure:HOME');
    expect(r.ctxPatch?.village?.trophies).toBe(2000);
  });
});

describe('condition', () => {
  const ctx: RunContext = {
    ...EMPTY_RUN_CONTEXT, village: village(),
    base: { gold: 500_000, elixir: 450_000, dark: 1_000, collectorsFull: 2, deadBase: true },
  };
  it('T1 loot rule + requireDeadBase → yes, with evaluations', () => {
    const r = evaluateCondition({ kind: 'condition', mode: 'all', rules: [{ metric: 'base.goldPlusElixir', op: '>', value: 800_000 }], requireDeadBase: true }, ctx, { raid: 1, search: 0 });
    expect(r.branch).toBe('yes');
    expect(r.evaluations).toEqual([
      { metric: 'base.goldPlusElixir', op: '>', value: 800_000, actual: 950_000, pass: true },
      { metric: 'base.collectorsFull', op: '>=', value: 2, actual: 2, pass: true },
    ]);
  });
  it('a missing value counts as false; mode any; raidIndex/searchAttempt metrics', () => {
    const noBase = { ...ctx, base: null };
    expect(evaluateCondition({ kind: 'condition', mode: 'all', rules: [{ metric: 'base.gold', op: '>=', value: 0 }], requireDeadBase: false }, noBase, { raid: 1, search: 0 }))
      .toMatchObject({ branch: 'no', evaluations: [{ actual: null, pass: false }] });
    expect(evaluateCondition({ kind: 'condition', mode: 'any', rules: [
      { metric: 'base.gold', op: '>', value: 9e9 }, { metric: 'searchAttempt', op: '==', value: 4 },
    ], requireDeadBase: false }, ctx, { raid: 2, search: 4 }).branch).toBe('yes');
    expect(evaluateCondition({ kind: 'condition', mode: 'all', rules: [{ metric: 'village.goldStoragePct', op: '<', value: 20 }], requireDeadBase: false }, ctx, { raid: 1, search: 0 }).branch).toBe('no');
  });
  it('requireDeadBase fails a live base even when the rules pass', async () => {
    const r = await run({ config: { kind: 'condition', mode: 'all', rules: [], requireDeadBase: true }, ctx: { ...ctx, base: { ...ctx.base!, collectorsFull: 1, deadBase: false } } });
    expect(r.branch).toBe('no');
    expect(r.exec.calls).toEqual([]); // pure: no screen access
  });
});

describe('script_condition', () => {
  const ok: SandboxResult = { ok: true, verdict: 'yes', reason: 'rich', logs: [], durationMs: 3 };
  it('branch = the sandbox verdict; sandbox result stored', async () => {
    const seen: ScriptInput[] = [];
    const r = await run({ config: { kind: 'script_condition', code: 'return {verdict:"yes"}' }, cur: { raid: 2, search: 3 }, deps: { db, runScript: async (_c, i) => { seen.push(i); return ok; } } });
    expect(r).toMatchObject({ branch: 'yes', sandbox: ok });
    const step = getStep(db, claim.runId, 2, 3, 'n_script_condition')!;
    expect(seen[0]).toMatchObject({ raidIndex: 2, searchAttempt: 3, now: step.started_at, seed: stepSeed(step.step_key) });
  });
  it('the commit records SANDBOX_EVALUATED with the verdict and error class', async () => {
    const r = await run({ config: { kind: 'script_condition', code: 'x' } });
    const step = getStep(db, claim.runId, 1, 0, 'n_script_condition')!;
    commitStep(db, claim, step, r, { nodeId: null, raidIndex: 1, searchAttempt: 0, consecutiveSkips: 0, context: EMPTY_RUN_CONTEXT }, T0);
    const ev = getEvents(db, { runId: claim.runId }).filter((e) => e.type === 'SANDBOX_EVALUATED');
    expect(ev.map((e) => e.payload)).toEqual([expect.objectContaining({ ok: false, verdict: 'no', errorClass: 'SANDBOX_CRASH' })]);
  });
  it('fail-closed: no sandbox wired, or the runner throws → no', async () => {
    const a = await run({ config: { kind: 'script_condition', code: 'x' } });
    expect(a.branch).toBe('no');
    expect(a.sandbox).toMatchObject({ ok: false, verdict: 'no' });
    const b = await run({ config: { kind: 'script_condition', code: 'x' }, deps: { db, runScript: async () => { throw new Error('boom'); } } });
    expect(b.branch).toBe('no');
    expect(b.sandbox?.error?.message).toContain('boom');
  });
});

describe('click_next', () => {
  it('skip guard, NEXT, waits for a new MATCH_FOUND frame, skipsInc 1', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    const r = await run({ exec, config: { kind: 'click_next' }, cur: { skips: 3 } });
    expect(exec.decisions.map((d) => [d.rule, d.passed])).toEqual([['MAX_CONSECUTIVE_SKIPS', true]]);
    expect(exec.calls).toEqual(['ensure:MATCH_FOUND|HOME', 'navigate:MATCH_NEXT', 'waitFor:5000']);
    expect(r).toMatchObject({ branch: 'out', skipsInc: 1, raidDelta: { skips: 1 } });
  });
  it('a reload left us on HOME: searches again instead of failing', async () => {
    const exec = new FakeExec();
    exec.screen = 'HOME';
    const r = await run({ exec, config: { kind: 'click_next' }, cur: { skips: 3 } });
    expect(exec.calls).toContain('navigate:HOME_ATTACK');
    expect(exec.calls).not.toContain('navigate:MATCH_NEXT');
    expect(r).toMatchObject({ branch: 'out', skipsInc: 1 });
  });
  it('at the cap: taps MATCH_END (back HOME) and aborts with MAX_CONSECUTIVE_SKIPS', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    await expect(run({ exec, config: { kind: 'click_next' }, cur: { skips: T1.guardrails.maxConsecutiveSkips } }))
      .rejects.toMatchObject({ rule: 'MAX_CONSECUTIVE_SKIPS' });
    expect(exec.calls).toContain('navigate:MATCH_END');
    expect(exec.calls).not.toContain('navigate:MATCH_NEXT');
    expect(exec.screen).toBe('HOME');
  });
});

describe('deploy_pattern', () => {
  const points = [{ u: 0, v: 0 }, { u: 0.5, v: 1 }];
  it('one BATTLE_START intent with mapped points; result from BATTLE_END OCR + sign', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    exec.trophySign = '-';
    const r = await run({ exec, config: { kind: 'deploy_pattern', patternName: 'p', points }, deps: { db, battleTimeoutMs: 7000 } });
    expect(exec.lastIrreversible).toEqual({
      action: 'BATTLE_START', points: points.map(deployPointToPixel) satisfies Pt[], requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END'],
    });
    expect(exec.calls).toEqual(['irreversible:BATTLE_START:0', 'ensure:BATTLE_END|HOME']);
    expect(r.ctxPatch?.lastBattle).toEqual({ gold: 300_000, elixir: 280_000, dark: 900, trophiesDelta: -17, stars: 2 });
    expect(r.raidDelta).toEqual({ lootGold: 300_000, lootElixir: 280_000, lootDark: 900, trophiesDelta: -17, stars: 2 });
  });
  it('back on HOME (reload after the battle): uses the ledger result', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    exec.afterIrreversible.BATTLE_START = 'HOME';
    exec.onIrreversible = () => ({
      intentKey: 'k/a0', verdict: 'APPLIED', source: 'LEDGER', replayed: false,
      result: { destruction: 71, stars: 1, gold: 120_000, elixir: 110_000, dark: 300, trophiesDelta: 9 },
    });
    const r = await run({ exec, config: { kind: 'deploy_pattern', patternName: 'p', points } });
    expect(r.ctxPatch?.lastBattle).toEqual({ gold: 120_000, elixir: 110_000, dark: 300, trophiesDelta: 9, stars: 1 });
  });
  it('back on HOME after a RESPONSE verdict (no result yet): re-calls irreversible() for the ledger result', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    exec.afterIrreversible.BATTLE_START = 'HOME';
    let calls = 0;
    exec.onIrreversible = () => ({
      intentKey: 'k/a0', verdict: 'APPLIED', source: 'RESPONSE', replayed: false,
      result: ++calls === 1 ? null : { destruction: 50, stars: 1, gold: 10, elixir: 20, dark: 3, trophiesDelta: -4 },
    });
    const r = await run({ exec, config: { kind: 'deploy_pattern', patternName: 'p', points } });
    expect(exec.calls.filter((c) => c.startsWith('irreversible'))).toHaveLength(2);
    expect(r.ctxPatch?.lastBattle).toEqual({ gold: 10, elixir: 20, dark: 3, trophiesDelta: -4, stars: 1 });
  });
  it('trophy floor runs before the deploy', async () => {
    const exec = new FakeExec();
    exec.screen = 'MATCH_FOUND';
    await expect(run({ exec, config: { kind: 'deploy_pattern', patternName: 'p', points }, ctx: { ...EMPTY_RUN_CONTEXT, village: village({ trophies: 10 }) } }))
      .rejects.toBeInstanceOf(GuardrailViolation);
    expect(exec.lastIrreversible).toBeNull();
  });
});

describe('return_home', () => {
  it('reads the village, counts gems spent, retrains without waiting, closes ARMY', async () => {
    const exec = new FakeExec();
    exec.screen = 'BATTLE_END';
    exec.values.ARMY = { 'army.percent': 30 };
    exec.values.HOME!['home.gems'] = 490;
    const r = await run({ exec, config: { kind: 'return_home', retrain: true } });
    expect(exec.calls).toEqual(['ensure:HOME', 'ensure:ARMY', 'irreversible:TRAIN:0', 'ensure:ARMY', 'navigate:ARMY_CLOSE']);
    expect(r.raidDelta).toEqual({ gemsSpent: 10 });
    expect(r.ctxPatch?.village?.gems).toBe(490);
    expect(r.ctxPatch?.army).toEqual({ percent: 30, spellsReady: true });
  });
  it('retrain false: only HOME', async () => {
    const exec = new FakeExec();
    exec.screen = 'BATTLE_END';
    const r = await run({ exec, config: { kind: 'return_home', retrain: false } });
    expect(exec.calls).toEqual(['ensure:HOME']);
    expect(r.raidDelta).toEqual({ gemsSpent: 0 });
  });
});

describe('wall_dump', () => {
  it('upgrades while gold − WALL_COST ≥ keepGoldAbove, checking each drop', async () => {
    const r = await run({ config: { kind: 'wall_dump', keepGoldAbove: 1_000_000, maxWalls: 5 } });
    expect(r.exec.calls.filter((c) => c.startsWith('irreversible'))).toEqual(['irreversible:WALL_UPGRADE:0', 'irreversible:WALL_UPGRADE:1']);
    expect(r.exec.lastIrreversible).toMatchObject({ button: 'HOME_WALL', requiredScreen: 'HOME', expectAfter: ['HOME'], n: 1 });
    expect(r.raidDelta).toEqual({ wallsUpgraded: 2 });
    expect(r.ctxPatch?.village?.gold).toBe(1_000_000);
  });
  it('maxWalls caps it', async () => {
    const exec = new FakeExec();
    exec.values.HOME!['home.gold'] = 6_000_000;
    const r = await run({ exec, config: { kind: 'wall_dump', keepGoldAbove: 0, maxWalls: 3 } });
    expect(r.raidDelta).toEqual({ wallsUpgraded: 3 });
  });
  it('resume-safe: APPLIED intents already recorded for the step count toward maxWalls', async () => {
    const step = stepFor('n_wall_dump', 'wall_dump');
    recordIntent(db, claim, { step, n: 0, action: 'WALL_UPGRADE', target: 'HOME_WALL', points: [{ x: 880, y: 480 }] }, T0);
    resolveIntent(db, claim, `${step.step_key}/a0`, { status: 'APPLIED', verdictSource: 'RESPONSE', replayed: false, result: null }, T0);
    const exec = new FakeExec();
    exec.values.HOME!['home.gold'] = 6_000_000;
    const r = await run({ exec, step, config: { kind: 'wall_dump', keepGoldAbove: 0, maxWalls: 3 } });
    expect(exec.calls.filter((c) => c.startsWith('irreversible'))).toEqual(['irreversible:WALL_UPGRADE:1', 'irreversible:WALL_UPGRADE:2']);
    expect(r.raidDelta).toEqual({ wallsUpgraded: 3 });
  });
  it('gold that did not drop by exactly WALL_COST after a RESPONSE verdict → GAME_STATE', async () => {
    const exec = new FakeExec();
    exec.irreversible = async (a) => { exec.calls.push(`irreversible:${a.action}`); return { intentKey: 'k', verdict: 'APPLIED', source: 'RESPONSE', result: null, replayed: false }; };
    await expect(run({ exec, config: { kind: 'wall_dump', keepGoldAbove: 0, maxWalls: 1 } })).rejects.toBeInstanceOf(GameStateError);
  });
});

describe('delay (durable timer)', () => {
  it('stores wakeAt = started_at + ms + seeded jitter and waits; the timer survives re-entry', async () => {
    const step = stepFor('n_delay', 'delay');
    const first = await run({ step, config: { kind: 'delay', ms: 5000, jitterMs: 1000 }, now: T0 + 10 });
    const wakeAt = (first.output as { wakeAt: number }).wakeAt;
    expect(wakeAt).toBeGreaterThanOrEqual(step.started_at + 5000);
    expect(wakeAt).toBeLessThanOrEqual(step.started_at + 6000);
    expect(first.wait).toEqual({ untilMs: wakeAt, reason: 'DELAY' });
    // deterministic per step key
    const again = await run({ step, config: { kind: 'delay', ms: 5000, jitterMs: 1000 }, now: T0 + 20 });
    expect((again.output as { wakeAt: number }).wakeAt).toBe(wakeAt);

    // re-entry after a restart: the row is RUNNING with wakeAt in output_json and a later started_at
    db.prepare(`UPDATE step_executions SET output_json = ?, started_at = ? WHERE id = ?`).run(JSON.stringify({ wakeAt }), T0 + 3000, step.id);
    const reread = db.prepare(`SELECT * FROM step_executions WHERE id = ?`).get(step.id) as StepRow;
    const early = await run({ step: reread, config: { kind: 'delay', ms: 5000, jitterMs: 1000 }, now: wakeAt - 1 });
    expect(early.wait?.untilMs).toBe(wakeAt);
    const due = await run({ step: reread, config: { kind: 'delay', ms: 5000, jitterMs: 1000 }, now: wakeAt });
    expect(due.wait).toBeUndefined();
    expect(due.branch).toBe('out');
  });
});

describe('createNodeHandlers', () => {
  it('has a handler for every NodeKind', () => {
    const h = createNodeHandlers({ db });
    expect(Object.keys(h).sort()).toEqual([
      'click_next', 'condition', 'delay', 'deploy_pattern', 'loop', 'notify', 'read_village', 'return_home',
      'script_condition', 'search_match', 'train_army', 'trigger', 'verify_army', 'wall_dump',
    ]);
  });
});
