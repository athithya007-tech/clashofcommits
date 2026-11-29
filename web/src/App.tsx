import { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { RotateCcw } from 'lucide-react';
import { api, ApiError, type OrderInput, type RunStatus, type WorkflowDef } from './api';
import { usePoll, useNow } from './usePoll';
import { TopBar } from './components/TopBar';
import { WorkflowCanvas } from './components/WorkflowCanvas';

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
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 4500);
  }, []);

  const [busy, setBusy] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(() => localStorage.getItem(LS_RUN));
  const [lastOrder, setLastOrder] = useState<OrderInput | null>(readOrder);

  useEffect(() => {
    if (selectedRun) localStorage.setItem(LS_RUN, selectedRun);
    else localStorage.removeItem(LS_RUN);
  }, [selectedRun]);

  // --- polling (SPEC §9): worker 1000 ms always; run 500 ms while active --------------------
  const workflows = usePoll((s) => api.listWorkflows(s), 5000);
  const workflow = workflows.data?.workflows[0];
  const { refresh: refreshWorkflows } = workflows;

  const worker = usePoll((s) => api.workerStatus(s), 1000);
  const runs = usePoll((s) => (workflow ? api.listRuns(workflow.id, s) : Promise.resolve({ runs: [] })), 2000, workflow?.id);

  // Default to the newest run when nothing is selected or the selection vanished (after Reset).
  useEffect(() => {
    const list = runs.data?.runs;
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

  const retrying = view?.steps.some((s) => s.status === 'RETRYING') ?? false;
  const now = useNow(100, retrying);

  // --- commands ------------------------------------------------------------------------------
  const { refresh: refreshWorker } = worker;
  const { refresh: refreshRuns } = runs;
  const { refresh: refreshRun } = run;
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
      }
    },
    [toast, refreshWorker, refreshRuns, refreshRun],
  );

  const submitOrder = useCallback(
    (input: OrderInput) =>
      command('Run workflow', async () => {
        if (!workflow) throw new Error('workflow not loaded');
        const r = await api.createRun(workflow.id, input);
        setLastOrder(input);
        localStorage.setItem(LS_ORDER, JSON.stringify(input));
        setSelectedRun(r.runId);
        setRunActive(true);
        if (r.deduplicated) toast('info', `${input.orderId} already has a run — deduplicated, nothing new was executed.`);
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
        toast('error', `Not saved — ${details?.join('; ') ?? (err as Error).message}`);
        return false;
      }
    },
    [workflow, toast, refreshWorkflows],
  );

  const runId = view?.run.id;
  const operatorAction = useMemo(() => {
    if (!runId) return { retry: null, done: null };
    return {
      retry: () =>
        void command('Resume', async () => {
          await api.resumeRun(runId);
          setRunActive(true);
        }),
      done: (nodeId: string) => void command('Mark done', async () => void (await api.markDone(runId, nodeId))),
    };
  }, [runId, command]);

  // --- render ----------------------------------------------------------------------------------
  const runSummary = runs.data?.runs ?? [];
  const overlay = (
    <div className="run-strip">
      {workflow && <span className="run-workflow">{workflow.name}</span>}
      {view ? (
        <>
          <span className={`run-status tone-${view.run.status.toLowerCase()}`}>{view.run.status.replace('_', ' ')}</span>
          <span className="mono run-order">{view.run.triggerKey}</span>
          {runSummary.length > 1 ? (
            <select className="mono run-select" value={view.run.id} onChange={(e) => setSelectedRun(e.target.value)} aria-label="Select run">
              {runSummary.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.triggerKey} · {r.id}
                </option>
              ))}
            </select>
          ) : (
            <span className="mono run-id">{view.run.id}</span>
          )}
          {view.run.errorMessage && <span className="run-error">{view.run.errorMessage}</span>}
          {view.run.status === 'FAILED' && (
            <button type="button" className="btn btn-sm" onClick={() => operatorAction.retry?.()} disabled={busy !== null}>
              <RotateCcw size={14} aria-hidden />
              Resume from failed step
            </button>
          )}
        </>
      ) : (
        <span className="run-empty">No runs yet. Run the example order, then try to break it.</span>
      )}
    </div>
  );

  return (
    <div className="studio">
      <TopBar
        workflowName={workflow?.name}
        worker={worker.data}
        workerError={worker.error !== undefined}
        epoch={view?.lease.epoch ?? null}
        lastOrder={lastOrder}
        busy={busy}
        onKill={() =>
          void command('Kill worker', async () => {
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
          void command('Reset demo', async () => {
            await api.resetDemo();
            setSelectedRun(null);
            toast('info', 'Demo reset: runs, events and external-world rows wiped; every service HEALTHY.');
          })
        }
      />

      <main className="canvas-wrap">
        {workflow ? (
          <ReactFlowProvider>
            <WorkflowCanvas
              workflow={workflow}
              steps={view?.steps}
              nextWakeAt={view?.run.nextWakeAt}
              now={now}
              workerAlive={worker.data?.alive === true}
              overlay={overlay}
              onSaveDefinition={saveDefinition}
              onRetryAnyway={operatorAction.retry}
              onMarkDone={operatorAction.done}
            />
          </ReactFlowProvider>
        ) : (
          <div className="canvas-loading">{workflows.error ? `Can't reach the API — ${workflows.error.message}. Is \`npm run dev\` running?` : 'Loading workflow…'}</div>
        )}
      </main>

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
