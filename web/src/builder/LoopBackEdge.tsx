/**
 * Custom React Flow v12 LoopBackEdge (PRD §9.3).
 * Dashed orthogonal path routed ABOVE the nodes for loop back-edges (`↺ Raid ×N`)
 * and BELOW the nodes for click_next back-edges (`Next ↺`).
 */
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import type { RaidFlowEdge } from './serialize';

function LoopBackEdgeInner({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  selected,
  markerEnd,
}: EdgeProps<RaidFlowEdge>) {
  const isNext = data?.loopVariant === 'next';
  const hasError = data?.hasError ?? false;
  const padX = 28;
  const clearance = isNext ? 112 : -118;
  const railY = isNext
    ? Math.max(sourceY, targetY) + Math.abs(clearance)
    : Math.min(sourceY, targetY) - Math.abs(clearance);

  const sx1 = sourceX + padX;
  const tx1 = targetX - padX;
  const edgePath = `M ${sourceX} ${sourceY} L ${sx1} ${sourceY} L ${sx1} ${railY} L ${tx1} ${railY} L ${tx1} ${targetY} L ${targetX} ${targetY}`;
  const labelX = (sx1 + tx1) / 2;
  const labelY = railY;

  const labelText = isNext ? 'Next ↺' : `↺ Raid ×${data?.loopCount ?? '?'}`;
  const strokeColor = hasError
    ? '#EF4444'
    : selected
      ? '#FACC15'
      : isNext
        ? '#60A5FA'
        : '#EAB308';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          stroke: strokeColor,
          strokeWidth: selected ? 2.4 : 1.8,
          strokeDasharray: '6 5',
        }}
      />
      <EdgeLabelRenderer>
        <div
          className={`nodrag nopan loopback-label${isNext ? ' is-next' : ' is-loop'}${hasError ? ' is-error' : ''}`}
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: 'all',
          }}
        >
          {labelText}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export const LoopBackEdge = memo(LoopBackEdgeInner);
