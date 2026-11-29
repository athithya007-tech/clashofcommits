import { useCallback, useEffect, useRef, useState } from 'react';
import { FlaskConical, ListOrdered, Repeat2, RefreshCcw, Workflow as WorkflowIcon } from 'lucide-react';
import { api, ApiError, type FaultMode, type MockService, type OrderInput, type RunStatus, type WorkflowDef } from './api';
import { usePoll, useNow } from './usePoll';
import { hrefFor, navigate, onLinkClick, useRoute, type Route } from './router';
import { StepLedgerMark } from './components/icons/StepLedgerIcons';
import { RunOrderButton } from './components/RunOrderButton';
import { StatusBar } from './components/StatusBar';
import { FaultLab } from './components/FaultLab';
import { RunPage } from './pages/RunPage';
import { RunsPage } from './pages/RunsPage';
import { BuildPage } from './pages/BuildPage';

const ACTIVE: ReadonlySet<RunStatus> = new Set(['PENDING', 'RUNNING']);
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
  const route = useRoute();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-1), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3500);
  }, []);

  const [busy, setBusy] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<OrderInput | null>(readOrder);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [labOpen, setLabOpen] = useState(false);

  // --- polling (SPEC §9 intervals, unchanged) ------------------------------------------------------
  const workflows = usePoll((s) => api.listWorkflows(s), 5000);
  const workflow = workflows.data?.workflows[0];
  const worker = usePoll((s) => api.workerStatus(s), 1000);
  // No polling until the workflow is known, so an empty placeholder list can never drive the "/" redirect.
  const runs = usePoll((s) => api.listRuns(workflow!.id, s), workflow ? 2000 : null, workflow?.id);
  const chaos = usePoll((s) => api.chaos(s), 2000);

  const runId = route.name === 'run' ? route.runId : null;
  const [runActive, setRunActive] = useState(true);
  const run = usePoll((s) => (runId ? api.getRun(runId, s) : Promise.resolve(null)), runActive ? 500 : 2000, runId);
  const view = run.data ?? null;
  useEffect(() => {
    if (view) setRunActive(ACTIVE.has(view.run.status));
  }, [view]);
  const orderId = view?.run.triggerKey;
  const world = usePoll((s) => (orderId ? api.externalWorld(orderId, s) : Promise.resolve(undefined)), 1000, orderId ?? '');

  const retrying = view?.steps.some((s) => s.status === 'RETRYING') ?? false;
  const now = useNow(retrying ? 100 : 500, true);
  const workerAlive = worker.data?.alive === true;

  // Runs wiped by Reset must never be re-selected from a stale list (they would only 404).
  const wipedRuns = useRef<Set<string>>(new Set());
  const liveRuns = (runs.data?.runs ?? []).filter((r) => !wipedRuns.current.has(r.id));

  // "/" goes to the newest run, or to Build when there is none.
  useEffect(() => {
    if (route.name !== 'root' || !runs.data) return;
    navigate(liveRuns[0] ? hrefFor({ name: 'run', runId: liveRuns[0].id }) : hrefFor({ name: 'build' }), { replace: true });
  }, [route.name, runs.data, liveRuns]);

  // --- commands ----------------------------------------------------------------------------------
  const { refresh: refreshWorker } = worker;
  const { refresh: refreshRuns } = runs;
  const { refresh: refreshRun } = run;
  const { refresh: refreshWorld } = world;
  const { refresh: refreshChaos } = chaos;
  const { refresh: refreshWorkflows } = workflows;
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
        setRunActive(true);
        navigate(hrefFor({ name: 'run', runId: r.runId }));
        if (r.deduplicated) toast('info', `${input.orderId} already has a run — deduplicated, nothing new was executed.`);
      }),
    [command, workflow, toast],
  );

  const sendAgain = useCallback(() => {
    if (!view) return;
    const i = view.run.input;
    const input: OrderInput = {
      orderId: view.run.triggerKey,
      buyerEmail: typeof i.buyerEmail === 'string' ? i.buyerEmail : '',
      eventName: typeof i.eventName === 'string' ? i.eventName : '',
    };
    submitOrder(input);
  }, [view, submitOrder]);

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

  const resume = useCallback(() => {
    if (!view) return;
    const id = view.run.id;
    void command('Resume', async () => {
      await api.resumeRun(id);
      setRunActive(true);
    });
  }, [view, command]);

  const markDone = useCallback(
    (nodeId: string) => {
      if (!view) return;
      const id = view.run.id;
      void command('Mark done', async () => {
        await api.markDone(id, nodeId);
        setRunActive(true);
      });
    },
    [view, command],
  );

  const setFault = useCallback(
    (service: MockService, mode: FaultMode) => void command('Set fault', async () => void (await api.setFault(service, mode))),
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

  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    if (!confirmReset) return;
    const t = setTimeout(() => setConfirmReset(false), 3000);
    return () => clearTimeout(t);
  }, [confirmReset]);
  const reset = () =>
    void command('Reset', async () => {
      for (const r of runs.data?.runs ?? []) wipedRuns.current.add(r.id);
      await api.resetDemo();
      navigate(hrefFor({ name: 'runs' }));
      toast('info', 'Demo reset: runs, events and external-world rows wiped; every service healthy.');
    });

  const nodes = workflow?.definition.nodes ?? [];
  const section = route.name === 'build' ? 'Build' : route.name === 'runs' ? 'Runs' : route.name === 'run' ? 'Runs' : '';

  // --- render ------------------------------------------------------------------------------------
  return (
    <div className="shell">
      <nav className="rail" aria-label="Primary">
        <a className="rail-brand" href="/" onClick={(e) => onLinkClick(e, '/')}>
          <StepLedgerMark size={22} />
          <span>StepLedger</span>
        </a>
        <p className="rail-workflow" title="Workflow">
          {workflow?.name ?? 'Loading…'}
        </p>
        <ul className="rail-nav">
          <RailLink route={{ name: 'build' }} current={route} icon={<WorkflowIcon size={16} aria-hidden />} label="Build" />
          <RailLink route={{ name: 'runs' }} current={route} icon={<ListOrdered size={16} aria-hidden />} label="Runs" count={liveRuns.length} />
          {view && route.name === 'run' && (
            <li>
              <span className="rail-link is-current rail-sub" aria-current="page">
                <span className="mono">{view.run.triggerKey}</span>
              </span>
            </li>
          )}
        </ul>
      </nav>

      <header className="header">
        <nav className="crumbs" aria-label="Breadcrumb">
          <span>{workflow?.name ?? 'StepLedger'}</span>
          {section && (
            <>
              <span aria-hidden>/</span>
              {route.name === 'run' ? (
                <a href={hrefFor({ name: 'runs' })} onClick={(e) => onLinkClick(e, hrefFor({ name: 'runs' }))}>
                  Runs
                </a>
              ) : (
                <span aria-current="page">{section}</span>
              )}
            </>
          )}
          {route.name === 'run' && view && (
            <>
              <span aria-hidden>/</span>
              <span className="mono" aria-current="page">
                {view.run.triggerKey}
              </span>
            </>
          )}
        </nav>
        <div className="header-actions">
          <button type="button" className={`btn btn-quiet${labOpen ? ' is-pressed' : ''}`} aria-pressed={labOpen} onClick={() => setLabOpen((v) => !v)}>
            <FlaskConical size={14} aria-hidden />
            Fault Lab
          </button>
          {route.name === 'run' && view && (
            <button type="button" className="btn btn-quiet" onClick={sendAgain} disabled={busy !== null} title="POST the same order again to show trigger deduplication">
              <Repeat2 size={14} aria-hidden />
              Send this order again
            </button>
          )}
          <button
            type="button"
            className={`btn btn-quiet${confirmReset ? ' btn-confirm' : ''}`}
            onClick={() => {
              if (!confirmReset) return setConfirmReset(true);
              setConfirmReset(false);
              reset();
            }}
            disabled={busy !== null}
          >
            <RefreshCcw size={14} aria-hidden />
            {confirmReset ? 'Confirm reset' : 'Reset demo'}
          </button>
          <RunOrderButton initial={lastOrder} disabled={busy !== null || !workflow} onRun={submitOrder} />
        </div>
      </header>

      <main className="main">
        <div className="main-scroll">
          {!workflow ? (
            <p className="empty">{workflows.error ? `Can't reach the API (${workflows.error.message}). Is \`npm run dev\` running?` : 'Loading…'}</p>
          ) : route.name === 'build' ? (
            <BuildPage workflow={workflow} selectedNode={selectedNode} onSelectNode={setSelectedNode} onSaveDefinition={saveDefinition} busy={busy !== null} />
          ) : route.name === 'runs' ? (
            <RunsPage runs={liveRuns} loading={!runs.data} />
          ) : route.name === 'run' ? (
            view ? (
              <RunPage
                view={view}
                world={world.data}
                worldUnavailable={world.error !== undefined}
                workerAlive={workerAlive}
                now={now}
                busy={busy !== null}
                faultLab={null}
                onResume={resume}
                onMarkDone={markDone}
              />
            ) : run.error ? (
              <p className="empty">
                This run no longer exists (the demo may have been reset).{' '}
                <a href={hrefFor({ name: 'runs' })} onClick={(e) => onLinkClick(e, hrefFor({ name: 'runs' }))}>
                  Back to Runs
                </a>
              </p>
            ) : (
              <p className="empty">Loading run…</p>
            )
          ) : (
            <p className="empty">Loading…</p>
          )}
        </div>
        {labOpen && (
          <FaultLab
            faultModes={chaos.data?.faultModes}
            crashFlags={chaos.data?.crashFlags}
            unavailable={chaos.error !== undefined}
            nodes={nodes}
            busy={busy !== null}
            onSetFault={setFault}
            onSetCrash={setCrash}
            onClose={() => setLabOpen(false)}
          />
        )}
      </main>

      <StatusBar
        worker={worker.data}
        apiDown={worker.error !== undefined}
        epoch={route.name === 'run' ? (view?.lease.epoch ?? null) : null}
        chaos={chaos.data}
        nodes={nodes}
        busy={busy !== null}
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
        onOpenFaultLab={() => setLabOpen(true)}
      />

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

function RailLink({ route, current, icon, label, count }: { route: Route; current: Route; icon: React.ReactNode; label: string; count?: number }) {
  const href = hrefFor(route);
  const active = current.name === route.name || (route.name === 'runs' && current.name === 'run');
  return (
    <li>
      <a className={`rail-link${active ? ' is-current' : ''}`} href={href} aria-current={current.name === route.name ? 'page' : undefined} onClick={(e) => onLinkClick(e, href)}>
        {icon}
        <span>{label}</span>
        {count !== undefined && count > 0 && <span className="rail-count mono">{count}</span>}
      </a>
    </li>
  );
}
