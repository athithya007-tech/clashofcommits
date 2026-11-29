import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from '@xyflow/react';
import { CheckpointSeal } from './icons/StepLedgerIcons';

export interface CheckpointEdgeData extends Record<string, unknown> {
  /** Source step is COMPLETED: SQLite checkpointed it before the handoff. */
  checkpointed: boolean;
  /** Target step is RUNNING right now. */
  flowing: boolean;
  /** Edge is selected (for deletion). */
  picked: boolean;
}

export type CheckpointFlowEdge = Edge<CheckpointEdgeData, 'checkpoint'>;

function CheckpointEdgeImpl(props: EdgeProps<CheckpointFlowEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd } = props;
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  const state = data?.picked ? 'picked' : data?.flowing ? 'flowing' : data?.checkpointed ? 'sealed' : 'idle';

  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`ckpt-edge ckpt-${state}`} interactionWidth={24} />
      {data?.checkpointed && (
        <EdgeLabelRenderer>
          <div
            className="ckpt-seal nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            title="Checkpointed in SQLite before handoff"
          >
            <CheckpointSeal size={14} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const CheckpointEdge = memo(CheckpointEdgeImpl);
