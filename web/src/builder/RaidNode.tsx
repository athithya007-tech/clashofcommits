/**
 * Custom React Flow v12 RaidNode card (PRD §9.3, Clash Tactical War-Room).
 * Memoized for smooth drag/pan; unique handle IDs from NODE_SPECS[kind].outputs.
 */
import { memo, type ReactNode } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertCircle,
  Bell,
  BrickWall,
  Clock,
  Code2,
  Crosshair,
  Eye,
  Filter,
  Home,
  Play,
  Repeat,
  Search,
  ShieldCheck,
  SkipForward,
  Swords,
} from 'lucide-react';
import { INPUT_HANDLE } from '../../../shared/graph';
import type { NodeKind } from '../api';
import { StatusMark } from '../components/StatusMark';
import { NODE_SPECS } from './nodeSpecs';
import type { RaidFlowNode } from './serialize';

export function nodeKindIcon(kind: NodeKind, size = 15): ReactNode {
  switch (kind) {
    case 'trigger':
      return <Play size={size} aria-hidden />;
    case 'read_village':
      return <Eye size={size} aria-hidden />;
    case 'verify_army':
      return <ShieldCheck size={size} aria-hidden />;
    case 'train_army':
      return <Swords size={size} aria-hidden />;
    case 'search_match':
      return <Search size={size} aria-hidden />;
    case 'condition':
      return <Filter size={size} aria-hidden />;
    case 'script_condition':
      return <Code2 size={size} aria-hidden />;
    case 'click_next':
      return <SkipForward size={size} aria-hidden />;
    case 'deploy_pattern':
      return <Crosshair size={size} aria-hidden />;
    case 'return_home':
      return <Home size={size} aria-hidden />;
    case 'wall_dump':
      return <BrickWall size={size} aria-hidden />;
    case 'delay':
      return <Clock size={size} aria-hidden />;
    case 'loop':
      return <Repeat size={size} aria-hidden />;
    case 'notify':
      return <Bell size={size} aria-hidden />;
  }
}

function RaidNodeInner({ data, selected }: NodeProps<RaidFlowNode>) {
  const spec = NODE_SPECS[data.config.kind];
  const summary = spec.summarize(data.config);
  const errorCount = data.errors.length;
  const twoOutputs = spec.outputs.length === 2;
  const statusClass = data.status ? ` raid-status-${data.status}` : '';

  return (
    <div
      className={`raid-node accent-${spec.accent}${selected ? ' is-selected' : ''}${errorCount > 0 ? ' has-error' : ''}${statusClass}`}
    >
      {spec.hasInput && (
        <Handle
          type="target"
          id={INPUT_HANDLE}
          position={Position.Left}
          className="raid-handle raid-handle-in"
        />
      )}

      <div className="raid-node-head">
        <span className={`raid-node-icon accent-${spec.accent}`}>{nodeKindIcon(data.config.kind, 15)}</span>
        <div className="raid-node-titles">
          <div className="raid-node-label" title={data.label}>
            {data.label}
          </div>
          <div className="raid-node-meta">
            <span className={`raid-class-chip class-${spec.actionClass.toLowerCase()}`}>{spec.actionClass}</span>
            {data.execCount !== undefined && data.execCount > 0 && (
              <span className="raid-exec-count mono">×{data.execCount}</span>
            )}
          </div>
        </div>
        {errorCount > 0 && (
          <span
            className="raid-error-badge mono"
            title={data.errors.map((e) => e.message).join('\n')}
          >
            <AlertCircle size={12} aria-hidden />
            {errorCount}
            <span className="sr-only"> validation error{errorCount === 1 ? '' : 's'}</span>
          </span>
        )}
      </div>

      <div className="raid-node-body">
        <span className="raid-node-summary mono" title={summary}>
          {summary}
        </span>
        {data.status && (
          <div className="raid-node-live">
            <StatusMark state={data.status} />
            {data.liveDetail && <span className="mono muted">{data.liveDetail}</span>}
          </div>
        )}
      </div>

      {spec.outputs.map((out, idx) => {
        const topPct = twoOutputs ? (idx === 0 ? '35%' : '70%') : '50%';
        return (
          <div key={out.id}>
            {out.label && (
              <span className="raid-handle-label" style={{ top: topPct }}>
                {out.label}
              </span>
            )}
            <Handle
              type="source"
              id={out.id}
              position={Position.Right}
              style={{ top: topPct }}
              className={`raid-handle raid-handle-out handle-${out.id}`}
            />
          </div>
        );
      })}
    </div>
  );
}

export const RaidNode = memo(RaidNodeInner);
