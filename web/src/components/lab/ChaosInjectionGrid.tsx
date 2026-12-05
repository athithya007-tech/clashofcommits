/** One-click chaos injection cards & quick popup triggers for Chaos Fault Lab. */
import { Flame, Gem, RotateCcw, Skull, Snowflake, TrendingDown, WifiOff } from 'lucide-react';
import { api, type SystemStatus } from '../../api';

export interface ChaosInjectionGridProps {
  system?: SystemStatus | null;
  busyKey: string | null;
  runAction: (key: string, label: string, fn: () => Promise<string>) => void;
  onResetJudgeState: () => void;
}

export function ChaosInjectionGrid({
  system,
  busyKey,
  runAction,
  onResetJudgeState,
}: ChaosInjectionGridProps) {
  const now = Date.now();
  const netDownActive = Boolean(system?.gameChaos?.networkDownUntil && system.gameChaos.networkDownUntil > now);
  const freezeActive = Boolean(system?.gameChaos?.frozenUntil && system.gameChaos.frozenUntil > now);
  const gemTrapActive = Boolean(system?.gameChaos?.gemTrapArmed);
  const lowLootRemaining = system?.gameChaos?.lowLootRemaining ?? 0;

  return (
    <>
      <h2 id="chaos-controls-heading" className="sr-only">
        Chaos Injection Controls
      </h2>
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
            Immediately terminates the worker process with SIGKILL. Supervisor respawns a new PID, lease epoch
            increments, and any in-flight intent reconciles via game ledger.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('kill-worker', 'Kill Worker (SIGKILL)', async () => {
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
                runAction('kill-server', 'Kill Server (SIGKILL)', async () => {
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
                  runAction('start-worker', 'Start Worker', async () => {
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
                  runAction('stop-worker', 'Stop Worker (Hold)', async () => {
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
            Makes the game endpoint return HTTP 503 for 8 seconds. Opens the per-run circuit breaker, parks the run in
            WAITING(NETWORK), and proves 0 taps sent while open (I8).
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('net-down', 'Network Down (503)', async () => {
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
            Freezes the rendered game screen for 20 seconds. Worker detects identical frame dHashes after taps and
            automatically executes POST /device/restart-app.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('freeze', 'Emulator Freeze', async () => {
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
            Pops up a 25-gem Finish Training confirmation modal. Verifies the worker refuses FORBIDDEN GEM_CONFIRM, taps
            GEM_CANCEL, and keeps gemsSpent strictly at 0 (I4).
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('gem-trap', 'Gem Popup Trap', async () => {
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
            Forces the next 20 enemy bases to spawn with low loot and empty collectors, proving the
            MAX_CONSECUTIVE_SKIPS guardrail safely aborts runaway next-spamming.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('low-loot', 'Low Loot Streak', async () => {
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
            Wipes all runs, events, frames, and alerts, re-seeds the default Clash templates, and resets the mock game
            village &amp; RNG back to deterministic seed 42.
          </p>
          <div className="chaos-card-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyKey !== null}
              onClick={() =>
                runAction('demo-reset', 'Demo Fresh Reset', async () => {
                  await api.resetDemo({ force: true });
                  onResetJudgeState();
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
              runAction('conn-lost', 'Connection Lost Popup', async () => {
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
              runAction('reload-popup', 'Reload Popup', async () => {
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
              runAction('battle-dc', 'Battle Disconnect', async () => {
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
              runAction('clear-all', 'Clear Game Faults', async () => {
                await api.setGameChaos({ fault: 'CLEAR_ALL' });
                return 'Cleared all active game faults';
              })
            }
          >
            Clear All Faults
          </button>
        </div>
      </section>
    </>
  );
}
