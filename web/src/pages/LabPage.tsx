/**
 * Chaos Fault Lab (/lab) — B-10 / PRD §9.6.
 * One-click process kills, game fault injections, Judge Mode launcher with live I1–I8 pass/fail checks,
 * Demo Fresh Reset, and QuickJS Red-Team S1–S11 verifier.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Flame,
  Gem,
  Gavel,
  Play,
  RotateCcw,
  ShieldAlert,
  Skull,
  Snowflake,
  TrendingDown,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  api,
  HttpApiError,
  type InvariantResult,
  type RedteamCase,
  type RedteamRunResponse,
  type RunDetail,
  type RunSummary,
  type SystemStatus,
} from '../api';
import { StatusMark } from '../components/StatusMark';
import { runStatusToUi } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';

export interface LabPageProps {
  onToast?: (tone: 'info' | 'error', text: string) => void;
  system?: SystemStatus | null;
  activeRun?: RunSummary | null;
}

interface ActionLogEntry {
  id: number;
  at: number;
  label: string;
  ok: boolean;
  detail: string;
}

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function LabPage({ onToast, system, activeRun }: LabPageProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [logs, setLogs] = useState<ActionLogEntry[]>([]);

  // Judge Mode live tracking
  const [judgeRunId, setJudgeRunId] = useState<string | null>(activeRun?.id ?? null);
  const [judgeFlagId, setJudgeFlagId] = useState<number | null>(null);
  const [judgeDetail, setJudgeDetail] = useState<RunDetail | null>(null);
  const [judgeInvariants, setJudgeInvariants] = useState<InvariantResult[]>([]);

  // QuickJS Red-team S1–S11
  const [redteam, setRedteam] = useState<RedteamCase[]>([]);
  const [redteamResults, setRedteamResults] = useState<Record<string, RedteamRunResponse>>({});
  const [runningRedteam, setRunningRedteam] = useState<string | null>(null);

  useEffect(() => {
    if (activeRun && !judgeRunId) {
      setJudgeRunId(activeRun.id);
    }
  }, [activeRun, judgeRunId]);

  useEffect(() => {
    const ac = new AbortController();
    api
      .listRedteam(ac.signal)
      .then((cases) => {
        if (!ac.signal.aborted) setRedteam(cases);
      })
      .catch(() => {
        // optional if API offline
      });
    return () => ac.abort();
  }, []);

  // Poll tracked Judge run + invariants every 2s
  useEffect(() => {
    const targetId = judgeRunId ?? activeRun?.id ?? null;
    if (!targetId) return;
    const ac = new AbortController();

    const poll = async () => {
      const [runRes, invRes] = await Promise.allSettled([
        api.getRun(targetId, ac.signal),
        api.getRunInvariants(targetId, ac.signal),
      ]);
      if (ac.signal.aborted) return;
      if (runRes.status === 'fulfilled') setJudgeDetail(runRes.value);
      if (invRes.status === 'fulfilled') setJudgeInvariants(invRes.value);
    };

    void poll();
    const timer = window.setInterval(() => {
      if (!ac.signal.aborted) void poll();
    }, 2000);
    return () => {
      ac.abort();
      window.clearInterval(timer);
    };
  }, [judgeRunId, activeRun?.id]);

  const recordLog = useCallback(
    (label: string, ok: boolean, detail: string) => {
      setLogs((prev) => [{ id: Date.now() + Math.random(), at: Date.now(), label, ok, detail }, ...prev.slice(0, 14)]);
      onToast?.(ok ? 'info' : 'error', `${label}: ${detail}`);
    },
    [onToast],
  );

  const runAction = async (key: string, label: string, fn: () => Promise<string>) => {
    setBusyKey(key);
    try {
      const detail = await fn();
      recordLog(label, true, detail);
    } catch (err) {
      const msg = err instanceof HttpApiError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
      recordLog(label, false, msg);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunJudgeMode = async (launchIfIdle: boolean) => {
    await runAction(launchIfIdle ? 'judge-launch' : 'judge-arm', 'Judge Mode', async () => {
      const armed = await api.armJudge({ raidIndex: 4 });
      setJudgeFlagId(armed.flagId);

      if (launchIfIdle && !activeRun) {
        const workflows = await api.listWorkflows();
        let targetWfId =
          workflows.find((w) => w.id === 'dead-base-farmer' || w.id === 'wf_dead-base-farmer')?.id ??
          workflows[0]?.id;
        if (!targetWfId) {
          const created = await api.createWorkflow({ name: 'Dead-Base Farmer ×10', templateId: 'dead-base-farmer' });
          targetWfId = created.id;
        }
        const queued = await api.publishAndQueue(targetWfId, { count: 1 });
        const runId = queued.runIds[0];
        if (runId) {
          setJudgeRunId(runId);
          return `Armed flag #${armed.flagId} on Raid 4 & launched ${runId} (v${queued.version})`;
        }
      }
      if (activeRun) setJudgeRunId(activeRun.id);
      return `Armed JUDGE_FULL flag #${armed.flagId} for Raid 4 deploy_pattern`;
    });
  };

  const handleRunRedteamCase = async (id: string) => {
    setRunningRedteam(id);
    try {
      const res = await api.runRedteam(id);
      setRedteamResults((prev) => ({ ...prev, [id]: res }));
      recordLog(`Red-Team ${id}`, res.pass, `${res.result.error?.class ?? res.result.verdict} (${res.result.durationMs.toFixed(0)}ms)`);
    } catch (err) {
      recordLog(`Red-Team ${id}`, false, err instanceof HttpApiError ? err.message : 'Sandbox unreachable');
    } finally {
      setRunningRedteam(null);
    }
  };

  const handleRunAllRedteam = async () => {
    setRunningRedteam('ALL');
    let passed = 0;
    let failed = 0;
    for (const c of redteam) {
      try {
        const res = await api.runRedteam(c.id);
        setRedteamResults((prev) => ({ ...prev, [c.id]: res }));
        if (res.pass) passed += 1;
        else failed += 1;
      } catch (err) {
        failed += 1;
        const msg = err instanceof HttpApiError ? err.message : 'red-team request failed';
        setRedteamResults((prev) => ({
          ...prev,
          [c.id]: {
            id: c.id,
            expected: c.expected,
            pass: false,
            workerPidBefore: system?.worker.pid ?? null,
            workerPidAfter: system?.worker.pid ?? null,
            result: {
              ok: false,
              verdict: 'no',
              reason: msg,
              logs: [],
              durationMs: 0,
              error: { class: 'SANDBOX_CRASH', message: msg },
            },
          },
        }));
      }
    }
    setRunningRedteam(null);
    recordLog(
      'Red-Team S1–S11',
      failed === 0 && passed === redteam.length,
      `${passed}/${redteam.length} attacks contained${failed > 0 ? ` (${failed} failed/unreachable)` : ' with zero worker crashes'}`,
    );
  };

  const trackedRunId = judgeRunId ?? activeRun?.id ?? null;
  const trackedHref = trackedRunId ? hrefFor({ name: 'run', runId: trackedRunId, lens: 'board', stepId: null }) : null;
  const now = Date.now();
  const netDownActive = Boolean(system?.gameChaos?.networkDownUntil && system.gameChaos.networkDownUntil > now);
  const freezeActive = Boolean(system?.gameChaos?.frozenUntil && system.gameChaos.frozenUntil > now);
  const gemTrapActive = Boolean(system?.gameChaos?.gemTrapArmed);
  const lowLootRemaining = system?.gameChaos?.lowLootRemaining ?? 0;

  return (
    <div className="page page-wide">
      <div className="page-head-row">
        <div className="page-head">
          <h1>Chaos Fault Lab</h1>
          <p>Inject real process kills, network outages, freezes, gem traps, and Judge Mode while watching zero-duplicate recovery.</p>
        </div>

        <div className="page-head-actions">
          {trackedHref && trackedRunId ? (
            <a className="btn btn-primary btn-sm" href={trackedHref} onClick={(e) => onLinkClick(e, trackedHref)}>
              Watch Active Run ({trackedRunId})
              <ArrowUpRight size={13} aria-hidden />
            </a>
          ) : (
            <a
              className="btn btn-sm"
              href={hrefFor({ name: 'build', workflowId: 'dead-base-farmer' })}
              onClick={(e) => onLinkClick(e, hrefFor({ name: 'build', workflowId: 'dead-base-farmer' }))}
            >
              Open Builder to Queue Run
              <ArrowUpRight size={13} aria-hidden />
            </a>
          )}
        </div>
      </div>

      {/* Live Process Telemetry Strip */}
      <div className="kpi-strip kpi-strip-4">
        <div className="kpi-tile">
          <span className="kpi-label">Worker Process</span>
          <span className={`kpi-value mono ${system?.worker.alive ? 'accent-emerald' : 'accent-crimson'}`}>
            {system?.worker.alive ? `PID ${system.worker.pid}` : system?.worker.held ? 'HELD' : 'DEAD'}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">API Server</span>
          <span className="kpi-value mono">
            {system ? `PID ${system.server.pid} · #${system.server.bootCount}` : '—'}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Circuit Breaker</span>
          <span
            className={`kpi-value mono ${system?.breaker?.state === 'OPEN' ? 'accent-amber' : system?.breaker?.state === 'HALF_OPEN' ? 'accent-cobalt' : 'accent-emerald'}`}
          >
            {system?.breaker?.state ?? 'CLOSED'}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Armed Engine Flags</span>
          <span className={`kpi-value mono ${(system?.engineChaos.length ?? 0) > 0 ? 'accent-crimson' : 'muted'}`}>
            {system?.engineChaos.length ?? 0}
          </span>
        </div>
      </div>

      {/* Hero Judge Mode Card */}
      <section className="judge-card">
        <div className="judge-card-head">
          <div className="judge-title-row">
            <span className="raid-node-icon accent-gold">
              <Gavel size={16} aria-hidden />
            </span>
            <div>
              <h2>Judge Mode — Full L1–L5 Chaos Proof</h2>
              <p className="muted">
                Arms <code className="mono">JUDGE_FULL</code> on Raid 4 <code className="mono">deploy_pattern</code> (kills worker + drops network 8s + kills server mid-battle), then proves all 8 invariants pass with 0 duplicates &amp; 0 gems spent.
              </p>
            </div>
          </div>

          <div className="judge-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyKey !== null}
              onClick={() => void handleRunJudgeMode(true)}
            >
              <Play size={14} aria-hidden />
              {busyKey === 'judge-launch' ? 'Launching…' : activeRun ? 'Arm Judge on Active Run' : 'Run Judge Mode'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() => void handleRunJudgeMode(false)}
            >
              Arm Flag Only
            </button>
            {trackedHref && (
              <a className="btn btn-sm" href={trackedHref} onClick={(e) => onLinkClick(e, trackedHref)}>
                Open Live Run
                <ArrowUpRight size={13} aria-hidden />
              </a>
            )}
          </div>
        </div>

        {(judgeDetail || judgeFlagId !== null) && (
          <div className="judge-live-body">
            <div className="judge-meta-row mono">
              {judgeFlagId !== null && <span className="ev-badge ev-crimson">JUDGE FLAG #{judgeFlagId} ARMED</span>}
              {judgeDetail && (
                <>
                  <StatusMark state={runStatusToUi(judgeDetail.run.status)} />
                  <span>
                    Run <strong>{judgeDetail.run.id}</strong>
                  </span>
                  <span>
                    Raids <strong>{judgeDetail.run.raidsCompleted}/{judgeDetail.run.maxRaids}</strong>
                  </span>
                  <span className="accent-amber">Recoveries: {judgeDetail.run.recoveries}</span>
                  <span className={judgeDetail.run.duplicates === 0 ? 'accent-emerald' : 'accent-crimson'}>
                    Duplicates: {judgeDetail.run.duplicates}
                  </span>
                  <span className={judgeDetail.run.gemsSpent === 0 ? 'accent-emerald' : 'accent-crimson'}>
                    Gems: {judgeDetail.run.gemsSpent}
                  </span>
                </>
              )}
            </div>

            {judgeInvariants.length > 0 && (
              <div className="invariants-pills">
                {judgeInvariants.map((inv) => (
                  <span
                    key={inv.id}
                    className={`inv-pill mono ${inv.pass ? 'is-pass' : 'is-fail'}`}
                    title={`${inv.label}\nExpected: ${JSON.stringify(inv.expected)}\nActual: ${JSON.stringify(inv.actual)}`}
                  >
                    {inv.pass ? <CheckCircle2 size={12} aria-hidden /> : <XCircle size={12} aria-hidden />}
                    {inv.id}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* One-Click Chaos Injection Cards */}
      <h2 id="chaos-controls-heading" className="sr-only">Chaos Injection Controls</h2>
      <section className="lab-grid" aria-labelledby="chaos-controls-heading">
        {/* 1. Kill Worker (SIGKILL) */}
        <article className="chaos-card">
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-crimson">
              <Skull size={15} aria-hidden />
            </span>
            <div>
              <h3>Kill Worker (SIGKILL)</h3>
              <span className="mono muted">L1/L2 crash · auto-respawn 1s</span>
            </div>
          </div>
          <p className="chaos-desc">
            Immediately terminates the worker process with SIGKILL. Supervisor respawns a new PID, lease epoch increments, and any in-flight intent reconciles via game ledger.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('kill-worker', 'Kill Worker (SIGKILL)', async () => {
                  const res = await api.killWorker();
                  return `Sent SIGKILL to worker PID ${res.pid ?? 'active'}`;
                })
              }
            >
              Kill Worker Now
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('kill-server', 'Kill Server (SIGKILL)', async () => {
                  const res = await api.killServer();
                  return `Sent SIGKILL to API server PID ${res.pid}; guardian will restart`;
                })
              }
            >
              Kill Server
            </button>
            {system?.worker.held ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyKey !== null}
                onClick={() =>
                  void runAction('start-worker', 'Start Worker', async () => {
                    const res = await api.startWorker();
                    return `Worker resumed (PID ${res.pid ?? 'starting'})`;
                  })
                }
              >
                Start
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={busyKey !== null}
                onClick={() =>
                  void runAction('stop-worker', 'Stop Worker (Hold)', async () => {
                    await api.stopWorker();
                    return 'Worker stopped and held (manual restart required)';
                  })
                }
              >
                Hold
              </button>
            )}
          </div>
        </article>

        {/* 2. Network Down (503) */}
        <article className={`chaos-card${netDownActive ? ' is-armed' : ''}`}>
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-amber">
              <WifiOff size={15} aria-hidden />
            </span>
            <div>
              <h3>Network Down (503)</h3>
              <span className="mono muted">{netDownActive ? 'ACTIVE NOW' : '8s outage · trips breaker'}</span>
            </div>
          </div>
          <p className="chaos-desc">
            Makes the game endpoint return HTTP 503 for 8 seconds. Opens the per-run circuit breaker, parks the run in WAITING(NETWORK), and proves 0 taps sent while open (I8).
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('net-down', 'Network Down (503)', async () => {
                  await api.setGameChaos({ fault: 'NETWORK_DOWN', durationMs: 8000 });
                  return 'Injected 8s HTTP 503 outage';
                })
              }
            >
              Drop Network (8s)
            </button>
          </div>
        </article>

        {/* 3. Emulator Freeze */}
        <article className={`chaos-card${freezeActive ? ' is-armed' : ''}`}>
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-cobalt">
              <Snowflake size={15} aria-hidden />
            </span>
            <div>
              <h3>Emulator Freeze</h3>
              <span className="mono muted">{freezeActive ? 'FROZEN NOW' : '20s frozen frame · dHash'}</span>
            </div>
          </div>
          <p className="chaos-desc">
            Freezes the rendered game screen for 20 seconds. Worker detects identical frame dHashes after taps and automatically executes POST /device/restart-app.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('freeze', 'Emulator Freeze', async () => {
                  await api.setGameChaos({ fault: 'EMULATOR_FREEZE', durationMs: 20000 });
                  return 'Injected 20s emulator freeze';
                })
              }
            >
              Freeze Screen (20s)
            </button>
          </div>
        </article>

        {/* 4. Gem Popup Trap */}
        <article className={`chaos-card${gemTrapActive ? ' is-armed' : ''}`}>
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-emerald">
              <Gem size={15} aria-hidden />
            </span>
            <div>
              <h3>Gem Popup Trap</h3>
              <span className="mono muted">{gemTrapActive ? 'ARMED' : 'Forces GEM_CONFIRM modal'}</span>
            </div>
          </div>
          <p className="chaos-desc">
            Pops up a 25-gem Finish Training confirmation modal. Verifies the worker refuses FORBIDDEN GEM_CONFIRM, taps GEM_CANCEL, and keeps gemsSpent strictly at 0 (I4).
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('gem-trap', 'Gem Popup Trap', async () => {
                  await api.setGameChaos({ fault: 'GEM_POPUP_TRAP' });
                  return 'Armed GEM_CONFIRM popup trap';
                })
              }
            >
              Arm Gem Trap
            </button>
          </div>
        </article>

        {/* 5. Low Loot Streak */}
        <article className={`chaos-card${lowLootRemaining > 0 ? ' is-armed' : ''}`}>
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-elixir">
              <TrendingDown size={15} aria-hidden />
            </span>
            <div>
              <h3>Low Loot Streak</h3>
              <span className="mono muted">
                {lowLootRemaining > 0 ? `${lowLootRemaining} LOW BASES LEFT` : '20 dry bases · skip cap'}
              </span>
            </div>
          </div>
          <p className="chaos-desc">
            Forces the next 20 enemy bases to spawn with low loot and empty collectors, proving the MAX_CONSECUTIVE_SKIPS guardrail safely aborts runaway next-spamming.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('low-loot', 'Low Loot Streak', async () => {
                  await api.setGameChaos({ fault: 'LOW_LOOT_STREAK', count: 20 });
                  return 'Armed 20 consecutive low-loot bases';
                })
              }
            >
              Inject 20 Dry Bases
            </button>
          </div>
        </article>

        {/* 6. Demo Fresh Reset */}
        <article className="chaos-card">
          <div className="chaos-card-head">
            <span className="raid-node-icon accent-gold">
              <RotateCcw size={15} aria-hidden />
            </span>
            <div>
              <h3>Demo Fresh Reset</h3>
              <span className="mono muted">Clean DB + frames + seed 42</span>
            </div>
          </div>
          <p className="chaos-desc">
            Wipes all runs, events, frames, and alerts, re-seeds the default Clash templates, and resets the mock game village &amp; RNG back to deterministic seed 42.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                void runAction('demo-reset', 'Demo Fresh Reset', async () => {
                  await api.resetDemo({ force: true });
                  setJudgeRunId(null);
                  setJudgeFlagId(null);
                  setJudgeDetail(null);
                  setJudgeInvariants([]);
                  return 'Demo state wiped and re-seeded cleanly (seed 42)';
                })
              }
            >
              Reset Demo Environment
            </button>
          </div>
        </article>
      </section>

      {/* Extra quick popup triggers + Clear All */}
      <section className="stage-card quick-faults-bar">
        <div className="quick-faults-left">
          <Flame size={14} className="accent-amber" aria-hidden />
          <span className="inspector-section-title">Quick Game Popups &amp; Recovery</span>
        </div>
        <div className="quick-faults-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyKey !== null}
            onClick={() =>
              void runAction('conn-lost', 'Connection Lost Popup', async () => {
                await api.setGameChaos({ fault: 'CONNECTION_LOST' });
                return 'Displayed CONNECTION_LOST overlay';
              })
            }
          >
            Connection Lost
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyKey !== null}
            onClick={() =>
              void runAction('reload-popup', 'Reload Popup', async () => {
                await api.setGameChaos({ fault: 'RELOAD_POPUP' });
                return 'Displayed RELOAD_POPUP overlay';
              })
            }
          >
            Reload Popup
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyKey !== null}
            onClick={() =>
              void runAction('battle-dc', 'Battle Disconnect', async () => {
                await api.setGameChaos({ fault: 'BATTLE_DISCONNECT' });
                return 'Armed disconnect on next battle';
              })
            }
          >
            Battle Disconnect
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busyKey !== null}
            onClick={() =>
              void runAction('clear-all', 'Clear Game Faults', async () => {
                await api.setGameChaos({ fault: 'CLEAR_ALL' });
                return 'Cleared all active game faults';
              })
            }
          >
            Clear All Faults
          </button>
        </div>
      </section>

      {/* Bottom Split: Action Feed + QuickJS Sandbox Red-Team */}
      <section className="lab-bottom-split">
        <div className="stage-card">
          <div className="stage-card-head">
            <h2>Chaos Injection Feedback</h2>
            <span className="mono muted">{logs.length} actions</span>
          </div>
          <div className="lab-log-list">
            {logs.length === 0 ? (
              <p className="empty-state">Click any chaos button above to trigger a live fault and log the server response.</p>
            ) : (
              logs.map((entry) => (
                <div key={entry.id} className={`lab-log-row${entry.ok ? '' : ' is-err'}`}>
                  <span className="mono muted">{fmtClock(entry.at)}</span>
                  <strong>{entry.label}</strong>
                  <span className="mono">{entry.detail}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="stage-card">
          <div className="stage-card-head">
            <div className="timeline-head-left">
              <ShieldAlert size={14} className="accent-elixir" aria-hidden />
              <h2>QuickJS Sandbox Red-Team (S1–S11)</h2>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={redteam.length === 0 || runningRedteam !== null}
              onClick={() => void handleRunAllRedteam()}
            >
              {runningRedteam === 'ALL' ? 'Running S1–S11…' : 'Run All 11'}
            </button>
          </div>
          <div className="redteam-list">
            {redteam.length === 0 ? (
              <p className="empty-state">Red-team suite loads when API server is reachable on :4000.</p>
            ) : (
              redteam.map((c) => {
                const res = redteamResults[c.id];
                return (
                  <div key={c.id} className="redteam-row">
                    <span className="mono redteam-id">{c.id}</span>
                    <div className="redteam-info">
                      <span className="redteam-title">{c.title}</span>
                      <span className="mono muted">{res ? `${res.result.error?.class ?? res.result.verdict} · ${res.result.durationMs.toFixed(0)}ms` : c.expected}</span>
                    </div>
                    {res && (
                      <span className={`inv-pill mono ${res.pass ? 'is-pass' : 'is-fail'}`}>
                        {res.pass ? 'PASS' : 'FAIL'}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={runningRedteam !== null}
                      onClick={() => void handleRunRedteamCase(c.id)}
                    >
                      {runningRedteam === c.id ? '…' : 'Run'}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
