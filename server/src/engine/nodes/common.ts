/**
 * Shared pieces of the node handlers (PRD.md v1.1 §7.9).
 */
import { STORAGE_CAP } from '../../../../shared/game-contract';
import type { NodeConfigOf, NodeKind, Observation, RunContext, SandboxResult, ScriptInput } from '../../../../shared/types';
import type { DB } from '../../db';
import { GameStateError } from '../errors';
import type { Exec } from '../executor';
import type { FactSource, HandlerInput, NodeResult } from '../walker';

/** What every handler drives: the §7.4 Exec plus the facts it gathered (guardrail decisions, reconcile records). */
export type EngineExec = Exec & FactSource;

export interface NodeDeps {
  db: DB;
  /** QuickJS sandbox (A-14). Missing → script_condition fails closed. */
  runScript?: (code: string, input: ScriptInput) => Promise<SandboxResult>;
  /** ensure(['BATTLE_END','HOME']) timeout after a deploy: battleMs + 10 s (default: the normal pace). */
  battleTimeoutMs?: number;
}

export type KindInput<K extends NodeKind> = HandlerInput<EngineExec> & { node: { config: NodeConfigOf<K> } };
export type KindHandler<K extends NodeKind> = (x: KindInput<K>, deps: NodeDeps) => Promise<NodeResult>;

export type Village = NonNullable<RunContext['village']>;

const pct = (v: number): number => Math.round((100 * v) / STORAGE_CAP);

function need(o: Observation, region: string): number {
  const v = o.values[region];
  if (v === undefined) throw new GameStateError(`OCR could not read ${region} on ${o.screen}`);
  return v;
}

/** ctx.village from a HOME observation's HUD (§5.6 storage % of STORAGE_CAP). */
export function villageFrom(o: Observation): Village {
  if (o.screen !== 'HOME') throw new GameStateError(`expected HOME to read the village, saw ${o.screen}`);
  const gold = need(o, 'home.gold');
  const elixir = need(o, 'home.elixir');
  return {
    gold, elixir, dark: need(o, 'home.dark'), gems: need(o, 'home.gems'), trophies: need(o, 'home.trophies'),
    goldStoragePct: pct(gold), elixirStoragePct: pct(elixir),
  };
}

export function armyFrom(o: Observation): { percent: number; spellsReady: boolean } {
  if (o.screen !== 'ARMY') throw new GameStateError(`expected ARMY to read the army, saw ${o.screen}`);
  return { percent: need(o, 'army.percent'), spellsReady: o.spellsReady === true };
}

/** Observation bookkeeping for the step row. */
export function obsFields(before: Observation | undefined, after: Observation | undefined): Pick<NodeResult, 'obsBefore' | 'obsAfter' | 'frameBefore' | 'frameAfter'> {
  return {
    ...(before ? { obsBefore: before, frameBefore: before.frameSha } : {}),
    ...(after ? { obsAfter: after, frameAfter: after.frameSha } : {}),
  };
}

/**
 * MIN_TROPHY_FLOOR (§7.4): before search_match and deploy_pattern. Reads HOME first when ctx.village is null and
 * returns the village it read (to patch into ctx).
 */
export async function trophyFloor(x: HandlerInput<EngineExec>): Promise<Village | undefined> {
  let read: Village | undefined;
  let v = x.ctx.village;
  if (!v) {
    read = villageFrom(await x.exec.ensure(['HOME']));
    v = read;
  }
  x.exec.guard('MIN_TROPHY_FLOOR', v.trophies >= x.g.minTrophyFloor, `trophies ${v.trophies} vs floor ${x.g.minTrophyFloor}`);
  return read;
}
