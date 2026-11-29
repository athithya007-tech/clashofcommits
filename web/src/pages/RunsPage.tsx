import type { RunStatus, RunSummary } from '../api';
import { clock, type Signal } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';
import { StatusMark } from '../components/StatusMark';

const SIG: Record<RunStatus, Signal> = { PENDING: 'pending', RUNNING: 'running', COMPLETED: 'done', FAILED: 'failed', NEEDS_ATTENTION: 'attention' };
const WORD: Record<RunStatus, string> = { PENDING: 'Queued', RUNNING: 'Running', COMPLETED: 'Completed', FAILED: 'Failed', NEEDS_ATTENTION: 'Needs your decision' };

/** Every run, newest first. The list API returns order, status, run id and created time — that is all shown. */
export function RunsPage({ runs, loading }: { runs: RunSummary[]; loading: boolean }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Runs</h1>
        <p>Every order this workflow has received, newest first. Open one to read its ledger.</p>
      </header>
      {loading ? (
        <p className="empty">Loading runs…</p>
      ) : runs.length === 0 ? (
        <p className="empty">No runs yet. Use Run order to send the example order, then try to break it in Fault Lab.</p>
      ) : (
        <table className="runs-table">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
              <th scope="col">Run id</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const href = hrefFor({ name: 'run', runId: r.id });
              return (
                <tr key={r.id}>
                  <td>
                    <a className="mono run-link" href={href} onClick={(e) => onLinkClick(e, href)}>
                      {r.triggerKey}
                    </a>
                  </td>
                  <td>
                    <StatusMark signal={SIG[r.status]} word={WORD[r.status]} />
                  </td>
                  <td className="mono">{clock(r.createdAt)}</td>
                  <td className="mono muted">{r.id}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
