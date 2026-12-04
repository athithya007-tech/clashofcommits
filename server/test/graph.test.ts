import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUTTONS,
  DIGIT_FONT,
  FRAME_H,
  FRAME_W,
  OCR_REGIONS,
  PALETTE,
  SCREEN_ANCHORS,
  buttonCenter,
  deployPointToPixel,
} from '../../shared/game-contract';
import { OUTPUT_HANDLES, isBackEdge, nextNode, validateGraph } from '../../shared/graph';
import { EngineEvent, GraphErrorCode, Guardrails, NodeKind, WorkflowTemplate, type WorkflowDef } from '../../shared/types';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const DEFAULT_GUARDRAILS: Guardrails = Guardrails.parse({
  zeroGemSpend: true,
  maxRaids: 10,
  minTrophyFloor: 1800,
  maxConsecutiveSkips: 15,
  maxRunMinutes: 60,
  requireScreenAssertion: true,
  maxTapsPerSecond: 5,
});

function baseLinearDef(): WorkflowDef {
  return {
    nodes: [
      { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
      { id: 'read', label: 'Read Village', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
    ],
    edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' }],
  };
}

describe('A-T-GRAPH: validateGraph error codes (PRD §5.5)', () => {
  it('accepts a valid minimal linear workflow', () => {
    const res = validateGraph(baseLinearDef(), DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(true);
  });

  it('SCHEMA: rejects malformed definition failing zod parse', () => {
    const res = validateGraph({ nodes: [{ id: 'BAD ID!', label: '', position: { x: 0, y: 0 }, config: { kind: 'unknown' } }], edges: [] }, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'SCHEMA')).toBe(true);
    }
  });

  it('NO_TRIGGER: rejects graph with zero trigger nodes', () => {
    const def: WorkflowDef = {
      nodes: [{ id: 'read', label: 'Read', position: { x: 0, y: 0 }, config: { kind: 'read_village' } }],
      edges: [],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'NO_TRIGGER')).toBe(true);
    }
  });

  it('MULTIPLE_TRIGGERS: rejects graph with more than one trigger node', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 't1', label: 'Start 1', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 't2', label: 'Start 2', position: { x: 0, y: 100 }, config: { kind: 'trigger' } },
      ],
      edges: [],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'MULTIPLE_TRIGGERS')).toBe(true);
    }
  });

  it('TRIGGER_HAS_INPUT: rejects any edge targeting a trigger node', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'loop1', label: 'Loop', position: { x: 200, y: 0 }, config: { kind: 'loop', count: 2 } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'loop1' },
        { id: 'e2', source: 'loop1', sourceHandle: 'loop', target: 'start' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'TRIGGER_HAS_INPUT' && e.edgeId === 'e2')).toBe(true);
    }
  });

  it('DUPLICATE_ID: rejects duplicate node ids and duplicate edge ids', () => {
    const dupNode: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read 1', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'read', label: 'Read 2', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' }],
    };
    const resNode = validateGraph(dupNode, DEFAULT_GUARDRAILS);
    expect(resNode.ok).toBe(false);
    if (!resNode.ok) {
      expect(resNode.errors.some((e) => e.code === 'DUPLICATE_ID' && e.nodeId === 'read')).toBe(true);
    }

    const dupEdge: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'notify', label: 'Notify', position: { x: 400, y: 0 }, config: { kind: 'notify', title: 'Done', message: '' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' },
        { id: 'e1', source: 'read', sourceHandle: 'out', target: 'notify' },
      ],
    };
    const resEdge = validateGraph(dupEdge, DEFAULT_GUARDRAILS);
    expect(resEdge.ok).toBe(false);
    if (!resEdge.ok) {
      expect(resEdge.errors.some((e) => e.code === 'DUPLICATE_ID' && e.edgeId === 'e1')).toBe(true);
    }
  });

  it('UNKNOWN_HANDLE: rejects an invalid sourceHandle for a node kind', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'yes', target: 'read' }],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'UNKNOWN_HANDLE' && e.edgeId === 'e1')).toBe(true);
    }
  });

  it('HANDLE_FANOUT: rejects more than one edge from the same (source, sourceHandle)', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'r1', label: 'Read 1', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'r2', label: 'Read 2', position: { x: 200, y: 100 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'r1' },
        { id: 'e2', source: 'start', sourceHandle: 'out', target: 'r2' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'HANDLE_FANOUT')).toBe(true);
    }
  });

  it('MISSING_BRANCH: enforces required output branches on condition, script_condition, verify_army, and loop', () => {
    const condMissingNo: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'cond', label: 'Cond', position: { x: 200, y: 0 }, config: { kind: 'condition', mode: 'all', rules: [], requireDeadBase: false } },
        { id: 'read', label: 'Read', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'cond' },
        { id: 'e2', source: 'cond', sourceHandle: 'yes', target: 'read' },
      ],
    };
    const resCond = validateGraph(condMissingNo, DEFAULT_GUARDRAILS);
    expect(resCond.ok).toBe(false);
    if (!resCond.ok) {
      expect(resCond.errors.some((e) => e.code === 'MISSING_BRANCH' && e.nodeId === 'cond')).toBe(true);
    }

    const scriptMissingYes: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'sc', label: 'Script', position: { x: 200, y: 0 }, config: { kind: 'script_condition', code: 'return { verdict: "yes", reason: "ok" };' } },
        { id: 'read', label: 'Read', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'sc' },
        { id: 'e2', source: 'sc', sourceHandle: 'no', target: 'read' },
      ],
    };
    const resScript = validateGraph(scriptMissingYes, DEFAULT_GUARDRAILS);
    expect(resScript.ok).toBe(false);
    if (!resScript.ok) {
      expect(resScript.errors.some((e) => e.code === 'MISSING_BRANCH' && e.nodeId === 'sc')).toBe(true);
    }

    const verifyMissingNotReady: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'v', label: 'Verify', position: { x: 200, y: 0 }, config: { kind: 'verify_army', requireSpells: true, waitForReadyMs: 15000 } },
        { id: 'read', label: 'Read', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'v' },
        { id: 'e2', source: 'v', sourceHandle: 'ready', target: 'read' },
      ],
    };
    const resVerify = validateGraph(verifyMissingNotReady, DEFAULT_GUARDRAILS);
    expect(resVerify.ok).toBe(false);
    if (!resVerify.ok) {
      expect(resVerify.errors.some((e) => e.code === 'MISSING_BRANCH' && e.nodeId === 'v')).toBe(true);
    }

    const loopMissingLoop: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'lp', label: 'Loop', position: { x: 200, y: 0 }, config: { kind: 'loop', count: 3 } },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'lp' }],
    };
    const resLoop = validateGraph(loopMissingLoop, DEFAULT_GUARDRAILS);
    expect(resLoop.ok).toBe(false);
    if (!resLoop.ok) {
      expect(resLoop.errors.some((e) => e.code === 'MISSING_BRANCH' && e.nodeId === 'lp')).toBe(true);
    }

    // loop with done open (unconnected) IS valid
    const loopDoneOpen: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'lp', label: 'Loop', position: { x: 400, y: 0 }, config: { kind: 'loop', count: 3 } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' },
        { id: 'e2', source: 'read', sourceHandle: 'out', target: 'lp' },
        { id: 'e3', source: 'lp', sourceHandle: 'loop', target: 'read' },
      ],
    };
    expect(validateGraph(loopDoneOpen, DEFAULT_GUARDRAILS).ok).toBe(true);
  });

  it('DANGLING_EDGE: rejects edge with non-existent source or target', () => {
    const def: WorkflowDef = {
      nodes: [{ id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } }],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'ghost' }],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'DANGLING_EDGE' && e.edgeId === 'e1')).toBe(true);
    }
  });

  it('UNREACHABLE: rejects nodes not reachable from trigger', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'orphan', label: 'Orphan', position: { x: 200, y: 200 }, config: { kind: 'read_village' } },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' }],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'UNREACHABLE' && e.nodeId === 'orphan')).toBe(true);
    }
  });

  it('INVALID_CYCLE: rejects cycles not formed by loop.loop or click_next.out->search_match', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'r1', label: 'Read 1', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'r2', label: 'Read 2', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'r1' },
        { id: 'e2', source: 'r1', sourceHandle: 'out', target: 'r2' },
        { id: 'e3', source: 'r2', sourceHandle: 'out', target: 'r1' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'INVALID_CYCLE' && e.edgeId === 'e3')).toBe(true);
    }
  });

  it('LOOP_OVER_LIMIT: rejects loop.count > guardrails.maxRaids', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
        { id: 'lp', label: 'Loop', position: { x: 400, y: 0 }, config: { kind: 'loop', count: 15 } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' },
        { id: 'e2', source: 'read', sourceHandle: 'out', target: 'lp' },
        { id: 'e3', source: 'lp', sourceHandle: 'loop', target: 'read' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'LOOP_OVER_LIMIT' && e.nodeId === 'lp')).toBe(true);
    }
  });

  it('NEXT_NOT_TO_SEARCH: rejects click_next out edge targeting a non-search_match node', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'nxt', label: 'Next', position: { x: 200, y: 0 }, config: { kind: 'click_next' } },
        { id: 'read', label: 'Read', position: { x: 400, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'nxt' },
        { id: 'e2', source: 'nxt', sourceHandle: 'out', target: 'read' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'NEXT_NOT_TO_SEARCH' && e.edgeId === 'e2')).toBe(true);
    }
  });

  it('SELF_LOOP: rejects edge where source === target', () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 200, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [
        { id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' },
        { id: 'e2', source: 'read', sourceHandle: 'out', target: 'read' },
      ],
    };
    const res = validateGraph(def, DEFAULT_GUARDRAILS);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'SELF_LOOP' && e.edgeId === 'e2')).toBe(true);
    }
  });
});

describe('Template T1 (dead-base-farmer.json) & graph helpers', () => {
  it('parses T1 template and passes validateGraph', () => {
    const raw = readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8');
    const tpl = WorkflowTemplate.parse(JSON.parse(raw));
    expect(tpl.id).toBe('dead-base-farmer');

    const res = validateGraph(tpl.definition, tpl.guardrails);
    expect(res.ok).toBe(true);

    expect(nextNode(tpl.definition, 'start', 'out')).toBe('verify');
    expect(nextNode(tpl.definition, 'verify', 'ready')).toBe('search');
    expect(nextNode(tpl.definition, 'verify', 'not_ready')).toBe('train');
    expect(nextNode(tpl.definition, 'done', 'out')).toBeNull();

    // Back edges in T1: e8 (next -> search) and e12 (loop10 -> verify)
    expect(isBackEdge(tpl.definition, 'e8')).toBe(true);
    expect(isBackEdge(tpl.definition, 'e12')).toBe(true);
    expect(isBackEdge(tpl.definition, 'e1')).toBe(false);
    expect(isBackEdge(tpl.definition, 'e13')).toBe(false);
  });
});

describe('Shared type contracts (PRD §5.4, §5.5, §5.8)', () => {
  it('GraphErrorCode lists exactly the §5.5 codes', () => {
    expect([...GraphErrorCode.options].sort()).toEqual(
      [
        'SCHEMA', 'NO_TRIGGER', 'MULTIPLE_TRIGGERS', 'TRIGGER_HAS_INPUT', 'DUPLICATE_ID', 'UNKNOWN_HANDLE',
        'HANDLE_FANOUT', 'MISSING_BRANCH', 'DANGLING_EDGE', 'UNREACHABLE', 'INVALID_CYCLE', 'LOOP_OVER_LIMIT',
        'NEXT_NOT_TO_SEARCH', 'SELF_LOOP',
      ].sort(),
    );
  });

  it('Guardrails apply §5.4 defaults and lock zeroGemSpend / requireScreenAssertion', () => {
    const g = Guardrails.parse({ zeroGemSpend: true, requireScreenAssertion: true });
    expect(g).toEqual({
      zeroGemSpend: true, maxRaids: 10, minTrophyFloor: 1800, maxConsecutiveSkips: 15,
      maxRunMinutes: 60, requireScreenAssertion: true, maxTapsPerSecond: 5,
    });
    expect(Guardrails.safeParse({ zeroGemSpend: false, requireScreenAssertion: true }).success).toBe(false);
  });

  it('EngineEvent parses typed payloads and rejects malformed ones', () => {
    const base = { id: 1, runId: 'run_x', raidIndex: 4, nodeId: 'deploy', workerPid: 10, serverPid: 9, epoch: 2, at: 1 };
    expect(EngineEvent.safeParse({ ...base, type: 'RAIDS_REUSED', payload: { completedRaids: [1, 2, 3], resumingRaid: 4 } }).success).toBe(true);
    expect(EngineEvent.safeParse({ ...base, type: 'RAIDS_REUSED', payload: { nope: true } }).success).toBe(false);
    expect(EngineEvent.safeParse({ ...base, type: 'STEP_STARTED', payload: { attempt: 1 } }).success).toBe(true);
    expect(EngineEvent.safeParse({ ...base, type: 'NOT_AN_EVENT', payload: {} }).success).toBe(false);
  });

  it('every node kind has at least one output handle and loop has loop/done', () => {
    for (const k of NodeKind.options) expect(OUTPUT_HANDLES[k].length).toBeGreaterThan(0);
    expect(OUTPUT_HANDLES.loop).toEqual(['loop', 'done']);
  });
});

describe('Game contract sanity checks (PRD §6.1–§6.6)', () => {
  it('exposes exact frame size, palette, anchors, font, regions, and buttons', () => {
    expect(FRAME_W).toBe(960);
    expect(FRAME_H).toBe(540);
    expect(PALETTE.INK).toBe('#1B1B1B');
    expect(PALETTE.ORANGE).toBe('#E8A33D');
    expect(Object.keys(PALETTE)).toHaveLength(14);
    expect(SCREEN_ANCHORS.GEM_CONFIRM).toHaveLength(5);
    expect(Object.keys(DIGIT_FONT)).toHaveLength(10);
    expect(Object.keys(OCR_REGIONS)).toHaveLength(14);
    expect(Object.keys(BUTTONS)).toHaveLength(13);
    expect(buttonCenter('HOME_ATTACK')).toEqual({ x: 80, y: 480 });
    expect(deployPointToPixel({ u: 0, v: 0 })).toEqual({ x: 300, y: 100 });
    expect(deployPointToPixel({ u: 1, v: 1 })).toEqual({ x: 779, y: 499 });
  });
});
