/**
 * Clash Tactical War-Room Top Status Bar (PRD §9.2 + B-05).
 * Displays live engine/worker health, server boot count, mock game status, breaker state,
 * active run badge, pace indicator, and armed faults count. Driven strictly by server data.
 */
import type { RunSummary, SystemStatus } from '../api';
import { runStatusToUi } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';
import { StatusMark } from './StatusMark';

export interface StatusBarProps {
  system: SystemStatus | null;
  apiDown: boolean;
  activeRun: RunSummary | null;
}

function countArmedFaults(system: SystemStatus): number {
  let count = system.engineChaos.length;
  const gc = system.gameChaos;
  if (gc) {
    const now = Date.now();
    if (gc.networkDownUntil !== null && gc.networkDownUntil > now) count += 1;
    if (gc.frozenUntil !== null && gc.frozenUntil > now) count += 1;
    if (gc.lowLootRemaining > 0) count += 1;
    if (gc.gemTrapArmed) count += 1;
    if (gc.battleDisconnectArmed) count += 1;
  }
  return count;
}

export function StatusBar({ system, apiDown, activeRun }: StatusBarProps) {
  if (apiDown) {
    return (
      <div className="statusbar tone-down" role="status" aria-live="polite">
        <span className="sb-alert">
          <span aria-hidden>✕</span>
          <span>API unreachable: showing last known state</span>
        </span>
        {activeRun && (
          <a
            className="sb-run-badge mono"
            href={hrefFor({ name: 'run', runId: activeRun.id, lens: 'board', stepId: null })}
            onClick={(e) => onLinkClick(e, hrefFor({ name: 'run', runId: activeRun.id, lens: 'board', stepId: null }))}
          >
            <StatusMark state={runStatusToUi(activeRun.status)} label={`Raid ${activeRun.raidIndex}/${activeRun.maxRaids}`} />
            <span className="muted">{activeRun.id}</span>
          </a>
        )}
      </div>
    );
  }

  if (!system) {
    return (
      <div className="statusbar" role="status" aria-live="polite">
        <span className="sb-item muted">
          <span aria-hidden>○</span>
          <span>Connecting to RaidLedger Engine (:4000)…</span>
        </span>
      </div>
    );
  }

  const workerAlive = system.worker.alive;
  const hb =
    system.worker.heartbeatAgoMs !== null ? `${(system.worker.heartbeatAgoMs / 1000).toFixed(1)}s` : '—';
  const breakerState = system.breaker?.state ?? 'CLOSED';
  const armed = countArmedFaults(system);
  const toneClass = !workerAlive ? 'tone-dead' : breakerState === 'OPEN' ? 'tone-warn' : 'tone-online';

  return (
    <div className={`statusbar ${toneClass}`} role="status" aria-live="polite">
      <div className="sb-group">
        {workerAlive ? (
          <span className="sb-item">
            <span className="sb-dot is-online" aria-hidden />
            <strong className="sb-label">Worker</strong>
            <span className="mono sb-val">
              PID {system.worker.pid ?? '—'} · ♥ {hb}
            </span>
          </span>
        ) : (
          <span className="sb-alert">
            <span aria-hidden>✕</span>
            <span>Worker stopped: runs paused until it restarts</span>
          </span>
        )}

        <span className="sb-sep" aria-hidden>│</span>

        <span className="sb-item">
          <span className="sb-label">Server</span>
          <span className="mono sb-val">
            PID {system.server.pid} · boot #{system.server.bootCount}
          </span>
        </span>

        <span className="sb-sep" aria-hidden>│</span>

        <span className={`sb-item ${system.game.reachable ? 'sb-ok' : 'sb-err'}`}>
          <span aria-hidden>{system.game.reachable ? '●' : '✕'}</span>
          <span>Game {system.game.reachable ? 'online' : 'offline'}</span>
        </span>

        <span className="sb-sep" aria-hidden>│</span>

        <span className={`sb-item mono sb-breaker-${breakerState.toLowerCase()}`}>
          Breaker {breakerState}
        </span>

        <span className="sb-sep" aria-hidden>│</span>

        <span className="sb-pace mono" title="Game timer pace">
          PACE: fast
        </span>
      </div>

      <div className="sb-right">
        {activeRun && (
          <a
            className="sb-run-badge"
            href={hrefFor({ name: 'run', runId: activeRun.id, lens: 'board', stepId: null })}
            onClick={(e) => onLinkClick(e, hrefFor({ name: 'run', runId: activeRun.id, lens: 'board', stepId: null }))}
          >
            <StatusMark state={runStatusToUi(activeRun.status)} label={`Raid ${activeRun.raidIndex}/${activeRun.maxRaids}`} />
            <span className="mono muted">{activeRun.workflowName}</span>
          </a>
        )}

        <a
          className={`sb-faults mono${armed > 0 ? ' is-armed' : ''}`}
          href={hrefFor({ name: 'lab' })}
          onClick={(e) => onLinkClick(e, hrefFor({ name: 'lab' }))}
        >
          {armed === 0 ? '0 faults' : `${armed} ${armed === 1 ? 'fault' : 'faults'} armed`}
        </a>
      </div>
    </div>
  );
}
