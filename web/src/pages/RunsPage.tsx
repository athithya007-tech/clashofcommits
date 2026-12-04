import { useEffect, useState } from 'react';
import { api, type RunSummary } from '../api';
import { StatusMark } from '../components/StatusMark';
import { runStatusToUi } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';

export function RunsPage() {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api
      .listRuns(undefined, ac.signal)
      .then((list) => setRuns(list))
      .catch((err: unknown) => {
        if (!ac.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });
    return () => ac.abort();
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Raid Runs</h1>
        <p>Queued, active, and completed raid sessions with durability and zero-gem proof.</p>
      </div>
      {error && <p className="empty-state">{error}</p>}
      {!error && runs === null && <p className="empty-state">Loading runs…</p>}
      {runs !== null && runs.length === 0 && (
        <p className="empty-state">No runs yet. Open Build and press Lock &amp; Queue.</p>
      )}
      {runs !== null && runs.length > 0 && (
        <div className="table-wrap">
          <table className="runs-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Workflow</th>
                <th>Trigger</th>
                <th>Status</th>
                <th>Raids</th>
                <th>Recoveries</th>
                <th>Duplicates</th>
                <th>Gems</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="mono">
                    <a
                      className="run-link"
                      href={hrefFor({ name: 'run', runId: r.id, lens: 'board', stepId: null })}
                      onClick={(e) => onLinkClick(e, hrefFor({ name: 'run', runId: r.id, lens: 'board', stepId: null }))}
                    >
                      {r.id}
                    </a>
                  </td>
                  <td>
                    <span>{r.workflowName}</span>{' '}
                    <span className="mono muted">v{r.version}</span>
                  </td>
                  <td className="mono muted">{r.triggerKind}</td>
                  <td>
                    <StatusMark
                      state={runStatusToUi(r.status)}
                      label={r.status === 'PENDING' && r.queuePosition ? `Queued #${r.queuePosition}` : undefined}
                    />
                  </td>
                  <td className="mono">
                    {r.raidsCompleted}/{r.maxRaids}
                  </td>
                  <td className="mono">{r.recoveries}</td>
                  <td className="mono">{r.duplicates}</td>
                  <td className="mono">{r.gemsSpent}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
