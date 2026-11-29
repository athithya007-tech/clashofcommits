import { useCallback, useEffect, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { api, ApiError, type FaultMode, type MockService, type OrderInput, type RunStatus, type WorkflowDef } from './api';
import { usePoll, useNow } from './usePoll';
import { TopBar } from './components/TopBar';
import { WorkflowCanvas } from './components/WorkflowCanvas';
import { RunHud } from './components/RecoveryBanner';
import { InspectorDrawer } from './components/InspectorDrawer';
import { BottomDrawer } from './components/BottomDrawer';

const ACTIVE: ReadonlySet<RunStatus> = new Set(['PENDING', 'RUNNING']);
const LS_RUN = 'stepledger.selectedRun';
const LS_ORDER = 'stepledger.lastOrder';

interface Toast {
  id: number;
  tone: 'info' | 'error';
  text: string;
}

function readOrder(): OrderInput | null {
  try {
    const v = JSON.parse(localStorage.getItem(LS_ORDER) ?? 'null') as OrderInput | null;
    return v && typeof v.orderId === 'string' ? v : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-1), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3500);
  }, []);

  const [busy, setBusy] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(() => localStorage.getItem(LS_RUN));
  const [lastOrder, setLastOrder] = useState<OrderInput | null>(readOrder);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  // Below 1440 px the 360 px Inspector would shrink the four ledger cards to ~0.75 zoom (unreadable on a
  // projector), so it starts collapsed there and opens when a node is clicked.
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth >= 1440);
  const selectNode = useCallback((id: string | null) => {
    setSelectedNode(id);
    if (id) setInspectorOpen(true);
  }, []);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);

  useEffect(() => {
    if (selectedRun) localStorage.setItem(LS_RUN, selectedRun);
    else localStorage.removeItem(LS_RUN);
  }, [selectedRun]);

  // --- polling (SPEC §9): run 500 ms while active; worker + external world 1000 ms, even while the worker is dead.
  const workflows = usePoll((s) => api.listWorkflows(s), 5000);
  const workflow = workflows.data?.workflows[0];
  const { refresh: refreshWorkflows } = workflows;

  const worker = usePoll((s) => api.workerStatus(s), 1000);
  const runs = usePoll((s) => (workflow ? api.listRuns(workflow.id, s) : Promise.resolve({ runs: [] })), 2000, workflow?.id);

  // Runs wiped by Reset must never be re-selected from a stale list (they would only 404). Run ids are unique.
  const wipedRuns = useRef<Set<string>>(new Set());
  useEffect(() => {
    const list = runs.data?.runs.filter((r) => !wipedRuns.current.has(r.id));
    if (!list) return;
    if (selectedRun && list.some((r) => r.id === selectedRun)) return;
    setSelectedRun(list[0]?.id ?? null);
  }, [runs.data, selectedRun]);

  const [runActive, setRunActive] = useState(true);
  const run = usePoll((s) => (selectedRun ? api.getRun(selectedRun, s) : Promise.resolve(null)), runActive ? 500 : 2000, selectedRun);
  const view = run.data ?? null;
  useEffect(() => {
    if (view) setRunActive(ACTIVE.has(view.run.status));
  }, [view]);

  const orderId = view?.run.triggerKey;
  const world = usePoll((s) => api.externalWorld(orderId, s), 1000, orderId ?? '');
  const chaos = usePoll((s) => api.chaos(s), 2000);

  const retrying = view?.steps.some((s) => s.status === 'RETRYING') ?? false;
  const now = useNow(retrying ? 100 : 500, true);

  // --- commands --------------------------------------------------------------------------------
  const { refresh: refreshWorker } = worker;
  const { refresh: refreshRuns } = runs;
  const { refresh: refreshRun } = run;
  const { refresh: refreshWorld } = world;
  const { refresh: refreshChaos } = chaos;
  const command = useCallback(
    async (label: string, fn: () => Promise<void>) => {
      setBusy(label);
      try {
        await fn();
      } catch (err) {
        toast('error', `${label} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setBusy(null);
        refreshWorker();
        refreshRuns();
        refreshRun();
        refreshWorld();
        refreshChaos();
      }
    },
    [toast, refreshWorker, refreshRuns, refreshRun, refreshWorld, refreshChaos],
  );

  const submitOrder = useCallback(
    (input: OrderInput) =>
      command('Run order', async () => {
        if (!workflow) throw new Error('workflow not loaded');
        const r = await api.createRun(workflow.id, input);
        setLastOrder(input);
        localStorage.setItem(LS_ORDER, JSON.stringify(input));
        setSelectedRun(r.runId);
        setRunActive(true);
        if (r.deduplicated) toast('info', `${input.orderId} already has a run: deduplicated, nothing new was executed.`);
      }),
    [command, workflow, toast],
  );

  const saveDefinition = useCallback(
    async (definition: WorkflowDef): Promise<boolean> => {
      if (!workflow) return false;
      try {
        await api.saveWorkflow(workflow.id, definition);
        toast('info', 'Workflow saved. New runs use this version; in-flight runs keep their snapshot.');
        refreshWorkflows();
        return true;
      } catch (err) {
        const details = err instanceof ApiError && err.body && typeof err.body === 'object' ? (err.body as { details?: string[] }).details : undefined;
        toast('error', `Not saved: ${details?.join('; ') ?? (err as Error).message}`);
        return false;
      }
    },
    [workflow, toast, refreshWorkflows],
  );

  const runId = view?.run.id;
  const resume = useCallback(() => {
    if (!runId) return;
    void command('Resume', async () => {
      await api.resumeRun(runId);
      setRunActive(true);
    });
  }, [runId, command]);
  const markDone = useCallback(
    (nodeId: string) => {
      if (!runId) return;
      void command('Mark done', async () => {
        await api.markDone(runId, nodeId);
        setRunActive(true);
      });
    },
    [runId, command],
  );

  const setFault = useCallback(
    (service: MockService, mode: FaultMode) => void command('Set fault mode', async () => void (await api.setFault(service, mode))),
    [command],
  );
  const setCrash = useCallback(
    (nodeId: string | null) =>
      void command('Arm crash', async () => {
        for (const f of chaos.data?.crashFlags ?? []) if (f.nodeId !== nodeId) await api.clearCrash(f.nodeId);
        if (nodeId) await api.setCrash(nodeId);
      }),
    [command, chaos.data],
  );

  const w = world.data;
  const duplicates = w ? Math.max(0, w.tickets - 1) + Math.max(0, w.emails - 1) + Math.max(0, w.sheetRows - 1) : undefined;

  // --- render ------------------------------------------------------------------------------------
  return (
    <div className="studio">
      <TopBar
        workflowName={workflow?.name}
        worker={worker.data}
        workerError={worker.error !== undefined}
        epoch={view?.lease.epoch ?? null}
        lastOrder={lastOrder}
        busy={busy}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onKill={() =>
          void command('SIGKILL', async () => {
            const r = await api.killWorker();
            toast('info', `SIGKILL sent to PID ${r.killedPid}. No graceful shutdown.`);
          })
        }
        onStart={() =>
          void command('Start worker', async () => {
            const r = await api.startWorker();
            toast('info', `Worker started · PID ${r.pid}`);
          })
        }
        onRun={submitOrder}
        onSendAgain={() => lastOrder && submitOrder(lastOrder)}
        onReset={() =>
          void command('Reset', async () => {
            for (const r of runs.data?.runs ?? []) wipedRuns.current.add(r.id);
            setSelectedRun(null);
            await api.resetDemo();
            toast('info', 'Demo reset: runs, events and external-world rows wiped; every service HEALTHY.');
          })
        }
      />

      <div className={`workspace${inspectorOpen ? '' : ' no-inspector'}${drawerCollapsed ? ' drawer-collapsed' : ''}`}>
        <main className="canvas-col">
          <div className="canvas-wrap">
            <div className="hud-dock">
              <RunHud
                view={view}
                runs={runs.data?.runs ?? []}
                duplicates={duplicates}
                busy={busy !== null}
                onSelectRun={setSelectedRun}
                onResume={resume}
              />
            </div>
            {workflow ? (
              <ReactFlowProvider>
                <WorkflowCanvas
                  workflow={workflow}
                  steps={view?.steps}
                  nextWakeAt={view?.run.nextWakeAt}
                  now={now}
                  workerAlive={worker.data?.alive === true}
                  selectedNodeId={selectedNode}
                  onSelectNode={selectNode}
                  onSaveDefinition={saveDefinition}
                  fitKey={`${inspectorOpen}-${drawerCollapsed}`}
                />
              </ReactFlowProvider>
            ) : (
              <div className="canvas-loading">
                {workflows.error ? `Can't reach the API (${workflows.error.message}). Is \`npm run dev\` running?` : 'Loading workflow…'}
              </div>
            )}
          </div>
        </main>

        {inspectorOpen && workflow && (
          <InspectorDrawer
            workflow={workflow}
            view={view}
            selectedNodeId={selectedNode}
            onSelectNode={setSelectedNode}
            onSaveDefinition={saveDefinition}
            onRetryAnyway={resume}
            onMarkDone={markDone}
            busy={busy !== null}
          />
        )}

        <BottomDrawer
          collapsed={drawerCollapsed}
          onToggle={() => setDrawerCollapsed((v) => !v)}
          faultModes={chaos.data?.faultModes}
          crashFlags={chaos.data?.crashFlags}
          chaosError={chaos.error !== undefined}
          nodes={workflow?.definition.nodes ?? []}
          world={w}
          view={view}
          now={now}
          busy={busy !== null}
          onSetFault={setFault}
          onSetCrash={setCrash}
        />
      </div>

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
