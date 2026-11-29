import { ReactFlowProvider } from '@xyflow/react';
import type { Workflow, WorkflowDef } from '../api';
import { WorkflowCanvas } from '../components/WorkflowCanvas';
import { InspectorDrawer } from '../components/InspectorDrawer';

export interface BuildPageProps {
  workflow: Workflow;
  selectedNode: string | null;
  onSelectNode: (id: string | null) => void;
  onSaveDefinition: (def: WorkflowDef) => Promise<boolean>;
  busy: boolean;
}

/** Build: the workflow definition only (no run state). Edits save through PUT; in-flight runs keep their snapshot. */
export function BuildPage(p: BuildPageProps) {
  return (
    <div className="buildpage">
      <section className="build-canvas" aria-label="Workflow canvas">
        <header className="build-head">
          <h1>Build</h1>
          <p>
            Version <span className="mono">{p.workflow.version}</span> · {p.workflow.definition.nodes.length} steps. Select a step to configure it; select an edge and press Delete to remove it.
          </p>
        </header>
        <div className="build-flow">
          <ReactFlowProvider>
            <WorkflowCanvas
              workflow={p.workflow}
              steps={undefined}
              nextWakeAt={undefined}
              now={0}
              workerAlive={false}
              selectedNodeId={p.selectedNode}
              onSelectNode={p.onSelectNode}
              onSaveDefinition={p.onSaveDefinition}
              fitKey="build"
              fitAll
            />
          </ReactFlowProvider>
        </div>
      </section>
      <InspectorDrawer
        configOnly
        workflow={p.workflow}
        view={null}
        selectedNodeId={p.selectedNode}
        onSelectNode={(id) => p.onSelectNode(id)}
        onSaveDefinition={p.onSaveDefinition}
        onRetryAnyway={() => {}}
        onMarkDone={() => {}}
        busy={p.busy}
      />
    </div>
  );
}
