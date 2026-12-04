/**
 * Screen FSM: `ensure(expected)` (PRD.md v1.1 §7.6). Brings the game to one of the expected screens using only the
 * recovery table below; it never performs an irreversible action and never taps GEM_CONFIRM or BATTLE_SURRENDER.
 *
 * Budgets: at most 8 recovery iterations (a tap or an app restart), and an overall `timeoutMs`. Waiting on a
 * transient screen (SEARCHING, IN_BATTLE) is bounded by the timeout only, so `deploy_pattern` can wait through a
 * whole battle (`battleMs + 10 s`, §7.9).
 *
 * Freeze check: when the last 3 observations taken right after taps have the same dHash over ≥ 1.5 s, the game is
 * frozen: restartApp() + APP_RESTARTED {reason:'FROZEN'}. A still frame with no tap in between is not a freeze.
 */
import { PACE } from '../../../shared/game-contract';
import type { ButtonId, EventType, Observation, ScreenId } from '../../../shared/types';
import type { AlertSpec } from '../repo';
import { GameStateError } from './errors';

export interface FsmEvent {
  type: Extract<EventType, 'SCREEN_RECOVERY' | 'GUARDRAIL_BLOCKED' | 'APP_RESTARTED'>;
  payload: Record<string, unknown>;
  alert?: AlertSpec;
}

/** What the FSM needs from the ActionExecutor (which implements it). */
export interface FsmHost {
  observe(): Promise<Observation>;
  navigate(button: ButtonId, expectAfter: ScreenId[]): Promise<Observation>;
  restartApp(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  emit(e: FsmEvent): void;
}

export interface FsmConfig {
  /** The game's reload time (§6.6 pace); the FSM waits reloadMs + 300 after RELOAD and after a restart. */
  reloadMs?: number;
  maxIterations?: number;
  defaultTimeoutMs?: number;
}

const BASE: ScreenId[] = ['HOME', 'ARMY', 'SEARCHING', 'MATCH_FOUND', 'IN_BATTLE', 'BATTLE_END'];
const TRANSIENT: ScreenId[] = ['SEARCHING', 'IN_BATTLE'];
const POLL_MS = 300;
const UNKNOWN_RECAPTURES = 3;
const FREEZE_MS = 1500;

type Recovery = 'TAP_RELOAD' | 'TAP_CANCEL_GEM' | 'TAP_CLOSE' | 'TAP_END_SCOUT' | 'TAP_RETURN_HOME' | 'WAIT' | 'RESTART_APP';

export async function ensureScreen(
  host: FsmHost,
  expected: ScreenId[],
  opts: { timeoutMs?: number },
  cfg: FsmConfig = {},
): Promise<Observation> {
  const reloadMs = cfg.reloadMs ?? PACE.normal.reloadMs;
  const maxIterations = cfg.maxIterations ?? 8;
  const deadline = host.now() + (opts.timeoutMs ?? cfg.defaultTimeoutMs ?? 15_000);
  const want = expected.join('|');

  let iterations = 0;
  let pending: Observation | null = null;
  let tapped = false;
  let history: { dhash: string; at: number; afterTap: boolean }[] = [];
  const waited = new Set<ScreenId>();

  const recovery = (from: ScreenId, action: Recovery, reason: string): void =>
    host.emit({ type: 'SCREEN_RECOVERY', payload: { from, action, reason } });

  const spend = (o: Observation): void => {
    if (iterations >= maxIterations) {
      throw new GameStateError(`ensure(${want}): gave up after ${maxIterations} recovery iterations on ${o.screen}`);
    }
    iterations++;
  };

  const tap = async (button: ButtonId, expectAfter: ScreenId[]): Promise<void> => {
    tapped = true;
    try {
      await host.navigate(button, expectAfter);
    } catch (e) {
      if (!(e instanceof GameStateError)) throw e;   // a missed / ignored tap: observe again
    }
  };

  const restart = async (from: ScreenId, reason: 'FROZEN' | 'UNKNOWN_SCREEN'): Promise<void> => {
    recovery(from, 'RESTART_APP', reason === 'FROZEN' ? 'frame unchanged after taps' : 'screen still UNKNOWN');
    await host.restartApp();
    host.emit({ type: 'APP_RESTARTED', payload: { reason, screen: from } });
    await host.sleep(reloadMs + 300);
    history = [];
    tapped = false;
  };

  for (;;) {
    if (host.now() > deadline) throw new GameStateError(`ensure(${want}): timed out`);
    const o = pending ?? await host.observe();
    pending = null;
    if (expected.includes(o.screen)) return o;

    history.push({ dhash: o.dhash, at: o.at, afterTap: tapped });
    tapped = false;
    if (history.length > 3) history.shift();
    if (isFrozen(history)) {
      spend(o);
      await restart(o.screen, 'FROZEN');
      continue;
    }

    switch (o.screen) {
      case 'CONNECTION_LOST':
      case 'RELOAD_POPUP':
        spend(o);
        recovery(o.screen, 'TAP_RELOAD', `${o.screen} while ensuring ${want}`);
        await tap('POPUP_RELOAD', BASE);
        await host.sleep(reloadMs + 300);
        break;

      case 'GEM_CONFIRM':
        spend(o);
        host.emit({
          type: 'GUARDRAIL_BLOCKED', payload: { rule: 'ZERO_GEM_SPEND_LOCK', detail: 'gem popup cancelled by the screen FSM' },
          alert: { kind: 'GUARDRAIL_TRIGGERED', title: 'Gem spend blocked', description: 'A "finish with gems" popup appeared; RaidLedger cancelled it.', fields: [] },
        });
        recovery(o.screen, 'TAP_CANCEL_GEM', 'zero-gem lock');
        await tap('GEM_CANCEL', BASE);
        break;

      case 'SEARCHING':
      case 'IN_BATTLE':
        // transient: never tap; bounded by the timeout, not by the iteration budget
        if (!waited.has(o.screen)) {
          waited.add(o.screen);
          recovery(o.screen, 'WAIT', `waiting for ${o.screen} to finish`);
        }
        await host.sleep(POLL_MS);
        break;

      case 'ARMY':
        spend(o);
        recovery(o.screen, 'TAP_CLOSE', `ARMY is not in ${want}`);
        await tap('ARMY_CLOSE', ['HOME']);
        break;

      case 'BATTLE_END':
        // The result is read by deploy_pattern, which asks for ['BATTLE_END','HOME'] and so never gets here.
        spend(o);
        recovery(o.screen, 'TAP_RETURN_HOME', `BATTLE_END is not in ${want}`);
        await tap('END_RETURN_HOME', ['HOME']);
        break;

      case 'MATCH_FOUND':
        if (!expected.every((s) => s === 'HOME' || s === 'ARMY')) {
          throw new GameStateError(`ensure(${want}): on MATCH_FOUND with no recovery route`);
        }
        spend(o);
        recovery(o.screen, 'TAP_END_SCOUT', `leaving the scout for ${want}`);
        await tap('MATCH_END', ['HOME']);
        break;

      case 'HOME':
        if (expected.includes('MATCH_FOUND')) return o;   // the caller (search_match) decides to tap ATTACK
        if (!expected.includes('ARMY')) throw new GameStateError(`ensure(${want}): on HOME with no route`);
        spend(o);
        await tap('HOME_ARMY', ['ARMY']);
        break;

      case 'UNKNOWN': {
        let again: Observation = o;
        for (let i = 0; i < UNKNOWN_RECAPTURES && again.screen === 'UNKNOWN'; i++) {
          await host.sleep(POLL_MS);
          again = await host.observe();
        }
        if (again.screen !== 'UNKNOWN') {
          pending = again;
          break;
        }
        spend(o);
        await restart(o.screen, 'UNKNOWN_SCREEN');
        break;
      }
    }
  }
}

/** The last 3 observations share a dHash over ≥ 1.5 s, and the last two came right after taps. */
function isFrozen(h: { dhash: string; at: number; afterTap: boolean }[]): boolean {
  if (h.length < 3) return false;
  const [a, b, c] = h as [typeof h[0], typeof h[0], typeof h[0]];
  return b.afterTap && c.afterTap && a.dhash === b.dhash && b.dhash === c.dhash && c.at - a.at >= FREEZE_MS;
}

/** The ExecutorDeps.ensure hook: `new ActionExecutor({ ..., ensure: screenFsm({ reloadMs }) })`. */
export function screenFsm(cfg: FsmConfig = {}) {
  return (host: FsmHost, expected: ScreenId[], opts?: { timeoutMs?: number }): Promise<Observation> =>
    ensureScreen(host, expected, opts ?? {}, cfg);
}
