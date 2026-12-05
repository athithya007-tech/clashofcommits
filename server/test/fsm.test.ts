/**
 * A-08: Screen FSM `ensure(expected)` (PRD.md v1.1 §7.6). A-T-FSM: recovery table, popups, transient waits,
 * UNKNOWN → restart, freeze detection, iteration cap and timeout. Driven through a scripted FsmHost.
 */
import { describe, expect, it } from 'vitest';
import type { ButtonId, Observation, ScreenId } from '../../shared/types';
import { GameStateError } from '../src/engine/errors';
import { ensureScreen, type FsmEvent, type FsmHost } from '../src/engine/fsm';

const T0 = 1_700_000_000_000;

class Host implements FsmHost {
  screen: ScreenId;
  clock = T0;
  taps: ButtonId[] = [];
  events: FsmEvent[] = [];
  restarts = 0;
  frozen = false;
  /** screens to show on successive observes (overrides `screen` while non-empty) */
  script: ScreenId[] = [];
  /** where each button leads */
  routes: Partial<Record<ButtonId, ScreenId>> = {
    POPUP_RELOAD: 'HOME', GEM_CANCEL: 'ARMY', ARMY_CLOSE: 'HOME', END_RETURN_HOME: 'HOME', MATCH_END: 'HOME', HOME_ARMY: 'ARMY',
  };
  /** screen shown after a restart */
  afterRestart: ScreenId = 'HOME';
  private seq = 0;
  constructor(screen: ScreenId) { this.screen = screen; }

  now() { return this.clock; }
  async sleep(ms: number) { this.clock += ms; }
  async observe(): Promise<Observation> {
    this.clock += 50;
    if (this.script.length) this.screen = this.script.shift()!;
    const id = this.frozen ? 0 : ++this.seq;
    return {
      screen: this.screen, confidence: this.screen === 'UNKNOWN' ? 0.4 : 1, frameSha: `f${id}`,
      dhash: this.frozen ? 'aaaaaaaaaaaaaaaa' : id.toString(16).padStart(16, '0'),
      values: {}, collectorsFull: null, spellsReady: null, trophySign: null, at: this.clock,
    };
  }
  async navigate(button: ButtonId, _expectAfter: ScreenId[]): Promise<Observation> {
    this.taps.push(button);
    this.clock += 100;
    if (this.frozen) {
      this.clock += 2000;
      throw new GameStateError(`navigate ${button}: timed out`);
    }
    this.screen = this.routes[button] ?? this.screen;
    return this.observe();
  }
  async restartApp() {
    this.restarts++;
    this.frozen = false;
    this.screen = this.afterRestart;
  }
  emit(e: FsmEvent) { this.events.push(e); }
}

const cfg = { reloadMs: 500 };
const recoveries = (h: Host) => h.events.filter((e) => e.type === 'SCREEN_RECOVERY').map((e) => (e.payload as { action: string }).action);

describe('ensureScreen (§7.6)', () => {
  it('returns at once when the screen is already expected', async () => {
    const h = new Host('HOME');
    expect((await ensureScreen(h, ['HOME'], {}, cfg)).screen).toBe('HOME');
    expect(h.taps).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it.each(['CONNECTION_LOST', 'RELOAD_POPUP'] as const)('%s → tap RELOAD, wait reloadMs+300, TAP_RELOAD', async (popup) => {
    const h = new Host(popup);
    const t = h.clock;
    const o = await ensureScreen(h, ['HOME'], {}, cfg);
    expect(o.screen).toBe('HOME');
    expect(h.taps).toEqual(['POPUP_RELOAD']);
    expect(h.clock - t).toBeGreaterThanOrEqual(cfg.reloadMs + 300);
    expect(h.events).toEqual([{ type: 'SCREEN_RECOVERY', payload: { from: popup, action: 'TAP_RELOAD', reason: expect.any(String) } }]);
  });

  it('GEM_CONFIRM → GEM_CANCEL with GUARDRAIL_BLOCKED (zero-gem lock), never GEM_CONFIRM', async () => {
    const h = new Host('GEM_CONFIRM');
    const o = await ensureScreen(h, ['ARMY'], {}, cfg);
    expect(o.screen).toBe('ARMY');
    expect(h.taps).toEqual(['GEM_CANCEL']);
    expect(h.events.map((e) => e.type)).toEqual(['GUARDRAIL_BLOCKED', 'SCREEN_RECOVERY']);
    expect(h.events[0]).toMatchObject({ payload: { rule: 'ZERO_GEM_SPEND_LOCK' }, alert: { kind: 'GUARDRAIL_TRIGGERED' } });
    expect(recoveries(h)).toEqual(['TAP_CANCEL_GEM']);
  });

  it('waits through IN_BATTLE without tapping, and does not tap RETURN_HOME when BATTLE_END is acceptable', async () => {
    const h = new Host('IN_BATTLE');
    h.script = Array<ScreenId>(30).fill('IN_BATTLE').concat('BATTLE_END');
    const o = await ensureScreen(h, ['BATTLE_END', 'HOME'], { timeoutMs: 20_000 }, cfg);
    expect(o.screen).toBe('BATTLE_END');
    expect(h.taps).toEqual([]);
    expect(recoveries(h)).toEqual(['WAIT']); // once per transient screen, not per poll
  });

  it('SEARCHING is transient too', async () => {
    const h = new Host('SEARCHING');
    h.script = ['SEARCHING', 'SEARCHING', 'MATCH_FOUND'];
    expect((await ensureScreen(h, ['MATCH_FOUND', 'HOME'], {}, cfg)).screen).toBe('MATCH_FOUND');
    expect(h.taps).toEqual([]);
  });

  it.each([
    ['ARMY', ['HOME'], 'ARMY_CLOSE', 'TAP_CLOSE'],
    ['BATTLE_END', ['HOME'], 'END_RETURN_HOME', 'TAP_RETURN_HOME'],
    ['MATCH_FOUND', ['HOME'], 'MATCH_END', 'TAP_END_SCOUT'],
    ['MATCH_FOUND', ['ARMY'], 'MATCH_END', 'TAP_END_SCOUT'],
  ] as const)('%s with expected %j → %s (%s)', async (from, expected, button, action) => {
    const h = new Host(from);
    await ensureScreen(h, [...expected], {}, cfg);
    expect(h.taps[0]).toBe(button);
    expect(recoveries(h)[0]).toBe(action);
  });

  it('HOME → ARMY taps HOME_ARMY (plain navigation, no recovery event)', async () => {
    const h = new Host('HOME');
    expect((await ensureScreen(h, ['ARMY'], {}, cfg)).screen).toBe('ARMY');
    expect(h.taps).toEqual(['HOME_ARMY']);
    expect(recoveries(h)).toEqual([]);
  });

  it('HOME when MATCH_FOUND is expected: returns HOME (search_match decides to tap ATTACK)', async () => {
    const h = new Host('HOME');
    expect((await ensureScreen(h, ['MATCH_FOUND'], {}, cfg)).screen).toBe('HOME');
    expect(h.taps).toEqual([]);
  });

  it('chains recoveries: BATTLE_END → HOME → ARMY', async () => {
    const h = new Host('BATTLE_END');
    expect((await ensureScreen(h, ['ARMY'], {}, cfg)).screen).toBe('ARMY');
    expect(h.taps).toEqual(['END_RETURN_HOME', 'HOME_ARMY']);
  });

  it('UNKNOWN: recaptures up to 3× at 300 ms; a frame that settles needs no restart', async () => {
    const h = new Host('UNKNOWN');
    h.script = ['UNKNOWN', 'UNKNOWN', 'HOME'];
    expect((await ensureScreen(h, ['HOME'], {}, cfg)).screen).toBe('HOME');
    expect(h.restarts).toBe(0);
  });

  it('UNKNOWN that stays UNKNOWN → restartApp(), APP_RESTARTED, then recovers', async () => {
    const h = new Host('UNKNOWN');
    h.script = ['UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN'];
    expect((await ensureScreen(h, ['HOME'], {}, cfg)).screen).toBe('HOME');
    expect(h.restarts).toBe(1);
    expect(h.events.filter((e) => e.type === 'APP_RESTARTED')).toEqual([{ type: 'APP_RESTARTED', payload: { reason: 'UNKNOWN_SCREEN', screen: 'UNKNOWN' } }]);
    expect(recoveries(h)).toContain('RESTART_APP');
  });

  it('freeze: the same dHash over ≥ 1.5 s after taps → restartApp() with APP_RESTARTED {reason:FROZEN}', async () => {
    const h = new Host('HOME');
    h.frozen = true;
    h.afterRestart = 'HOME';
    const o = await ensureScreen(h, ['ARMY'], {}, cfg);
    expect(o.screen).toBe('ARMY');
    expect(h.restarts).toBe(1);
    expect(h.events.filter((e) => e.type === 'APP_RESTARTED').map((e) => e.payload)).toEqual([{ reason: 'FROZEN', screen: 'HOME' }]);
  });

  it('a still frame while waiting on a transient screen is not a freeze', async () => {
    const h = new Host('IN_BATTLE');
    h.frozen = true; // same dhash every poll, but nothing was tapped
    h.script = Array<ScreenId>(20).fill('IN_BATTLE').concat('BATTLE_END');
    await ensureScreen(h, ['BATTLE_END'], { timeoutMs: 20_000 }, cfg);
    expect(h.restarts).toBe(0);
  });

  it('gives up after 8 recovery iterations → GameStateError', async () => {
    const h = new Host('ARMY');
    h.routes.ARMY_CLOSE = 'ARMY'; // CLOSE never works (fresh frames, so no freeze)
    await expect(ensureScreen(h, ['HOME'], { timeoutMs: 600_000 }, cfg)).rejects.toBeInstanceOf(GameStateError);
    expect(h.taps.length).toBe(8);
  });

  it('gives up at timeoutMs while waiting on a transient screen → GameStateError', async () => {
    const h = new Host('IN_BATTLE');
    h.script = Array<ScreenId>(1000).fill('IN_BATTLE');
    const t = h.clock;
    await expect(ensureScreen(h, ['BATTLE_END'], { timeoutMs: 3000 }, cfg)).rejects.toBeInstanceOf(GameStateError);
    expect(h.clock - t).toBeLessThan(4000);
  });
});
