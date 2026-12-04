import type { RunLens } from '../router';

export function RunPage({ runId, lens }: { runId: string; lens: RunLens; stepId: string | null }) {
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="mono">{runId}</h1>
        <p>Live Run Board, Raids ledger, and Time Machine arrive in tickets B-07 through B-09 (active lens: {lens}).</p>
      </div>
    </div>
  );
}
