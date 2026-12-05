/**
 * Right 360px Inspector drawer for RaidLedger Builder (PRD §9.3).
 * Shows the selected node's configuration form (all 14 kinds) or the workflow Guardrails
 * form when nothing is selected.
 */
import { AlertCircle, Shield, Trash2, X } from 'lucide-react';
import type { Guardrails, NodeConfig } from '../api';
import { NODE_SPECS } from './nodeSpecs';
import { nodeKindIcon } from './RaidNode';
import type { RaidFlowNode } from './serialize';
import { DeployPatternEditor } from './inspector/DeployPatternEditor';
import { GuardrailsPanel } from './inspector/GuardrailsPanel';
import { SimpleNodeConfigEditor } from './inspector/NodeConfigEditors';
import { ScriptConditionEditor } from './inspector/ScriptConditionEditor';

export interface InspectorProps {
  selectedNode: RaidFlowNode | null;
  guardrails: Guardrails;
  onUpdateNode: (nodeId: string, patch: { label?: string; config?: NodeConfig }) => void;
  onDeleteNode: (nodeId: string) => void;
  onClearSelection: () => void;
  onUpdateGuardrails: (next: Guardrails) => void;
}

export function Inspector({
  selectedNode,
  guardrails,
  onUpdateNode,
  onDeleteNode,
  onClearSelection,
  onUpdateGuardrails,
}: InspectorProps) {
  if (!selectedNode) {
    return <GuardrailsPanel guardrails={guardrails} onChange={onUpdateGuardrails} />;
  }

  const { config, label, errors } = selectedNode.data;
  const spec = NODE_SPECS[config.kind];
  const patchConfig = (next: NodeConfig) => onUpdateNode(selectedNode.id, { config: next });
  const errCounts = new Map<string, number>();

  return (
    <aside className="builder-inspector" aria-label="Node inspector">
      <div className="inspector-head">
        <div className="inspector-head-title">
          <span className={`raid-node-icon accent-${spec.accent}`}>{nodeKindIcon(config.kind, 15)}</span>
          <div className="inspector-head-meta">
            <h2>{spec.label}</h2>
            <div className="inspector-sub">
              <span className="mono">{selectedNode.id}</span>
              <span className={`raid-class-chip class-${spec.actionClass.toLowerCase()}`}>{spec.actionClass}</span>
            </div>
          </div>
        </div>
        <div className="inspector-head-actions">
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => onDeleteNode(selectedNode.id)}
            title="Delete node (Del)"
            aria-label={`Delete ${label}`}
          >
            <Trash2 size={13} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={onClearSelection}
            title="Back to Guardrails"
            aria-label="Show guardrails"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      </div>

      <div className="inspector-scroll">
        {errors.length > 0 && (
          <div className="inspector-errors" role="alert">
            <div className="inspector-errors-head">
              <AlertCircle size={14} aria-hidden />
              <span>
                {errors.length} validation {errors.length === 1 ? 'error' : 'errors'}
              </span>
            </div>
            <ul>
              {errors.map((err) => {
                const base = `${err.code}:${err.message}`;
                const n = (errCounts.get(base) ?? 0) + 1;
                errCounts.set(base, n);
                return (
                  <li key={`${base}#${n}`}>
                    <span className="mono">{err.code}</span> — {err.message}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <label className="field">
          <span>Label</span>
          <input
            type="text"
            name="nodeLabel"
            autoComplete="off"
            value={label}
            maxLength={60}
            onChange={(e) => onUpdateNode(selectedNode.id, { label: e.target.value })}
          />
        </label>

        <div className="inspector-divider" />

        {config.kind === 'script_condition' ? (
          <ScriptConditionEditor key={selectedNode.id} config={config} onChange={patchConfig} />
        ) : config.kind === 'deploy_pattern' ? (
          <DeployPatternEditor config={config} onChange={patchConfig} />
        ) : (
          <SimpleNodeConfigEditor config={config} spec={spec} guardrails={guardrails} onChange={patchConfig} />
        )}
      </div>

      <div className="inspector-foot">
        <button type="button" className="btn btn-sm btn-quiet" onClick={onClearSelection}>
          <Shield size={13} aria-hidden />
          Edit workflow guardrails
        </button>
      </div>
    </aside>
  );
}
