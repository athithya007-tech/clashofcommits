/**
 * ActionExecutor: the only path from a node handler to the game (PRD.md v1.1 §7.4) and the intent protocol
 * for irreversible actions with reconciliation (§7.5).
 *
 * - Every tap passes the gate checks first, and each check is recorded as a GuardrailDecision.
 * - An irreversible tap is preceded by a committed `action_intents` row (INTENT) and carries its intent key as the
 *   game's Idempotency-Key; the verdict is written by resolveIntent. A crash between tap and verdict is resolved by
 *   reconcile() from the game ledger and the live screen; it never taps blind.
 * - The sandbox never sees this object.
 */
import {
  BUTTONS,
  FORBIDDEN_TARGETS,
  POPUP_SCREENS,
  WALL_COST,
  buttonCenter,
  rectContains,
  type Pt,
} from '../../../shared/game-contract';
import type {
  ButtonId,
  ChaosPoint,
  GuardrailDecision,
  GuardrailRule,
  Guardrails,
  IntentAction,
  NodeKind,
  Observation,
  ReconcileRecord,
  ReconcileVerdict,
  RunContext,
  ScreenId,
  TapTarget,
  VerdictSource,
} from '../../../shared/types';
import type { DB } from '../db';
import {
  appendLeaseEvent,
  getIntent,
  intentKeyOf,
  recordIntent,
  resolveIntent,
  type Claim,
  type IntentRow,
  type StepFacts,
  type StepRow,
} from '../repo';
import { GameStateError, GuardrailViolation, PermanentError, ResearchNeeded, Uncertain } from './errors';
import type { FsmEvent, FsmHost } from './fsm';
import type { FactSource } from './walker';

// ---------------------------------------------------------------------------
// Adapter surface (§6.8 worker-facing endpoints; A-10 implements it for the mock game and ADB)
// ---------------------------------------------------------------------------

export interface TapResponse {
  accepted: boolean;
  applied: boolean;
  replayed: boolean;
  action: IntentAction | 'NAVIGATE' | null;
  target: TapTarget | null;
  result?: unknown;
}

export type LedgerLookup =
  | { supported: false }
  | { supported: true; found: false }
  | { supported: true; found: true; entry: { key: string; action: string; appliedAt: number; result: unknown } };

export interface ExecAdapter {
  /** GET /screen.png */
  capture(): Promise<Buffer>;
  /** POST /input/tap (+ optional Idempotency-Key) */
  tap(p: Pt, opts?: { intentKey?: string }): Promise<TapResponse>;
  /** POST /input/taps (Idempotency-Key required): one atomic deploy action */
  tapSequence(points: Pt[], opts: { intentKey: string }): Promise<TapResponse>;
  /** GET /ledger/:key; ADB answers { supported: false } */
  lookupIntent(key: string): Promise<LedgerLookup>;
  /** POST /device/restart-app */
  restartApp(): Promise<void>;
}

/** PNG bytes → Observation (A-06 vision/observe.ts). */
export type Observer = (png: Buffer, at: number) => Observation;

// ---------------------------------------------------------------------------
// Exec (§7.4) and outcomes
// ---------------------------------------------------------------------------

export interface IrreversibleAction {
  action: IntentAction;
  button?: ButtonId;
  points?: Pt[];
  requiredScreen: ScreenId;
  expectAfter: ScreenId[];
  n?: number;
  /** Screen-evidence baselines for an ADB reconcile (defaults: ctx.village.gold, ctx.army.percent). */
  evidence?: { goldBefore?: number; armyPercentBefore?: number };
}

export interface IntentOutcome {
  intentKey: string;
  verdict: 'APPLIED';
  source: VerdictSource;
  result: unknown;
  replayed: boolean;
}

export interface Exec {
  observe(): Promise<Observation>;
  ensure(expected: ScreenId[], opts?: { timeoutMs?: number }): Promise<Observation>;
  navigate(button: ButtonId, expectAfter: ScreenId[]): Promise<Observation>;
  irreversible(a: IrreversibleAction): Promise<IntentOutcome>;
  waitFor(pred: (o: Observation) => boolean, timeoutMs: number): Promise<Observation>;
  guard(rule: GuardrailRule, passed: boolean, detail: string): void;
}

/** Sliding 1000 ms window shared by every step of one worker (a deploy batch counts as one tap). */
export class TapRateLimiter {
  private readonly taps: number[] = [];
  /** ms to wait before the next tap is allowed. */
  waitMs(now: number, maxPerSecond: number): number {
    while (this.taps.length && now - this.taps[0]! >= 1000) this.taps.shift();
    return this.taps.length < maxPerSecond ? 0 : 1000 - (now - this.taps[0]!);
  }
  record(now: number): void {
    this.taps.push(now);
  }
}

export interface ExecutorDeps {
  db: DB;
  claim: Claim;
  step: Pick<StepRow, 'id' | 'step_key' | 'raid_index' | 'node_id'>;
  nodeKind: NodeKind;
  /** The run's guardrails snapshot. */
  g: Guardrails;
  /** The walker's current run context (gem-lock baseline, village, army). */
  getCtx(): RunContext;
  adapter: ExecAdapter;
  observer: Observer;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Screen FSM (A-08). Default: poll until one of `expected` shows, else GAME_STATE. */
  ensure?(exec: ActionExecutor, expected: ScreenId[], opts?: { timeoutMs?: number }): Promise<Observation>;
  /** One-shot chaos hook (A-12 engine/chaos.ts). May kill the process. */
  chaos?(point: ChaosPoint, at: { raidIndex: number; nodeKind: NodeKind; intentKey: string }): Promise<void> | void;
  /** Persist a frame (frames store); called for every capture. */
  storeFrame?(png: Buffer, sha: string): void;
  rateLimiter?: TapRateLimiter;
  timeouts?: Partial<{ navigateMs: number; postActionMs: number; ledgerPollMs: number; pollMs: number }>;
}

const DEFAULT_TIMEOUTS = { navigateMs: 5000, postActionMs: 5000, ledgerPollMs: 20_000, pollMs: 300 };
const FRESH_MS = 1000;

const isPopup = (s: ScreenId): boolean => (POPUP_SCREENS as readonly ScreenId[]).includes(s);
const BASE_SCREENS: ScreenId[] = ['HOME', 'ARMY', 'SEARCHING', 'MATCH_FOUND', 'IN_BATTLE', 'BATTLE_END'];

export class ActionExecutor implements Exec, FactSource, FsmHost {
  private readonly decisions: GuardrailDecision[] = [];
  private readonly reconciles: ReconcileRecord[] = [];
  private lastObs: Observation | null = null;
  private lastObsAt = -Infinity;
  private readonly limiter: TapRateLimiter;
  private readonly t: typeof DEFAULT_TIMEOUTS;

  constructor(private readonly d: ExecutorDeps) {
    this.limiter = d.rateLimiter ?? new TapRateLimiter();
    this.t = { ...DEFAULT_TIMEOUTS, ...(d.timeouts ?? {}) };
  }

  facts(): StepFacts {
    return { guardrails: [...this.decisions], reconcile: [...this.reconciles] };
  }

  // -------------------------------------------------------------------------
  // OBSERVE
  // -------------------------------------------------------------------------

  async observe(): Promise<Observation> {
    const png = await this.d.adapter.capture();
    const at = this.d.now();
    const o = this.d.observer(png, at);
    this.d.storeFrame?.(png, o.frameSha);
    if (!this.lastObs || this.lastObs.screen !== o.screen) {
      this.event('SCREEN_OBSERVED', { screen: o.screen, confidence: o.confidence, frameSha: o.frameSha });
    }
    this.lastObs = o;
    this.lastObsAt = at;
    return o;
  }

  async waitFor(pred: (o: Observation) => boolean, timeoutMs: number): Promise<Observation> {
    const start = this.d.now();
    for (;;) {
      const o = await this.observe();
      if (pred(o)) return o;
      if (this.d.now() - start >= timeoutMs) {
        throw new GameStateError(`timed out after ${timeoutMs} ms waiting on screen ${o.screen}`);
      }
      await this.d.sleep(this.t.pollMs);
    }
  }

  async ensure(expected: ScreenId[], opts?: { timeoutMs?: number }): Promise<Observation> {
    if (this.d.ensure) return this.d.ensure(this, expected, opts);
    return this.waitFor((o) => expected.includes(o.screen), opts?.timeoutMs ?? this.t.navigateMs);
  }

  // FsmHost (§7.6): the screen FSM drives the game through this executor, so its taps pass the same gate.
  now(): number {
    return this.d.now();
  }
  sleep(ms: number): Promise<void> {
    return this.d.sleep(ms);
  }
  async restartApp(): Promise<void> {
    await this.d.adapter.restartApp();
    this.lastObs = null;
    this.lastObsAt = -Infinity;
  }
  emit(e: FsmEvent): void {
    this.event(e.type, e.payload, e.alert);
  }

  guard(rule: GuardrailRule, passed: boolean, detail: string): void {
    this.decide(rule, passed, detail);
    if (!passed) throw new GuardrailViolation(rule, detail);
  }

  // -------------------------------------------------------------------------
  // NAVIGATE
  // -------------------------------------------------------------------------

  async navigate(button: ButtonId, expectAfter: ScreenId[]): Promise<Observation> {
    if (BUTTONS[button].policy === 'IRREVERSIBLE') {
      throw new PermanentError(`${button} is irreversible; it must go through irreversible()`);
    }
    const p = buttonCenter(button);
    await this.gate(button, [p], null);
    const resp = await this.d.adapter.tap(p);
    this.tapSent(button, 1, null, resp);
    return this.waitFor((o) => expectAfter.includes(o.screen) || isPopup(o.screen), this.t.navigateMs);
  }

  // -------------------------------------------------------------------------
  // IRREVERSIBLE (§7.5)
  // -------------------------------------------------------------------------

  async irreversible(a: IrreversibleAction): Promise<IntentOutcome> {
    const key = intentKeyOf(this.d.step.step_key, a.n ?? 0);
    const row = getIntent(this.d.db, key);
    if (row?.status === 'APPLIED') return a.action === 'BATTLE_START' ? this.settleBattle(row) : outcomeOf(row);
    if (row?.status === 'INTENT') return this.reconcile(row, a, true);   // we crashed after recording
    if (row?.status === 'AMBIGUOUS') throw new Uncertain(`intent ${key} is AMBIGUOUS; an operator must resolve it`);
    return this.send(a, key, true);
  }

  private async waitForBattleResult(key: string, observeEachTick: boolean): Promise<unknown> {
    const start = this.d.now();
    for (;;) {
      if (observeEachTick) await this.observe();
      const led = await this.d.adapter.lookupIntent(key);
      if (!led.supported) return null;
      if (led.found && led.entry.result !== null) return led.entry.result;
      if (this.d.now() - start >= this.t.ledgerPollMs) {
        throw new GameStateError(`intent ${key}: battle applied but no result after ${this.t.ledgerPollMs} ms`);
      }
      await this.d.sleep(this.t.pollMs);
    }
  }

  /**
   * An APPLIED BATTLE_START whose verdict came from the tap response has no result yet (the battle was still running).
   * Re-calling irreversible() for it polls the ledger until the battle resolves (§7.5: the same polling reconcile does);
   * it never taps. deploy_pattern uses this when a reload put the game back on HOME before BATTLE_END was seen.
   */
  private async settleBattle(row: IntentRow): Promise<IntentOutcome> {
    const out = outcomeOf(row);
    if (out.result !== null) return out;
    const result = await this.waitForBattleResult(row.intent_key, false);
    return result === null ? out : { ...out, result };
  }

  private async send(a: IrreversibleAction, key: string, mayResend: boolean): Promise<IntentOutcome> {
    const { target, points } = targetOf(a);
    const ensured = await this.ensure([a.requiredScreen]);
    if (a.action === 'BATTLE_START' && ensured.screen === 'HOME') {
      throw new ResearchNeeded(`intent ${key}: returned to HOME before deploy; base is lost and no troops were spent`);
    }
    await this.gate(target, points, a);
    const row = recordIntent(this.d.db, this.d.claim, {
      step: this.d.step, n: a.n ?? 0, action: a.action, target, points,
    }, this.d.now());
    await this.chaos('BEFORE_ACTION', key);
    const resp = target === 'FIELD'
      ? await this.d.adapter.tapSequence(points, { intentKey: key })
      : await this.d.adapter.tap(points[0]!, { intentKey: key });
    this.tapSent(target, points.length, key, resp);
    // The worst window: the effect may be applied in the game while our row still says INTENT.
    await this.chaos('AFTER_ACTION_BEFORE_CHECKPOINT', key);
    if (resp.applied || resp.replayed) {
      await this.waitFor((o) => a.expectAfter.includes(o.screen) || isPopup(o.screen), this.t.postActionMs);
      const done = resolveIntent(this.d.db, this.d.claim, key, {
        status: 'APPLIED', verdictSource: 'RESPONSE', replayed: resp.replayed, result: resp.result ?? null,
      }, this.d.now());
      return outcomeOf(done);
    }
    // accepted:false / applied:false (popup, freeze, missed): decide from evidence
    return this.reconcile(row, a, mayResend);
  }

  /** §7.5 reconcile table: the ledger + the live screen decide; never tap blind. */
  private async reconcile(row: IntentRow, a: IrreversibleAction, mayResend: boolean): Promise<IntentOutcome> {
    const key = row.intent_key;
    let obs = await this.observe();
    if (isPopup(obs.screen)) {
      await this.ensure(BASE_SCREENS);
      obs = await this.observe();
    }
    const led = await this.d.adapter.lookupIntent(key);

    if (led.supported && led.found) {
      const result =
        a.action === 'BATTLE_START' && led.entry.result === null
          ? await this.waitForBattleResult(key, true)
          : led.entry.result;
      const finalObs = a.action === 'BATTLE_START' && led.entry.result === null && this.lastObs ? this.lastObs : obs;
      return this.verdict(key, 'APPLIED', 'LEDGER', finalObs.screen, result);
    }

    if (led.supported && !led.found) {
      if (obs.screen === a.requiredScreen) {
        this.verdictOnly(key, 'NOT_APPLIED', 'LEDGER', obs.screen);
        if (mayResend) return this.send(a, key, false);   // same key, once; the game dedupes if we were wrong
        throw new GameStateError(`intent ${key}: not applied after a same-key re-send`);
      }
      if (obs.screen === 'HOME' && a.action === 'BATTLE_START') {
        this.verdictOnly(key, 'NOT_APPLIED', 'LEDGER', obs.screen);
        throw new ResearchNeeded(`intent ${key}: not applied and the base is lost; no troops were spent`);
      }
      if (obs.screen === 'HOME' && a.action === 'TRAIN') {
        this.verdictOnly(key, 'NOT_APPLIED', 'LEDGER', obs.screen);
        throw new GameStateError(`intent ${key}: TRAIN not applied; re-run the step from the top`);
      }
    }

    if (!led.supported && this.screenProvesApplied(a, obs)) {
      return this.verdict(key, 'APPLIED', 'SCREEN', obs.screen, null);
    }

    this.verdictOnly(key, 'AMBIGUOUS', led.supported ? 'LEDGER' : 'SCREEN', obs.screen);
    throw new Uncertain(`intent ${key}: cannot tell whether ${a.action} was applied (screen ${obs.screen})`);
  }

  private screenProvesApplied(a: IrreversibleAction, o: Observation): boolean {
    const ctx = this.d.getCtx();
    if (a.action === 'BATTLE_START') return o.screen === 'IN_BATTLE' || o.screen === 'BATTLE_END';
    if (a.action === 'TRAIN') {
      const before = a.evidence?.armyPercentBefore ?? ctx.army?.percent;
      const now = o.values['army.percent'];
      return o.screen === 'ARMY' && before !== undefined && now !== undefined && now > before;
    }
    const before = a.evidence?.goldBefore ?? ctx.village?.gold;
    const gold = o.values['home.gold'];
    return o.screen === 'HOME' && before !== undefined && gold !== undefined && gold === before - WALL_COST;
  }

  private verdict(key: string, verdict: 'APPLIED', source: 'LEDGER' | 'SCREEN', screen: ScreenId, result: unknown): IntentOutcome {
    this.reconciles.push({ intentKey: key, verdict, source, screen, at: this.d.now() });
    const row = resolveIntent(this.d.db, this.d.claim, key, { status: verdict, verdictSource: source, replayed: false, result, screen }, this.d.now());
    return outcomeOf(row);
  }

  private verdictOnly(key: string, verdict: Exclude<ReconcileVerdict, 'APPLIED'>, source: 'LEDGER' | 'SCREEN', screen: ScreenId): void {
    this.reconciles.push({ intentKey: key, verdict, source, screen, at: this.d.now() });
    resolveIntent(this.d.db, this.d.claim, key, { status: verdict, verdictSource: source, replayed: false, result: null, screen }, this.d.now());
  }

  // -------------------------------------------------------------------------
  // Gate checks (§7.4)
  // -------------------------------------------------------------------------

  private async enforceZeroGemSpend(obs: Observation, target: TapTarget): Promise<void> {
    const ctx = this.d.getCtx();
    if (obs.screen === 'GEM_CONFIRM' && target !== 'GEM_CANCEL') {
      this.decide('ZERO_GEM_SPEND_LOCK', false, `GEM_CONFIRM showing; ${target} blocked, cancelling`);
      this.event('GUARDRAIL_BLOCKED', { rule: 'ZERO_GEM_SPEND_LOCK', detail: `GEM_CONFIRM showing; ${target} blocked` }, {
        kind: 'GUARDRAIL_TRIGGERED', title: 'Gem spend blocked', description: `A "finish with gems" popup appeared; RaidLedger cancelled it.`, fields: [],
      });
      await this.rawTap('GEM_CANCEL', buttonCenter('GEM_CANCEL'));
      throw new GameStateError('gem popup cancelled; retrying the step');
    }
    const gems = ctx.village?.gems;
    const gemsOk = ctx.gemsAtStart === null || gems === undefined || gems >= ctx.gemsAtStart;
    this.guard('ZERO_GEM_SPEND_LOCK', gemsOk, `gems ${gems ?? '?'} vs baseline ${ctx.gemsAtStart ?? '?'}`);
  }

  private async ensureOnAllowedScreen(obs: Observation, target: TapTarget, a: IrreversibleAction | null): Promise<Observation> {
    const allowed: ScreenId[] = [...BUTTONS[target].screens, ...(a ? [a.requiredScreen] : [])];
    let current = obs;
    if (!allowed.includes(current.screen)) {
      try {
        await this.ensure(allowed);
      } catch (e) {
        if (!(e instanceof GameStateError)) throw e;
      }
      current = await this.observe();
    }
    const onScreen = allowed.includes(current.screen);
    this.decide('PRE_ACTION_SCREEN_ASSERTION', onScreen, `${target} needs ${allowed.join('|')}, saw ${current.screen}`);
    if (!onScreen) throw new GameStateError(`${target}: expected ${allowed.join('|')} but the screen is ${current.screen}`);
    return current;
  }

  private async gate(target: TapTarget, points: Pt[], a: IrreversibleAction | null): Promise<void> {
    this.guard('FORBIDDEN_TARGET', !FORBIDDEN_TARGETS.includes(target), `target ${target}`);

    const initialObs = this.d.now() - this.lastObsAt < FRESH_MS && this.lastObs ? this.lastObs : await this.observe();
    await this.enforceZeroGemSpend(initialObs, target);
    const obs = await this.ensureOnAllowedScreen(initialObs, target, a);

    // NAMED_TARGET_ONLY: button centre on the current screen, or deploy points inside FIELD for BATTLE_START
    const named = target === 'FIELD'
      ? a?.action === 'BATTLE_START' && obs.screen === 'MATCH_FOUND' && points.length > 0 && points.every((p) => rectContains(BUTTONS.FIELD.rect, p))
      : points.length === 1 && samePoint(points[0]!, buttonCenter(target)) && (BUTTONS[target].screens as readonly ScreenId[]).includes(obs.screen);
    this.guard('NAMED_TARGET_ONLY', named, `${target} at ${points.map((p) => `(${p.x},${p.y})`).join(' ').slice(0, 120)}`);

    await this.rateLimit();
  }

  private async rateLimit(): Promise<void> {
    let waited = 0;
    for (let w = this.limiter.waitMs(this.d.now(), this.d.g.maxTapsPerSecond); w > 0; w = this.limiter.waitMs(this.d.now(), this.d.g.maxTapsPerSecond)) {
      await this.d.sleep(w);
      waited += w;
    }
    this.limiter.record(this.d.now());
    this.decide('TAP_RATE_LIMIT', true, waited ? `waited ${waited} ms` : 'within limit');
  }

  /** A recovery tap with no gate (used only for GEM_CANCEL); still rate limited and logged. */
  private async rawTap(target: ButtonId, p: Pt): Promise<void> {
    await this.rateLimit();
    const resp = await this.d.adapter.tap(p);
    this.tapSent(target, 1, null, resp);
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------

  private decide(rule: GuardrailRule, passed: boolean, detail: string): void {
    this.decisions.push({ rule, passed, detail: detail.slice(0, 200), at: this.d.now() });
  }

  private tapSent(target: TapTarget, points: number, intentKey: string | null, r: TapResponse): void {
    this.event('TAP_SENT', { target, points, intentKey, accepted: r.accepted, applied: r.applied, replayed: r.replayed });
  }

  private event(type: 'TAP_SENT' | 'SCREEN_OBSERVED' | FsmEvent['type'], payload: unknown, alert?: Parameters<typeof appendLeaseEvent>[3]): void {
    appendLeaseEvent(this.d.db, this.d.claim, {
      type, raidIndex: this.d.step.raid_index, nodeId: this.d.step.node_id, payload, now: this.d.now(),
    }, alert);
  }

  private async chaos(point: ChaosPoint, intentKey: string): Promise<void> {
    await this.d.chaos?.(point, { raidIndex: this.d.step.raid_index, nodeKind: this.d.nodeKind, intentKey });
  }
}

function targetOf(a: IrreversibleAction): { target: TapTarget; points: Pt[] } {
  if (a.action === 'BATTLE_START') {
    if (!a.points?.length) throw new PermanentError('BATTLE_START needs deploy points');
    return { target: 'FIELD', points: a.points };
  }
  if (!a.button) throw new PermanentError(`${a.action} needs a button`);
  if (BUTTONS[a.button].action !== a.action) throw new PermanentError(`${a.button} does not perform ${a.action}`);
  return { target: a.button, points: [buttonCenter(a.button)] };
}

function outcomeOf(row: IntentRow): IntentOutcome {
  return {
    intentKey: row.intent_key,
    verdict: 'APPLIED',
    source: row.verdict_source ?? 'RESPONSE',
    result: row.result_json === null ? null : (JSON.parse(row.result_json) as unknown),
    replayed: row.replayed === 1,
  };
}

const samePoint = (a: Pt, b: Pt): boolean => a.x === b.x && a.y === b.y;
