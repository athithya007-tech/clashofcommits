/** QuickJS Sandbox Red-Team (S1–S11) runner panel for Chaos Fault Lab. */
import { ShieldAlert } from 'lucide-react';
import type { RedteamCase, RedteamRunResponse } from '../../api';

export interface RedteamSandboxPanelProps {
  redteam: RedteamCase[];
  redteamResults: Record<string, RedteamRunResponse>;
  runningRedteam: string | null;
  onRunAll: () => void;
  onRunCase: (id: string) => void;
}

export function RedteamSandboxPanel({
  redteam,
  redteamResults,
  runningRedteam,
  onRunAll,
  onRunCase,
}: RedteamSandboxPanelProps) {
  return (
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
          onClick={onRunAll}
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
                  <span className="mono muted">
                    {res ? `${res.result.error?.class ?? res.result.verdict} · ${res.result.durationMs.toFixed(0)}ms` : c.expected}
                  </span>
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
                  onClick={() => onRunCase(c.id)}
                >
                  {runningRedteam === c.id ? '…' : 'Run'}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
