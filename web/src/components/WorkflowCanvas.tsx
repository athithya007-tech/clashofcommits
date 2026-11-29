import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  Panel,
  ReactFlow,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
} from '@xyflow/react';
import type { StepView, Workflow, WorkflowDef } from '../api';
import { StepNode, type StepFlowNode, type StepNodeData } from './StepNode';

// Stable reference, outside the component (react-flow rule 4).
const nodeTypes = { step: StepNode };

// Sized so four steps fit a 1280–1440 px canvas at ~0.9–1.0 zoom (projector legibility).
const NODE_W = 316;
const GAP_X = 40;

const EDGE = {
  idle: '#CBD5E1',
  traversed: '#059669',
  running: '#2563EB',
};

/** Left-to-right order: follow the chain from the node with no incoming edge; leftovers after. */
function chainOrder(def: WorkflowDef): string[] {
  const incoming = new Set(def.edges.map((e) => e.target));
  const next = new Map(def.edges.map((e) => [e.source, e.target]));
  const order: string[] = [];
  let cur = def.nodes.find((n) => !incoming.has(n.id))?.id;
  while (cur && !order.includes(cur)) {
    order.push(cur);
    cur = next.get(cur);
  }
  for (const n of def.nodes) if (!order.includes(n.id)) order.push(n.id);
  return order;
}

export interface WorkflowCanvasProps {
  workflow: Workflow;
  steps: StepView[] | undefined;
  nextWakeAt: number | undefined;
  now: number;
  workerAlive: boolean;
  overlay: React.ReactNode;
  onSaveDefinition: (def: WorkflowDef) => Promise<boolean>;
  onRetryAnyway: ((nodeId: string) => void) | null;
  onMarkDone: ((nodeId: string) => void) | null;
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  const { workflow, steps, nextWakeAt, now, workerAlive, onSaveDefinition, onRetryAnyway, onMarkDone } = props;
  const def = workflow.definition;
  const { fitView } = useReactFlow();

  const stepById = useMemo(() => new Map((steps ?? []).map((s) => [s.nodeId, s])), [steps]);

  const dataFor = useCallback(
    (id: string): StepNodeData => {
      const n = def.nodes.find((x) => x.id === id)!;
      const step = stepById.get(id);
      return {
        label: step?.label ?? n.label,
        stepType: n.type,
        config: n.config,
        step,
        nextWakeAt,
        now,
        workerAlive,
        onRetryAnyway: step?.status === 'NEEDS_ATTENTION' && onRetryAnyway ? () => onRetryAnyway(id) : null,
        onMarkDone: step?.status === 'NEEDS_ATTENTION' && onMarkDone ? () => onMarkDone(id) : null,
      };
    },
    [def.nodes, stepById, nextWakeAt, now, workerAlive, onRetryAnyway, onMarkDone],
  );

  // Controlled node state (positions + React Flow's measurements). Positions are presentation only
  // (the definition has none): laid out by chain order when the workflow version changes, draggable.
  const layoutKey = `${workflow.id}:${workflow.version}`;
  const [rfNodes, setRfNodes] = useState<StepFlowNode[]>([]);
  useEffect(() => {
    setRfNodes(
      chainOrder(def).map((id, i) => ({ id, type: 'step', position: { x: i * (NODE_W + GAP_X), y: 0 }, data: dataFor(id) })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // Fresh data every render (new objects, never mutation — react-flow rule 11); keep position/measured.
  const nodes: StepFlowNode[] = useMemo(
    () => rfNodes.filter((n) => def.nodes.some((d) => d.id === n.id)).map((n) => ({ ...n, data: dataFor(n.id) })),
    [rfNodes, def.nodes, dataFor],
  );

  // Edges are derived from the definition; only their selection is local UI state.
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(new Set());
  const edges: Edge[] = useMemo(
    () =>
      def.edges.map((e) => {
        const src = stepById.get(e.source);
        const tgt = stepById.get(e.target);
        const running = tgt?.status === 'RUNNING';
        const traversed = !running && src?.status === 'COMPLETED' && tgt !== undefined && tgt.status !== 'PENDING';
        const color = running ? EDGE.running : traversed ? EDGE.traversed : EDGE.idle;
        const id = `${e.source}->${e.target}`;
        const selected = selectedEdges.has(id);
        const stroke = selected ? '#0F172A' : color;
        return {
          id,
          source: e.source,
          target: e.target,
          type: 'straight',
          selected,
          animated: running,
          interactionWidth: 24,
          style: { stroke, strokeWidth: selected ? 3 : running || traversed ? 2.5 : 2 },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 18, height: 18 },
          ariaLabel: `Edge from ${e.source} to ${e.target}${selected ? ' (selected — press Delete to remove)' : ''}`,
        };
      }),
    [def.edges, stepById, selectedEdges],
  );

  // Re-fit once nodes are measured after a layout change (not on every poll).
  const measured = rfNodes.length > 0 && rfNodes.every((n) => n.measured?.width);
  useEffect(() => {
    if (!measured) return;
    void fitView({ padding: 0.03, maxZoom: 1.25, duration: 0 });
  }, [layoutKey, measured, fitView]);

  // Apply every change (dimensions, position, select). Removal is not offered: steps are edited via the definition.
  const onNodesChange = useCallback((changes: NodeChange<StepFlowNode>[]) => {
    setRfNodes((prev) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), prev));
  }, []);

  // Editing the graph saves through PUT /api/workflows/:id; the server validates (400 → toast, no change).
  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target) return;
      if (def.edges.some((e) => e.source === c.source && e.target === c.target)) return;
      void onSaveDefinition({ ...def, edges: [...def.edges, { source: c.source, target: c.target }] });
    },
    [def, onSaveDefinition],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const selects = changes.filter((c) => c.type === 'select');
      if (selects.length) {
        setSelectedEdges((prev) => {
          const next = new Set(prev);
          for (const c of selects) {
            if (c.selected) next.add(c.id);
            else next.delete(c.id);
          }
          return next;
        });
      }
      const removed = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
      if (removed.size === 0) return;
      setSelectedEdges(new Set());
      void onSaveDefinition({ ...def, edges: def.edges.filter((e) => !removed.has(`${e.source}->${e.target}`)) });
    },
    [def, onSaveDefinition],
  );

  return (
    <ReactFlow<StepFlowNode, Edge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      deleteKeyCode={['Backspace', 'Delete']}
      nodesConnectable
      minZoom={0.3}
      maxZoom={1.6}
      aria-label="Workflow canvas"
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="#CBD5E1" bgColor="#F8FAFC" />
      <Controls showInteractive={false} position="bottom-left" />
      <Panel position="top-left">{props.overlay}</Panel>
    </ReactFlow>
  );
}
