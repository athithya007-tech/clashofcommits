import { describe, expect, it } from 'vitest';
import { OUTPUT_HANDLES } from '../../../shared/graph';
import { NodeConfig, NodeKind } from '../../../shared/types';
import { NODE_SPECS, PALETTE_GROUPS } from './nodeSpecs';

describe('web/src/builder/nodeSpecs parity with shared/graph', () => {
  it('defines all 14 NodeKinds with exact OUTPUT_HANDLES and valid defaultConfigs', () => {
    const allKinds = NodeKind.options;
    expect(Object.keys(NODE_SPECS).sort()).toEqual([...allKinds].sort());

    for (const kind of allKinds) {
      const spec = NODE_SPECS[kind];
      expect(spec.kind).toBe(kind);
      expect(spec.hasInput).toBe(kind !== 'trigger');
      expect(spec.outputs.map((o) => o.id)).toEqual(OUTPUT_HANDLES[kind]);

      const cfg = spec.defaultConfig();
      expect(NodeConfig.safeParse(cfg).success).toBe(true);
      expect(spec.summarize(cfg).length).toBeGreaterThan(0);
    }
  });

  it('covers every NodeKind in PALETTE_GROUPS with zero duplicates', () => {
    const listed = PALETTE_GROUPS.flatMap((g) => g.kinds);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...NodeKind.options].sort());
  });
});
