import { describe, expect, it } from 'vitest';
import { defaultWorkflowDefinition } from '../src/db';
import { validateDefinition } from '../src/validate';
import type { WorkflowDef } from '../../shared/types';

const cfg = { maxAttempts: 5, backoffMs: 1000, providerIdempotent: true };
const node = (id: string, type = id) => ({ id, type, label: id, config: cfg });
const chain = (...ids: string[]) => ids.slice(1).map((t, i) => ({ source: ids[i]!, target: t }));

function errorsOf(def: unknown): string[] {
  const r = validateDefinition(def);
  expect(r.ok).toBe(false);
  return r.ok ? [] : r.errors;
}

describe('validateDefinition', () => {
  it('accepts the default workflow and returns topological order', () => {
    const r = validateDefinition(defaultWorkflowDefinition());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.order.map((n) => n.id)).toEqual(['receive_order', 'generate_qr', 'send_email', 'update_sheet']);
  });

  it('orders by edges, not by array position', () => {
    const def = defaultWorkflowDefinition();
    const shuffled: WorkflowDef = { nodes: [...def.nodes].reverse(), edges: [...def.edges].reverse() };
    const r = validateDefinition(shuffled);
    expect(r.ok && r.order.map((n) => n.id)).toEqual(['receive_order', 'generate_qr', 'send_email', 'update_sheet']);
  });

  it('accepts a shorter linear chain', () => {
    const r = validateDefinition({ nodes: [node('receive_order'), node('generate_qr')], edges: chain('receive_order', 'generate_qr') });
    expect(r.ok).toBe(true);
  });

  it('rejects a cycle', () => {
    const def = {
      nodes: [node('receive_order'), node('generate_qr'), node('send_email')],
      edges: [...chain('receive_order', 'generate_qr', 'send_email'), { source: 'send_email', target: 'generate_qr' }],
    };
    // generate_qr gets 2 incoming edges, so it's also flagged as branching
    expect(errorsOf(def).join(' ')).toMatch(/incoming edges/);

    const pureCycle = {
      nodes: [node('generate_qr'), node('send_email')],
      edges: [
        { source: 'generate_qr', target: 'send_email' },
        { source: 'send_email', target: 'generate_qr' },
      ],
    };
    expect(errorsOf(pureCycle).join(' ')).toMatch(/cycle/);
  });

  it('rejects a self-loop', () => {
    expect(errorsOf({ nodes: [node('receive_order')], edges: [{ source: 'receive_order', target: 'receive_order' }] }).join(' ')).toMatch(
      /self-loop/,
    );
  });

  it('rejects branching (fan-out and fan-in)', () => {
    const fanOut = {
      nodes: [node('receive_order'), node('generate_qr'), node('send_email')],
      edges: [
        { source: 'receive_order', target: 'generate_qr' },
        { source: 'receive_order', target: 'send_email' },
      ],
    };
    expect(errorsOf(fanOut).join(' ')).toMatch(/outgoing edges/);
  });

  it('rejects an orphan node', () => {
    const def = {
      nodes: [node('receive_order'), node('generate_qr'), node('send_email'), node('update_sheet')],
      edges: chain('receive_order', 'generate_qr', 'send_email'),
    };
    expect(errorsOf(def).join(' ')).toMatch(/orphaned.*update_sheet/);
  });

  it('rejects an unknown step type', () => {
    expect(errorsOf({ nodes: [node('charge_card')], edges: [] }).join(' ')).toMatch(/nodes\.0\.type/);
  });

  it('rejects edges to missing nodes, duplicate ids, duplicate types, empty definitions', () => {
    expect(errorsOf({ nodes: [node('receive_order')], edges: [{ source: 'receive_order', target: 'ghost' }] }).join(' ')).toMatch(/ghost/);
    expect(errorsOf({ nodes: [node('receive_order'), node('receive_order')], edges: [] }).join(' ')).toMatch(/duplicate node id/);
    expect(
      errorsOf({ nodes: [node('a', 'receive_order'), node('b', 'receive_order')], edges: [{ source: 'a', target: 'b' }] }).join(' '),
    ).toMatch(/more than once/);
    expect(errorsOf({ nodes: [], edges: [] })).toEqual(['definition has no nodes']);
  });

  it('rejects a step placed before the step whose output it needs', () => {
    const def = {
      nodes: [node('receive_order'), node('send_email'), node('generate_qr')],
      edges: chain('receive_order', 'send_email', 'generate_qr'),
    };
    expect(errorsOf(def).join(' ')).toMatch(/send_email.*must come after a generate_qr/);
  });

  it('rejects malformed input and bad config', () => {
    expect(errorsOf(null).length).toBeGreaterThan(0);
    expect(errorsOf({ nodes: [{ ...node('receive_order'), config: { ...cfg, maxAttempts: 0 } }], edges: [] }).join(' ')).toMatch(
      /maxAttempts/,
    );
  });
});
