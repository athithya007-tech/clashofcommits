/**
 * Village-side nodes (PRD.md v1.1 §7.9): read_village, verify_army, train_army, return_home, wall_dump.
 */
import { WALL_COST } from '../../../../shared/game-contract';
import { GameStateError } from '../errors';
import { getStepIntents } from '../../repo';
import { armyFrom, obsFields, villageFrom, type EngineExec, type KindHandler } from './common';

export const readVillage: KindHandler<'read_village'> = async (x) => {
  const o = await x.exec.ensure(['HOME']);
  return { branch: 'out', output: null, ctxPatch: { village: villageFrom(o) }, ...obsFields(o, o), guardrails: [] };
};

export const verifyArmy: KindHandler<'verify_army'> = async (x) => {
  const { requireSpells, waitForReadyMs } = x.node.config;
  const before = await x.exec.ensure(['ARMY']);
  const ready = (o: { screen: string; values: Record<string, number>; spellsReady: boolean | null }) =>
    o.screen === 'ARMY' && o.values['army.percent'] === 100 && (o.spellsReady === true || !requireSpells);
  let o = before;
  if (waitForReadyMs > 0) {
    try {
      o = await x.exec.waitFor(ready, waitForReadyMs);   // returns at once when already ready
    } catch (e) {
      if (!(e instanceof GameStateError)) throw e;      // timed out: not_ready
      o = await x.exec.observe();
    }
  }
  if (o.screen !== 'ARMY') o = await x.exec.ensure(['ARMY']);
  const army = armyFrom(o);
  const after = await x.exec.navigate('ARMY_CLOSE', ['HOME']);
  return {
    branch: ready(o) ? 'ready' : 'not_ready', output: army, ctxPatch: { army }, ...obsFields(before, after), guardrails: [],
  };
};

/** TRAIN on ARMY if the army is not full (the FSM cancels a gem popup); returns the army read before the tap. */
async function trainIfNeeded(exec: EngineExec): Promise<{ percent: number; spellsReady: boolean }> {
  const o = await exec.ensure(['ARMY']);
  const army = armyFrom(o);
  if (army.percent < 100) {
    await exec.irreversible({ action: 'TRAIN', button: 'ARMY_TRAIN', requiredScreen: 'ARMY', expectAfter: ['ARMY', 'GEM_CONFIRM'] });
  }
  return army;
}

export const trainArmy: KindHandler<'train_army'> = async (x) => {
  const { waitUntilReady, timeoutMs } = x.node.config;
  const before = await x.exec.observe();
  let army = await trainIfNeeded(x.exec);
  if (waitUntilReady) {
    await x.exec.ensure(['ARMY']);
    army = armyFrom(await x.exec.waitFor((o) => o.screen === 'ARMY' && o.values['army.percent'] === 100, timeoutMs));
  }
  await x.exec.ensure(['ARMY']);
  const after = await x.exec.navigate('ARMY_CLOSE', ['HOME']);
  return { branch: 'out', output: army, ctxPatch: { army }, ...obsFields(before, after), guardrails: [] };
};

export const returnHome: KindHandler<'return_home'> = async (x) => {
  const before = await x.exec.ensure(['HOME']);
  const village = villageFrom(before);
  const gemsSpent = Math.max(0, (x.ctx.village?.gems ?? village.gems) - village.gems);
  let after = before;
  let army: { percent: number; spellsReady: boolean } | undefined;
  if (x.node.config.retrain) {
    army = await trainIfNeeded(x.exec);
    await x.exec.ensure(['ARMY']);
    after = await x.exec.navigate('ARMY_CLOSE', ['HOME']);
  }
  return {
    branch: 'out', output: { village, gemsSpent },
    ctxPatch: { village, ...(army ? { army } : {}) }, raidDelta: { gemsSpent }, ...obsFields(before, after), guardrails: [],
  };
};

export const wallDump: KindHandler<'wall_dump'> = async (x, deps) => {
  const { keepGoldAbove, maxWalls } = x.node.config;
  const before = await x.exec.ensure(['HOME']);
  let village = villageFrom(before);
  // resume-safe: walls already APPLIED by an earlier attempt of this step count
  let n = getStepIntents(deps.db, x.step.id).filter((i) => i.status === 'APPLIED').length;
  let last = before;
  while (village.gold - WALL_COST >= keepGoldAbove && n < maxWalls) {
    const out = await x.exec.irreversible({ action: 'WALL_UPGRADE', button: 'HOME_WALL', requiredScreen: 'HOME', expectAfter: ['HOME'], n });
    last = await x.exec.ensure(['HOME']);
    const next = villageFrom(last);
    if (out.source === 'RESPONSE' && !out.replayed && next.gold !== village.gold - WALL_COST) {
      throw new GameStateError(`wall ${n}: gold ${village.gold} → ${next.gold}, expected a drop of exactly ${WALL_COST}`);
    }
    village = next;
    n++;
  }
  return {
    branch: 'out', output: { walls: n }, ctxPatch: { village }, raidDelta: { wallsUpgraded: n }, ...obsFields(before, last), guardrails: [],
  };
};
