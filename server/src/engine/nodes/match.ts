/**
 * Match-side nodes (PRD.md v1.1 §7.9): search_match, click_next, deploy_pattern.
 */
import { PACE, deployPointToPixel } from '../../../../shared/game-contract';
import type { Observation, RunContext } from '../../../../shared/types';
import { GameStateError } from '../errors';
import type { IrreversibleAction } from '../executor';
import { obsFields, trophyFloor, type KindHandler } from './common';

type Base = NonNullable<RunContext['base']>;
type LastBattle = NonNullable<RunContext['lastBattle']>;

function baseFrom(o: Observation): Base {
  const read = (r: string): number => {
    const v = o.values[r];
    if (v === undefined) throw new GameStateError(`OCR could not read ${r} on ${o.screen}`);
    return v;
  };
  const collectorsFull = o.collectorsFull ?? 0;
  return { gold: read('match.gold'), elixir: read('match.elixir'), dark: read('match.dark'), collectorsFull, deadBase: collectorsFull >= 2 };
}

export const searchMatch: KindHandler<'search_match'> = async (x) => {
  const readVillage = await trophyFloor(x);
  const before = await x.exec.ensure(['MATCH_FOUND', 'HOME']);
  let o = before;
  if (o.screen === 'HOME') {
    await x.exec.navigate('HOME_ATTACK', ['SEARCHING', 'MATCH_FOUND']);
    o = await x.exec.waitFor((v) => v.screen === 'MATCH_FOUND', 5000);
  }
  const base = baseFrom(o);
  return {
    branch: 'out', output: base, ctxPatch: { base, ...(readVillage ? { village: readVillage } : {}) },
    raidDelta: { searches: 1 }, ...obsFields(before, o), guardrails: [],
  };
};

async function researchFromHome(x: Parameters<KindHandler<'click_next'>>[0]): Promise<Observation> {
  await x.exec.navigate('HOME_ATTACK', ['SEARCHING', 'MATCH_FOUND']);
  return x.exec.waitFor((o) => o.screen === 'MATCH_FOUND', 5000);
}

export const clickNext: KindHandler<'click_next'> = async (x) => {
  const max = x.g.maxConsecutiveSkips;
  if (x.cur.skips >= max) {
    // leave the scout first (back HOME, no cost), then stop the run
    try {
      const o = await x.exec.ensure(['MATCH_FOUND', 'HOME']);
      if (o.screen === 'MATCH_FOUND') await x.exec.navigate('MATCH_END', ['HOME']);
    } catch (e) {
      if (!(e instanceof GameStateError)) throw e;
    }
  }
  x.exec.guard('MAX_CONSECUTIVE_SKIPS', x.cur.skips < max, `skips ${x.cur.skips} vs max ${max}`);
  const before = await x.exec.ensure(['MATCH_FOUND', 'HOME']);
  let after: Observation;
  if (before.screen === 'HOME') {
    // a reload popup (POPUP_RELOAD) dropped the scout and returned us HOME: searching again yields the next base
    after = await researchFromHome(x);
  } else {
    await x.exec.navigate('MATCH_NEXT', ['SEARCHING', 'MATCH_FOUND', 'HOME']);
    after = await x.exec.waitFor((o) => (o.screen === 'MATCH_FOUND' && o.frameSha !== before.frameSha) || o.screen === 'HOME', 5000);
    if (after.screen === 'HOME') after = await researchFromHome(x);
  }
  return { branch: 'out', output: null, skipsInc: 1, raidDelta: { skips: 1 }, ...obsFields(before, after), guardrails: [] };
};

function resultFromLedger(r: unknown): LastBattle | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const num = (k: string): number | null => (typeof o[k] === 'number' ? (o[k] as number) : null);
  const gold = num('gold'), elixir = num('elixir'), dark = num('dark'), trophiesDelta = num('trophiesDelta'), stars = num('stars');
  if (gold === null || elixir === null || dark === null || trophiesDelta === null || stars === null) return null;
  return { gold, elixir, dark, trophiesDelta, stars };
}

function resultFromScreen(o: Observation): LastBattle {
  const read = (r: string): number => {
    const v = o.values[r];
    if (v === undefined) throw new GameStateError(`OCR could not read ${r} on BATTLE_END`);
    return v;
  };
  if (o.trophySign === null) throw new GameStateError('BATTLE_END trophy sign unreadable');
  const t = read('end.trophies');
  return { gold: read('end.gold'), elixir: read('end.elixir'), dark: read('end.dark'), trophiesDelta: o.trophySign === '-' ? -t : t, stars: read('end.stars') };
}

export const deployPattern: KindHandler<'deploy_pattern'> = async (x, deps) => {
  const readVillage = await trophyFloor(x);
  const points = x.node.config.points.map(deployPointToPixel);
  const req: IrreversibleAction = { action: 'BATTLE_START', points, requiredScreen: 'MATCH_FOUND', expectAfter: ['IN_BATTLE', 'BATTLE_END'] };
  const out = await x.exec.irreversible(req);
  // BATTLE_END is acceptable here, so the FSM waits through IN_BATTLE and never taps RETURN_HOME
  const o = await x.exec.ensure(['BATTLE_END', 'HOME'], { timeoutMs: deps.battleTimeoutMs ?? PACE.normal.battleMs + 10_000 });
  let lastBattle = o.screen === 'BATTLE_END' ? resultFromScreen(o) : resultFromLedger(out.result);
  if (!lastBattle && o.screen === 'HOME') {
    // A reload put us on HOME and the verdict came from the tap response (no result then): the idempotent
    // re-call polls the ledger for the result and never taps (§7.5).
    const settled = await x.exec.irreversible(req);
    lastBattle = resultFromLedger(settled.result);
  }
  if (!lastBattle) throw new GameStateError(`battle ${out.intentKey}: back on HOME and the ledger has no result`);
  return {
    branch: 'out', output: { intentKey: out.intentKey, source: o.screen === 'BATTLE_END' ? 'SCREEN' : 'LEDGER', ...lastBattle },
    ctxPatch: { lastBattle, ...(readVillage ? { village: readVillage } : {}) },
    raidDelta: { lootGold: lastBattle.gold, lootElixir: lastBattle.elixir, lootDark: lastBattle.dark, trophiesDelta: lastBattle.trophiesDelta, stars: lastBattle.stars },
    ...obsFields(undefined, o), guardrails: [],
  };
};
