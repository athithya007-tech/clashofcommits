/**
 * Live Run Board (/runs/:id) — HERO SHOWCASE (PRD §9.4, B-07/B-08/B-09).
 * - Top command bar: status, Pause/Resume/Cancel, Clash KPI pills (Raids, Gold, Elixir, Dark, Trophies, Gems=0),
 *   and live 8-Invariant (I1–I8) proof pill strip.
 * - Left column: Read-only React Flow v12 graph (reusing RaidNode + LoopBackEdge + workflowDefToFlow) with live
 *   SSE node highlighting, plus compact Raids Ledger & Recovery Reports tabs.
 * - Right column: Clash Tablet Device Bezel with live /api/game/screen.png (SSE + 1s refresh) OR historical
 *   /api/frames/:sha snapshot, plus Vision X-Ray SVG overlay drawing SCREEN_ANCHORS, OCR_REGIONS, INDICATORS,
 *   and BUTTONS from shared/game-contract.ts.
 * - Bottom panel: Clickable Time Machine frame thumbnails + filterable newest-first live SSE Event Timeline.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Pause,
  Play,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react';
import {
  api,
  HttpApiError,
  type EngineEvent,
  type InvariantResult,
  type Observation,
  type RecoveryReport,
  type RunDetail,
  type StepView,
  type SystemStatus,
} from '../api';
import { LoopBackEdge } from '../builder/LoopBackEdge';
import { RaidNode } from '../builder/RaidNode';
import { workflowDefToFlow, type RaidFlowEdge, type RaidFlowNode } from '../builder/serialize';
import {
  EventTimelinePanel,
  FrameFilmstrip,
  RaidsLedgerTable,
  RecoveryReportsPanel,
  eventMatchesCategory,
  fmtCompact,
  type EventCategory,
} from '../components/run/RunTelemetryPanels';
import { TabletViewer, type CapturedFrame } from '../components/run/TabletViewer';
import { StatusMark } from '../components/StatusMark';
import { runStatusToUi, stepStatusToUi, type UiStatus } from '../lib/derive';
import type { RunLens } from '../router';
import { subscribeStream } from '../sse';

// Module-scope React Flow registries
const nodeTypes = { raid: RaidNode };
const edgeTypes = { loopBack: LoopBackEdge };
const RUN_FIT_VIEW_OPTIONS = { padding: 0.14 } as const;
const RUN_PRO_OPTIONS = { hideAttribution: true } as const;
const LEFT_TABS: readonly LeftTab[] = ['graph', 'raids', 'reports'];

export interface RunPageProps {
  runId: string;
  lens: RunLens;
  stepId: string | null;
  onToast?: (tone: 'info' | 'error', text: string) => void;
  onHeaderSlot?: (slot: ReactNode) => void;
  system?: SystemStatus | null;
}

type LeftTab = 'graph' | 'raids' | 'reports';

const ACTIVE_RUN_STATUSES = new Set(['PENDING', 'RUNNING', 'WAITING']);

function fmtElapsed(startedAt: number | null, completedAt: number | null, nowMs: number): string {
  if (!startedAt) return 'Queued';
  const end = completedAt ?? nowMs;
  const sec = Math.max(0, Math.floor((end - startedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

function buildOutcomeSentence(detail: RunDetail, reports: readonly RecoveryReport[]): string {
  const { run } = detail;
  const phase =
    run.status === 'COMPLETED'
      ? `Completed ${run.raidsCompleted} of ${run.maxRaids} raids`
      : run.status === 'RUNNING'
        ? `Running raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
        : run.status === 'WAITING'
          ? `Waiting (${run.waitReason?.toLowerCase() ?? 'timer'}) on raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
          : run.status === 'PAUSED'
            ? `Paused at raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
            : run.status === 'NEEDS_ATTENTION'
              ? `Paused — operator confirmation needed on raid ${Math.max(1, run.raidIndex)}`
              : run.status === 'ABORTED_GUARDRAIL'
                ? `Stopped safely by guardrail on raid ${Math.max(1, run.raidIndex)}`
                : run.status === 'PENDING'
                  ? `Queued (#${run.queuePosition ?? 1}) for ${run.maxRaids} raids`
                  : `${run.status} at raid ${run.raidsCompleted} of ${run.maxRaids}`;

  const latestReport = reports[reports.length - 1];
  const recoveryText = latestReport
    ? `recovered ${run.recoveries}× (worker ${latestReport.previous.workerPid ?? '—'} → ${latestReport.next.workerPid}, epoch ${latestReport.previous.epoch} → ${latestReport.next.epoch})`
    : `${run.recoveries} ${run.recoveries === 1 ? 'recovery' : 'recoveries'}`;

  return `${phase} · ${recoveryText} · ${run.duplicates} duplicate irreversible actions · ${run.gemsSpent} gems spent.`;
}

function shortInvariantLabel(inv: InvariantResult): string {
  switch (inv.id) {
    case 'I1_RAIDS_ONCE':
      return 'I1 Raids Once';
    case 'I2_BATTLE_PER_RAID':
      return 'I2 1 Battle/Raid';
    case 'I3_NO_DUP_IRREVERSIBLE':
      return 'I3 0 Duplicates';
    case 'I4_ZERO_GEMS':
      return 'I4 0 Gems';
    case 'I5_NO_REEXEC':
      return 'I5 0 Re-exec';
    case 'I6_WALLS_MATCH':
      return 'I6 Walls Match';
    case 'I7_EPOCH_MONOTONIC':
      return 'I7 Epoch Mono';
    case 'I8_NO_TAP_WHILE_OPEN':
      return 'I8 0 Taps Open';
    default:
      return inv.id;
  }
}

export function RunPage(props: RunPageProps) {
  return (
    <ReactFlowProvider>
      <RunShowcase {...props} />
    </ReactFlowProvider>
  );
}

function RunShowcase({ runId, lens, stepId, onToast, onHeaderSlot, system }: RunPageProps) {
  const { fitView } = useReactFlow<RaidFlowNode, RaidFlowEdge>();
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [invariants, setInvariants] = useState<InvariantResult[]>([]);
  const [reports, setReports] = useState<RecoveryReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [leftTab, setLeftTab] = useState<LeftTab>(lens === 'raids' ? 'raids' : 'graph');
  const [xrayOn, setXrayOn] = useState<boolean>(true);
  const [screenTick, setScreenTick] = useState<number>(() => Date.now());
  const [screenOffline, setScreenOffline] = useState<boolean>(false);
  const [selectedFrameKey, setSelectedFrameKey] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<EventCategory>('all');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const fittedRef = useRef(false);
  const tabRefs = useRef<Record<LeftTab, HTMLButtonElement | null>>({ graph: null, raids: null, reports: null });

  const loadRunDetail = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const d = await api.getRun(runId, signal);
        if (signal?.aborted) return;
        setDetail(d);
        setError(null);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [runId],
  );

  const loadInvariantsAndReports = useCallback(
    async (signal?: AbortSignal) => {
      const [invRes, repRes] = await Promise.allSettled([
        api.getRunInvariants(runId, signal),
        api.getRunReports(runId, signal),
      ]);
      if (signal?.aborted) return;
      if (invRes.status === 'fulfilled') setInvariants(invRes.value);
      if (repRes.status === 'fulfilled') setReports(repRes.value);
    },
    [runId],
  );

  // Initial load + SSE subscription
  useEffect(() => {
    fittedRef.current = false;
    setSelectedFrameKey(null);
    setEvents([]);
    setInvariants([]);
    setReports([]);
    setError(null);

    const ac = new AbortController();
    void loadRunDetail(ac.signal);
    void loadInvariantsAndReports(ac.signal);

    api
      .listRunEvents(runId, 0, 500, ac.signal)
      .then((initialEvents) => {
        if (!ac.signal.aborted) setEvents(initialEvents);
      })
      .catch(() => {
        // SSE or fallback will populate
      });

    let detailDebounce: number | null = null;
    const scheduleDetailRefresh = () => {
      if (detailDebounce !== null) return;
      detailDebounce = window.setTimeout(() => {
        detailDebounce = null;
        void loadRunDetail();
      }, 240);
    };

    const unsub = subscribeStream(runId, {
      fallbackMs: 2000,
      onEvent: (ev) => {
        setEvents((prev) => {
          if (prev.some((x) => x.id === ev.id)) return prev;
          return [...prev.slice(-499), ev];
        });

        if (ev.type === 'SCREEN_OBSERVED' || ev.type === 'TAP_SENT' || ev.type === 'STEP_COMPLETED') {
          setScreenTick(Date.now());
        }

        if (
          ev.type.startsWith('RUN_') ||
          ev.type.startsWith('STEP_') ||
          ev.type.startsWith('RAID_') ||
          ev.type.startsWith('INTENT_') ||
          ev.type === 'RECOVERY_SUMMARY' ||
          ev.type === 'OPERATOR_RESOLVED' ||
          ev.type === 'BRANCH_TAKEN'
        ) {
          scheduleDetailRefresh();
        }

        if (ev.type === 'RAID_COMPLETED' || ev.type === 'RUN_COMPLETED' || ev.type === 'RECOVERY_SUMMARY') {
          void loadInvariantsAndReports();
        }
      },
    });

    const invTimer = window.setInterval(() => {
      void loadInvariantsAndReports();
    }, 5000);

    return () => {
      ac.abort();
      unsub();
      window.clearInterval(invTimer);
      if (detailDebounce !== null) window.clearTimeout(detailDebounce);
    };
  }, [runId, loadRunDetail, loadInvariantsAndReports]);

  // Fit graph once when definition first arrives
  useEffect(() => {
    if (!detail || fittedRef.current || leftTab !== 'graph') return;
    fittedRef.current = true;
    window.requestAnimationFrame(() => {
      void fitView({ padding: 0.14, duration: 200 });
    });
  }, [detail, leftTab, fitView]);

  // 1s live screen refresh & elapsed clock while run is active
  const isRunActive = detail ? ACTIVE_RUN_STATUSES.has(detail.run.status) : true;
  useEffect(() => {
    if (!isRunActive) return;
    const t = window.setInterval(() => {
      setNowMs(Date.now());
      setScreenTick(Date.now());
    }, 1000);
    return () => window.clearInterval(t);
  }, [isRunActive]);

  // Extract clickable historical frames from steps
  const capturedFrames = useMemo<CapturedFrame[]>(() => {
    if (!detail) return [];
    const out: CapturedFrame[] = [];
    for (const step of detail.steps) {
      if (step.frameBefore) {
        out.push({
          key: `${step.id}:before`,
          sha: step.frameBefore,
          phase: 'before',
          step,
          obs: step.obsBefore,
        });
      }
      if (step.frameAfter && step.frameAfter !== step.frameBefore) {
        out.push({
          key: `${step.id}:after`,
          sha: step.frameAfter,
          phase: 'after',
          step,
          obs: step.obsAfter,
        });
      }
    }
    return out;
  }, [detail]);

  // Honor `?step=` URL query param when landing on a specific step
  useEffect(() => {
    if (!stepId || capturedFrames.length === 0) return;
    const match = capturedFrames.find((f) => f.step.id === stepId && f.phase === 'after')
      ?? capturedFrames.find((f) => f.step.id === stepId);
    if (match) setSelectedFrameKey(match.key);
  }, [stepId, capturedFrames]);

  const selectedFrame = useMemo(
    () => (selectedFrameKey ? capturedFrames.find((f) => f.key === selectedFrameKey) ?? null : null),
    [capturedFrames, selectedFrameKey],
  );

  const capturedFramesRef = useRef(capturedFrames);
  capturedFramesRef.current = capturedFrames;

  const handleFlowNodeClick = useCallback((_ev: unknown, node: RaidFlowNode) => {
    const list = capturedFramesRef.current;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]!.step.nodeId === node.id) {
        setSelectedFrameKey(list[i]!.key);
        return;
      }
    }
  }, []);

  // Latest observation for Live Spectator X-Ray overlay
  const latestObservation = useMemo<Observation | null>(() => {
    if (!detail) return null;
    for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
      const s = detail.steps[i]!;
      if (s.obsAfter) return s.obsAfter;
      if (s.obsBefore) return s.obsBefore;
    }
    return null;
  }, [detail]);

  const activeObservation = selectedFrame ? selectedFrame.obs : latestObservation;

  // Build React Flow nodes & edges with live step status overlay
  const flowData = useMemo(() => {
    if (!detail) return { nodes: [] as RaidFlowNode[], edges: [] as RaidFlowEdge[] };
    const { run, steps, intents, definition } = detail;

    const replayedStepIds = new Set(intents.filter((i) => i.replayed).map((i) => i.stepId));
    const counts = new Map<string, number>();
    const latestInCurrentRaid = new Map<string, StepView>();
    const latestOverall = new Map<string, StepView>();

    const targetRaid = run.raidIndex > 0 ? run.raidIndex : Math.max(0, ...steps.map((s) => s.raidIndex));

    for (const s of steps) {
      counts.set(s.nodeId, (counts.get(s.nodeId) ?? 0) + 1);
      latestOverall.set(s.nodeId, s);
      if (s.raidIndex === targetRaid) {
        latestInCurrentRaid.set(s.nodeId, s);
      }
    }

    const statusByNode = new Map<string, { status: UiStatus; execCount: number; liveDetail?: string }>();
    for (const node of definition.nodes) {
      const execCount = counts.get(node.id) ?? 0;
      const step = latestInCurrentRaid.get(node.id) ?? (run.status === 'COMPLETED' ? latestOverall.get(node.id) : undefined);

      if (run.cursorNodeId === node.id && (run.status === 'RUNNING' || run.status === 'WAITING')) {
        const isWaiting = run.status === 'WAITING';
        const liveDetail = isWaiting
          ? `Waiting: ${run.waitReason?.toLowerCase() ?? 'network'}`
          : step
            ? `att ${step.attempt}/${step.maxAttempts}`
            : 'Executing';
        statusByNode.set(node.id, {
          status: isWaiting ? 'waiting' : 'active',
          execCount,
          liveDetail,
        });
      } else if (step) {
        const uiStatus = stepStatusToUi(step.status, {
          reused: step.reusedCount > 0,
          replayed: replayedStepIds.has(step.id),
        });
        const liveDetail =
          step.status === 'RETRYING'
            ? `att ${step.attempt}/${step.maxAttempts}`
            : step.branchTaken && step.branchTaken !== 'out'
              ? `→ ${step.branchTaken}`
              : undefined;
        statusByNode.set(node.id, { status: uiStatus, execCount, liveDetail });
      } else {
        statusByNode.set(node.id, { status: 'idle', execCount });
      }
    }

    return workflowDefToFlow(definition, { statusByNode });
  }, [detail]);

  // Loot & trophy KPIs aggregated from detail.raids
  const totals = useMemo(() => {
    let gold = 0;
    let elixir = 0;
    let dark = 0;
    let trophies = 0;
    let walls = 0;
    for (const r of detail?.raids ?? []) {
      gold += r.lootGold;
      elixir += r.lootElixir;
      dark += r.lootDark;
      trophies += r.trophiesDelta;
      walls += r.wallsUpgraded;
    }
    return { gold, elixir, dark, trophies, walls };
  }, [detail]);

  // Run control handlers
  const handleRunControl = useCallback(
    async (action: 'pause' | 'resume' | 'cancel') => {
      setBusyAction(action);
      try {
        if (action === 'pause') await api.pauseRun(runId);
        else if (action === 'resume') await api.resumeRun(runId);
        else await api.cancelRun(runId);
        onToast?.('info', `Run ${action} requested`);
        await loadRunDetail();
      } catch (err) {
        const msg = err instanceof HttpApiError ? `${err.code}: ${err.message}` : `Failed to ${action} run`;
        onToast?.('error', msg);
      } finally {
        setBusyAction(null);
      }
    },
    [runId, loadRunDetail, onToast],
  );

  const handleResolveStep = async (stepIdToResolve: string, decision: 'MARK_APPLIED' | 'RETRY_SAME_KEY') => {
    setBusyAction(decision);
    try {
      await api.resolveStep(runId, stepIdToResolve, { decision });
      onToast?.('info', `Resolved step with ${decision}`);
      await loadRunDetail();
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? err.message : 'Failed to resolve step');
    } finally {
      setBusyAction(null);
    }
  };

  // Populate App header slot with Pause/Resume/Cancel + Export JSON
  useEffect(() => {
    if (!onHeaderSlot || !detail) return;
    const status = detail.run.status;
    const showPause = status === 'RUNNING' || status === 'WAITING';
    const showResume = status === 'PAUSED';
    const showCancel = status === 'PENDING' || status === 'RUNNING' || status === 'WAITING' || status === 'PAUSED' || status === 'NEEDS_ATTENTION';

    onHeaderSlot(
      <>
        {showPause && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('pause')}
          >
            <Pause size={13} aria-hidden />
            Pause
          </button>
        )}
        {showResume && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('resume')}
          >
            <Play size={13} aria-hidden />
            Resume
          </button>
        )}
        {showCancel && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('cancel')}
          >
            <Square size={12} aria-hidden />
            Cancel
          </button>
        )}
        <a className="btn btn-sm" href={api.exportRunUrl(runId)} download={`${runId}.json`}>
          <Download size={13} aria-hidden />
          Export
        </a>
      </>,
    );
    return () => onHeaderSlot(null);
  }, [onHeaderSlot, detail, busyAction, handleRunControl, runId]);

  const attentionStep = useMemo(
    () => detail?.steps.find((s) => s.status === 'NEEDS_ATTENTION') ?? null,
    [detail],
  );

  const filteredEvents = useMemo(
    () => [...events].reverse().filter((ev) => eventMatchesCategory(ev, eventFilter)),
    [events, eventFilter],
  );

  if (error && !detail) {
    return (
      <div className="page">
        <div className="page-head">
          <h1>Run {runId}</h1>
          <p className="accent-crimson">{error}</p>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="page">
        <p className="empty-state">Loading run {runId}…</p>
      </div>
    );
  }

  const { run } = detail;

  return (
    <div className="run-showcase">
      {/* Top Hero Strip */}
      <section className="run-hero">
        <div className="run-hero-top">
          <div className="run-hero-title">
            <StatusMark
              state={runStatusToUi(run.status)}
              label={run.status === 'PENDING' && run.queuePosition ? `Queued #${run.queuePosition}` : undefined}
            />
            <h1>{run.workflowName}</h1>
            <span className="version-chip mono is-locked">
              v{run.version} · #{run.contentHash.slice(0, 8)}
            </span>
            <span className="raid-counter-pill mono">
              Raid {Math.max(run.raidIndex, run.raidsCompleted)} / {run.maxRaids}
            </span>
            <span className="mono muted">
              {fmtElapsed(run.startedAt, run.completedAt, nowMs)}
            </span>
          </div>
          <p className="run-outcome" aria-live="polite">
            {buildOutcomeSentence(detail, reports)}
          </p>
        </div>

        {/* Clash KPI Strip */}
        <div className="kpi-strip kpi-strip-6">
          <div className="kpi-tile">
            <span className="kpi-label">Raids Done</span>
            <span className="kpi-value mono">
              {run.raidsCompleted}
              <span className="muted">/{run.maxRaids}</span>
            </span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Gold Looted</span>
            <span className="kpi-value mono loot-gold">{fmtCompact(totals.gold)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Elixir Looted</span>
            <span className="kpi-value mono loot-elixir">{fmtCompact(totals.elixir)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Dark Elixir</span>
            <span className="kpi-value mono loot-dark">{fmtCompact(totals.dark)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Trophies Δ</span>
            <span
              className={`kpi-value mono ${totals.trophies > 0 ? 'accent-emerald' : totals.trophies < 0 ? 'accent-crimson' : 'muted'}`}
            >
              {totals.trophies > 0 ? `+${totals.trophies}` : totals.trophies}
            </span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Gems Spent</span>
            <span className={`kpi-value mono ${run.gemsSpent === 0 ? 'accent-emerald' : 'accent-crimson'}`}>
              {run.gemsSpent}
            </span>
          </div>
        </div>

        {/* 8 Invariants Strip (I1–I8) */}
        <section className="invariants-strip" aria-label="Durability invariants I1 through I8">
          <span className="invariants-heading">
            <ShieldCheck size={14} aria-hidden />
            Invariants
          </span>
          <div className="invariants-pills">
            {invariants.length === 0 ? (
              <span className="muted mono">Evaluating I1–I8…</span>
            ) : (
              invariants.map((inv) => (
                <span
                  key={inv.id}
                  className={`inv-pill mono ${inv.pass ? 'is-pass' : 'is-fail'}`}
                  title={`${inv.label}\nExpected: ${JSON.stringify(inv.expected)}\nActual: ${JSON.stringify(inv.actual)}`}
                >
                  {inv.pass ? <CheckCircle2 size={12} aria-hidden /> : <XCircle size={12} aria-hidden />}
                  {shortInvariantLabel(inv)}
                </span>
              ))
            )}
          </div>
        </section>

        {attentionStep && (
          <div className="attention-banner" role="alert">
            <div className="attention-banner-text">
              <AlertTriangle size={15} aria-hidden />
              <span>
                Step <strong className="mono">{attentionStep.stepKey}</strong> ({attentionStep.label}) needs operator
                confirmation: {attentionStep.lastError ?? 'ambiguous reconcile verdict'}.
              </span>
            </div>
            <div className="attention-banner-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busyAction !== null}
                onClick={() => void handleResolveStep(attentionStep.id, 'MARK_APPLIED')}
              >
                Mark Applied
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyAction !== null}
                onClick={() => void handleResolveStep(attentionStep.id, 'RETRY_SAME_KEY')}
              >
                Retry Same Key
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Main Split Stage: Live Graph (Left) + Clash Tablet Bezel (Right) */}
      <section className="run-stage">
        {/* Left Column */}
        <div className="stage-card stage-graph-card">
          <div className="stage-card-head">
            <div
              className="segmented"
              role="tablist"
              aria-label="Board view"
              onKeyDown={(e) => {
                let next: LeftTab | null = null;
                if (e.key === 'ArrowRight') {
                  next = LEFT_TABS[(LEFT_TABS.indexOf(leftTab) + 1) % LEFT_TABS.length]!;
                } else if (e.key === 'ArrowLeft') {
                  next = LEFT_TABS[(LEFT_TABS.indexOf(leftTab) + LEFT_TABS.length - 1) % LEFT_TABS.length]!;
                } else if (e.key === 'Home') {
                  next = LEFT_TABS[0]!;
                } else if (e.key === 'End') {
                  next = LEFT_TABS[LEFT_TABS.length - 1]!;
                }
                if (!next) return;
                e.preventDefault();
                setLeftTab(next);
                tabRefs.current[next]?.focus();
              }}
            >
              <button
                ref={(el) => { tabRefs.current.graph = el; }}
                type="button"
                id="run-tab-graph"
                role="tab"
                tabIndex={leftTab === 'graph' ? 0 : -1}
                aria-selected={leftTab === 'graph'}
                aria-controls="run-panel-graph"
                className={leftTab === 'graph' ? 'is-active' : ''}
                onClick={() => setLeftTab('graph')}
              >
                Live Graph
              </button>
              <button
                ref={(el) => { tabRefs.current.raids = el; }}
                type="button"
                id="run-tab-raids"
                role="tab"
                tabIndex={leftTab === 'raids' ? 0 : -1}
                aria-selected={leftTab === 'raids'}
                aria-controls="run-panel-raids"
                className={leftTab === 'raids' ? 'is-active' : ''}
                onClick={() => setLeftTab('raids')}
              >
                Raids ({detail.raids.length})
              </button>
              <button
                ref={(el) => { tabRefs.current.reports = el; }}
                type="button"
                id="run-tab-reports"
                role="tab"
                tabIndex={leftTab === 'reports' ? 0 : -1}
                aria-selected={leftTab === 'reports'}
                aria-controls="run-panel-reports"
                className={leftTab === 'reports' ? 'is-active' : ''}
                onClick={() => setLeftTab('reports')}
              >
                Recoveries ({reports.length})
              </button>
            </div>
            <span className="mono muted stage-meta">
              epoch {run.leaseEpoch} · {detail.steps.length} steps · {detail.intents.length} intents
            </span>
          </div>

          {leftTab === 'graph' && (
            <div className="run-flow-wrap" id="run-panel-graph" role="tabpanel" aria-labelledby="run-tab-graph">
              <ReactFlow
                nodes={flowData.nodes}
                edges={flowData.edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable
                onNodeClick={handleFlowNodeClick}
                fitView
                fitViewOptions={RUN_FIT_VIEW_OPTIONS}
                minZoom={0.2}
                maxZoom={1.6}
                proOptions={RUN_PRO_OPTIONS}
              >
                <Background variant={BackgroundVariant.Dots} gap={24} size={1.15} color="#2a303c" />
                <Controls showInteractive={false} />
              </ReactFlow>
            </div>
          )}

          {leftTab === 'raids' && <RaidsLedgerTable raids={detail.raids} />}

          {leftTab === 'reports' && <RecoveryReportsPanel reports={reports} />}
        </div>

        {/* Right Column — Clash Tablet Device Bezel + Vision X-Ray */}
        <TabletViewer
          selectedFrame={selectedFrame}
          activeObservation={activeObservation}
          screenTick={screenTick}
          screenOffline={screenOffline}
          xrayOn={xrayOn}
          system={system}
          onReturnToLive={() => setSelectedFrameKey(null)}
          onToggleXray={() => setXrayOn((v) => !v)}
          onScreenLoad={() => setScreenOffline(false)}
          onScreenError={() => setScreenOffline(true)}
        />
      </section>

      {/* Bottom Panel: Time Machine Frame Filmstrip + Live SSE Event Timeline */}
      <section className="run-bottom">
        <FrameFilmstrip
          capturedFrames={capturedFrames}
          selectedFrameKey={selectedFrameKey}
          onSelectFrame={setSelectedFrameKey}
        />
        <EventTimelinePanel
          filteredEvents={filteredEvents}
          eventFilter={eventFilter}
          onFilterChange={setEventFilter}
        />
      </section>
    </div>
  );
}
