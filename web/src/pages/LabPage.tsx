/**
 * Chaos Fault Lab (/lab) — B-10 / PRD §9.6.
 * One-click process kills, game fault injections, Judge Mode launcher with live I1–I8 pass/fail checks,
 * Demo Fresh Reset, and QuickJS Red-Team S1–S11 verifier.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { noteExpectedError } from '../../../shared/errors';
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
import { ChaosInjectionGrid } from '../components/lab/ChaosInjectionGrid';
import { JudgeModeCard } from '../components/lab/JudgeModeCard';
import { RedteamSandboxPanel } from '../components/lab/RedteamSandboxPanel';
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

  const [judgeRunId, setJudgeRunId] = useState<string | null>(activeRun?.id ?? null);
  const [judgeFlagId, setJudgeFlagId] = useState<number | null>(null);
  const [judgeDetail, setJudgeDetail] = useState<RunDetail | null>(null);
  const [judgeInvariants, setJudgeInvariants] = useState<InvariantResult[]>([]);

  const [redteam, setRedteam] = useState<RedteamCase[]>([]);
  const [redteamResults, setRedteamResults] = useState<Record<string, RedteamRunResponse>>({});
  const [runningRedteam, setRunningRedteam] = useState<string | null>(null);

  useEffect(() => {
    if (activeRun && !judgeRunId) setJudgeRunId(activeRun.id);
  }, [activeRun, judgeRunId]);

  useEffect(() => {
    const ac = new AbortController();
    api
      .listRedteam(ac.signal)
      .then((cases) => {
        if (!ac.signal.aborted) setRedteam(cases);
      })
      .catch((err) => {
        noteExpectedError('lab:list-redteam', err);
      });
    return () => ac.abort();
  }, []);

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

  const runAction = (key: string, label: string, fn: () => Promise<string>) => {
    void (async () => {
      setBusyKey(key);
      try {
        const detail = await fn();
        recordLog(label, true, detail);
      } catch (err) {
        const msg =
          err instanceof HttpApiError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
        recordLog(label, false, msg);
      } finally {
        setBusyKey(null);
      }
    })();
  };

  const handleRunJudgeMode = (launchIfIdle: boolean) => {
    runAction(launchIfIdle ? 'judge-launch' : 'judge-arm', 'Judge Mode', async () => {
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
      recordLog(
        `Red-Team ${id}`,
        res.pass,
        `${res.result.error?.class ?? res.result.verdict} (${res.result.durationMs.toFixed(0)}ms)`,
      );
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

  return (
    <div className="page page-wide">
      <div className="page-head-row">
        <div className="page-head">
          <h1>Chaos Fault Lab</h1>
          <p>
            Inject real process kills, network outages, freezes, gem traps, and Judge Mode while watching zero-duplicate
            recovery.
          </p>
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

      <JudgeModeCard
        activeRun={activeRun}
        busyKey={busyKey}
        trackedHref={trackedHref}
        judgeFlagId={judgeFlagId}
        judgeDetail={judgeDetail}
        judgeInvariants={judgeInvariants}
        onRunJudgeMode={handleRunJudgeMode}
      />

      <ChaosInjectionGrid
        system={system}
        busyKey={busyKey}
        runAction={runAction}
        onResetJudgeState={() => {
          setJudgeRunId(null);
          setJudgeFlagId(null);
          setJudgeDetail(null);
          setJudgeInvariants([]);
        }}
      />

      <section className="lab-bottom-split">
        <div className="stage-card">
          <div className="stage-card-head">
            <h2>Chaos Injection Feedback</h2>
            <span className="mono muted">{logs.length} actions</span>
          </div>
          <div className="lab-log-list">
            {logs.length === 0 ? (
              <p className="empty-state">
                Click any chaos button above to trigger a live fault and log the server response.
              </p>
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

        <RedteamSandboxPanel
          redteam={redteam}
          redteamResults={redteamResults}
          runningRedteam={runningRedteam}
          onRunAll={() => void handleRunAllRedteam()}
          onRunCase={(id) => void handleRunRedteamCase(id)}
        />
      </section>
    </div>
  );
}
