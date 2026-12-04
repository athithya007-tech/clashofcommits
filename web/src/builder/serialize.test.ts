import { describe, expect, it } from 'vitest';
import { validateGraph } from '../../../shared/graph';
import deadBaseFarmer from '../../../shared/templates/dead-base-farmer.json';
import { WorkflowTemplate } from '../../../shared/types';
import { flowToWorkflowDef, nextNodeId, workflowDefToFlow } from './serialize';

describe('B-T-GRAPHUI: React Flow v12 <-> WorkflowDef lossless serialization', () => {
  it('round-trips T1 dead-base-farmer losslessly and marks back edges as loopBack', () => {
    const tpl = WorkflowTemplate.parse(deadBaseFarmer);
    const { nodes, edges } = workflowDefToFlow(tpl.definition);

    expect(nodes).toHaveLength(tpl.definition.nodes.length);
    expect(edges).toHaveLength(tpl.definition.edges.length);

    // Back edges e8 (next -> search) and e12 (loop10 -> verify) must use loopBack edge type
    const e8 = edges.find((e) => e.id === 'e8');
    const e12 = edges.find((e) => e.id === 'e12');
    const e1 = edges.find((e) => e.id === 'e1');
    expect(e8?.type).toBe('loopBack');
    expect(e8?.data?.loopVariant).toBe('next');
    expect(e12?.type).toBe('loopBack');
    expect(e12?.data?.loopVariant).toBe('loop');
    expect(e12?.data?.loopCount).toBe(10);
    expect(e1?.type).toBe('smoothstep');

    // Round-trip back to WorkflowDef must equal original definition and pass validateGraph
    const roundTripped = flowToWorkflowDef(nodes, edges);
    expect(roundTripped).toEqual(tpl.definition);
    expect(validateGraph(roundTripped, tpl.guardrails).ok).toBe(true);
  });

  it('generates valid unique node ids matching ^[a-z0-9_]{1,40}$', () => {
    const tpl = WorkflowTemplate.parse(deadBaseFarmer);
    const { nodes } = workflowDefToFlow(tpl.definition);
    const id1 = nextNodeId(nodes, 'condition');
    expect(id1).toMatch(/^[a-z0-9_]{1,40}$/);
    expect(nodes.some((n) => n.id === id1)).toBe(false);
  });
});
