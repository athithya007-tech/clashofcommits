/**
 * Node handlers (PRD.md v1.1 §7.9), one per NodeKind. The walker (§7.2) calls them with a fresh Exec per step.
 */
import type { NodeKind } from '../../../../shared/types';
import type { NodeHandler } from '../walker';
import type { EngineExec, KindHandler, KindInput, NodeDeps } from './common';
import { condition, delay, loop, notify, scriptCondition, trigger } from './control';
import { clickNext, deployPattern, searchMatch } from './match';
import { readVillage, returnHome, trainArmy, verifyArmy, wallDump } from './village';

export type { EngineExec, NodeDeps } from './common';
export { evaluateCondition, metricValue, seededJitter, stepSeed, type Evaluation } from './control';

const BY_KIND: { [K in NodeKind]: KindHandler<K> } = {
  trigger,
  read_village: readVillage,
  verify_army: verifyArmy,
  train_army: trainArmy,
  search_match: searchMatch,
  condition,
  script_condition: scriptCondition,
  click_next: clickNext,
  deploy_pattern: deployPattern,
  return_home: returnHome,
  wall_dump: wallDump,
  delay,
  loop,
  notify,
};

export function createNodeHandlers(deps: NodeDeps): Record<NodeKind, NodeHandler<EngineExec>> {
  const out = {} as Record<NodeKind, NodeHandler<EngineExec>>;
  for (const kind of Object.keys(BY_KIND) as NodeKind[]) {
    const h = BY_KIND[kind] as KindHandler<NodeKind>;
    out[kind] = (x) => {
      if (x.node.config.kind !== kind) throw new Error(`handler ${kind} got a ${x.node.config.kind} node`);
      return h(x as KindInput<NodeKind>, deps);
    };
  }
  return out;
}
