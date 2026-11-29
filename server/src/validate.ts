/**
 * validateDefinition (SPEC.md §6.1 step 1): linear DAG, Kahn's topological sort,
 * known step types only, no cycles, no branches, no orphans.
 */
import { WorkflowDef, type StepType, type WorkflowNode } from '../../shared/types';

export type ValidationResult =
  | { ok: true; definition: WorkflowDef; order: WorkflowNode[] }
  | { ok: false; errors: string[] };

export const MAX_NODES = 20;

/**
 * Data dependencies between handlers (§6.6): a step can only run after the steps whose
 * output it reads. e.g. send_email needs the ticketId from generate_qr.
 */
const REQUIRES: Record<StepType, StepType[]> = {
  receive_order: [],
  generate_qr: ['receive_order'],
  send_email: ['receive_order', 'generate_qr'],
  update_sheet: ['receive_order', 'generate_qr'],
};

export function validateDefinition(input: unknown): ValidationResult {
  const parsed = WorkflowDef.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'definition'}: ${i.message}`) };
  }
  const def = parsed.data;
  const errors: string[] = [];
  const { nodes, edges } = def;

  if (nodes.length === 0) return { ok: false, errors: ['definition has no nodes'] };
  if (nodes.length > MAX_NODES) errors.push(`definition has ${nodes.length} nodes (max ${MAX_NODES})`);

  // Unique ids and one node per step type (handlers read previous outputs by type).
  const byId = new Map<string, WorkflowNode>();
  const seenTypes = new Set<StepType>();
  for (const n of nodes) {
    if (byId.has(n.id)) errors.push(`duplicate node id "${n.id}"`);
    byId.set(n.id, n);
    if (seenTypes.has(n.type)) errors.push(`step type "${n.type}" appears more than once`);
    seenTypes.add(n.type);
    if (n.id.includes(':')) errors.push(`node id "${n.id}" must not contain ':' (it is part of the idempotency key)`);
  }

  // Edges reference real nodes; no self-loops; no duplicates.
  const inDeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const outDeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const edgeKeys = new Set<string>();
  for (const e of edges) {
    if (!byId.has(e.source)) errors.push(`edge source "${e.source}" is not a node`);
    if (!byId.has(e.target)) errors.push(`edge target "${e.target}" is not a node`);
    if (e.source === e.target) errors.push(`self-loop on "${e.source}"`);
    const k = `${e.source}->${e.target}`;
    if (edgeKeys.has(k)) errors.push(`duplicate edge ${k}`);
    edgeKeys.add(k);
    if (byId.has(e.source) && byId.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.push(e.target);
      inDeg.set(e.target, inDeg.get(e.target)! + 1);
      outDeg.set(e.source, outDeg.get(e.source)! + 1);
    }
  }
  if (errors.length) return { ok: false, errors };

  // Linear: no fan-in, no fan-out.
  for (const n of nodes) {
    if (inDeg.get(n.id)! > 1) errors.push(`node "${n.id}" has ${inDeg.get(n.id)} incoming edges (branching is not supported)`);
    if (outDeg.get(n.id)! > 1) errors.push(`node "${n.id}" has ${outDeg.get(n.id)} outgoing edges (branching is not supported)`);
  }

  // Kahn's algorithm.
  const remaining = new Map(inDeg);
  const queue = nodes.filter((n) => remaining.get(n.id) === 0).map((n) => n.id);
  const order: WorkflowNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(byId.get(id)!);
    for (const next of adj.get(id)!) {
      remaining.set(next, remaining.get(next)! - 1);
      if (remaining.get(next) === 0) queue.push(next);
    }
  }
  if (order.length < nodes.length) {
    const stuck = nodes.filter((n) => remaining.get(n.id)! > 0).map((n) => n.id);
    errors.push(`cycle detected involving: ${stuck.join(', ')}`);
  }

  // One connected chain: exactly one start node. A second start node is an orphan.
  const starts = nodes.filter((n) => inDeg.get(n.id) === 0);
  if (order.length === nodes.length && starts.length > 1) {
    const orphans = starts.slice(1).map((n) => n.id);
    errors.push(`workflow is not one connected chain; orphaned from "${starts[0]!.id}": ${orphans.join(', ')}`);
  }
  if (errors.length) return { ok: false, errors };

  // Handler data dependencies.
  const before = new Set<StepType>();
  for (const n of order) {
    for (const req of REQUIRES[n.type]) {
      if (!before.has(req)) errors.push(`"${n.id}" (${n.type}) must come after a ${req} step`);
    }
    before.add(n.type);
  }
  if (errors.length) return { ok: false, errors };

  return { ok: true, definition: def, order };
}
