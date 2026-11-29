import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  ReactFlow,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type NodeMouseHandler,
} from '@xyflow/react';
import type { StepView, Workflow, WorkflowDef } from '../api';
import { CheckpointEdge, type CheckpointFlowEdge } from './CheckpointEdge';
import { StepNode, type StepFlowNode, type StepNodeData } from './StepNode';

// Stable references, outside the component (react-flow rule 4).
const nodeTypes = { step: StepNode };
const edgeTypes = { checkpoint: CheckpointEdge };

const NODE_W = 272;
const GAP_X = 44;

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
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onSaveDefinition: (def: WorkflowDef) => Promise<boolean>;
  /** Changes when the canvas area resizes (drawer collapse), to refit. */
  fitKey: string;
  /** Always frame the whole chain (Build), never the focus window. */
  fitAll?: boolean;
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  const { workflow, steps, nextWakeAt, now, workerAlive, selectedNodeId, onSelectNode, onSaveDefinition, fitKey } = props;
  const def = workflow.definition;
  const { fitView } = useReactFlow();

  const stepById = useMemo(() => new Map((steps ?? []).map((s) => [s.nodeId, s])), [steps]);

  const dataFor = useCallback(
    (id: string): StepNodeData => {
      const n = def.nodes.find((x) => x.id === id)!;
      const step = stepById.get(id);
      return { label: step?.label ?? n.label, stepType: n.type, config: n.config, step, nextWakeAt, now, workerAlive };
    },
    [def.nodes, stepById, nextWakeAt, now, workerAlive],
  );

  // Controlled node state (positions + React Flow's measurements). Positions are presentation only.
  const layoutKey = `${workflow.id}:${workflow.version}`;
  const [rfNodes, setRfNodes] = useState<StepFlowNode[]>([]);
  useEffect(() => {
    setRfNodes(chainOrder(def).map((id, i) => ({ id, type: 'step', position: { x: i * (NODE_W + GAP_X), y: 0 }, data: dataFor(id) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // Fresh data every render (new objects, never mutation — react-flow rule 11).
  const nodes: StepFlowNode[] = useMemo(
    () =>
      rfNodes
        .filter((n) => def.nodes.some((d) => d.id === n.id))
        .map((n) => ({ ...n, selected: n.id === selectedNodeId, data: dataFor(n.id) })),
    [rfNodes, def.nodes, dataFor, selectedNodeId],
  );

  const [pickedEdges, setPickedEdges] = useState<ReadonlySet<string>>(new Set());
  const edges: CheckpointFlowEdge[] = useMemo(
    () =>
      def.edges.map((e) => {
        const src = stepById.get(e.source);
        const tgt = stepById.get(e.target);
        const id = `${e.source}->${e.target}`;
        const picked = pickedEdges.has(id);
        const flowing = tgt?.status === 'RUNNING';
        const checkpointed = src?.status === 'COMPLETED';
        const color = picked ? '#1A1917' : flowing ? '#2747A8' : checkpointed ? '#2F6B3F' : '#A8A195';
        return {
          id,
          source: e.source,
          target: e.target,
          type: 'checkpoint',
          selected: picked,
          data: { checkpointed, flowing, picked },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
          ariaLabel: `Edge from ${e.source} to ${e.target}${checkpointed ? ', source checkpointed' : ''}${picked ? ' (selected — press Delete to remove)' : ''}`,
        };
      }),
    [def.edges, stepById, pickedEdges],
  );

  // Fit after the canvas has actually resized (ResizeObserver, not a timer racing the layout).
  // If all steps can't fit at a projector-readable zoom (≥0.9), frame the focus step and its neighbours
  // at ~1.0 instead of shrinking every card.
  const measured = rfNodes.length > 0 && rfNodes.every((n) => n.measured?.width);
  const order = useMemo(() => chainOrder(def), [def]);
  const focusId = selectedNodeId ?? steps?.find((s) => s.status !== 'COMPLETED')?.nodeId ?? order[order.length - 1] ?? null;
  const wrapRef = useRef<HTMLDivElement>(null);
  const fitNow = useCallback(() => {
    const el = wrapRef.current;
    if (!el || !measured) return;
    const rowWidth = order.length * NODE_W + Math.max(0, order.length - 1) * GAP_X;
    const zoomAll = el.clientWidth / (rowWidth * 1.12);
    if (props.fitAll || zoomAll >= 0.9 || !focusId) {
      void fitView({ padding: 0.06, maxZoom: 1.3, duration: 0 });
      return;
    }
    const i = order.indexOf(focusId);
    const window3 = order.slice(Math.max(0, Math.min(i - 1, order.length - 3)), Math.max(0, Math.min(i - 1, order.length - 3)) + 3);
    void fitView({ nodes: window3.map((id) => ({ id })), padding: 0.04, minZoom: 0.9, maxZoom: 1.1, duration: 0 });
  }, [measured, order, focusId, fitView, props.fitAll]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(fitNow, 40);
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [fitNow]);

  useEffect(() => {
    fitNow();
  }, [layoutKey, fitKey, fitNow]);

  const onNodesChange = useCallback((changes: NodeChange<StepFlowNode>[]) => {
    // Apply dimensions/position; selection is owned by App (Inspector), removal by the definition.
    setRfNodes((prev) => applyNodeChanges(changes.filter((c) => c.type === 'dimensions' || c.type === 'position'), prev));
  }, []);

  const onNodeClick: NodeMouseHandler<StepFlowNode> = useCallback((_e, n) => onSelectNode(n.id), [onSelectNode]);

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
    (changes: EdgeChange<CheckpointFlowEdge>[]) => {
      const selects = changes.filter((c) => c.type === 'select');
      if (selects.length) {
        setPickedEdges((prev) => {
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
      setPickedEdges(new Set());
      void onSaveDefinition({ ...def, edges: def.edges.filter((e) => !removed.has(`${e.source}->${e.target}`)) });
    },
    [def, onSaveDefinition],
  );

  return (
    <div ref={wrapRef} className="flow-wrap">
    <ReactFlow<StepFlowNode, CheckpointFlowEdge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      onNodeClick={onNodeClick}
      onPaneClick={() => onSelectNode(null)}
      deleteKeyCode={['Backspace', 'Delete']}
      nodesConnectable
      minZoom={0.3}
      maxZoom={1.6}
      aria-label="Workflow canvas"
    >
      <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="#D9D3C7" bgColor="transparent" />
      <Controls showInteractive={false} position="bottom-left" />
    </ReactFlow>
    </div>
  );
}
