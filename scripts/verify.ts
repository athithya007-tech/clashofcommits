/**
 * npm run verify [runId] (PRD.md v1.1 §7.12): computes I1–I8 for a run (default: the newest run) and prints a table.
 * Exit 0 = all pass, 1 = a check failed, 2 = nothing to verify (no run / game unreachable).
 * Reads engine.db read-only and the game's GET /admin/evidence (MOCK_URL). Never opens mock.db.
 *
 * Rewritten in A-11 when the Round-1 engine was removed; A-17 moved I1–I8 to server/src/invariants.ts, shared with
 * GET /api/runs/:id/invariants.
 */
import Database from 'better-sqlite3';
import { pathToFileURL } from 'node:url';
import type { InvariantResult } from '../shared/types';
import { defaultEngineDbPath } from '../server/src/db';
import { computeInvariants, fetchEvidence, type Evidence } from '../server/src/invariants';

export { computeInvariants, fetchEvidence, type Evidence };

export async function verifyRun(opts: { runId?: string; engineDbPath?: string; mockUrl?: string } = {}): Promise<{ runId: string | null; results: InvariantResult[]; code: 0 | 1 | 2; error?: string }> {
  const db = new Database(opts.engineDbPath ?? defaultEngineDbPath(), { readonly: true, fileMustExist: true });
  try {
    const runId = opts.runId ?? (db.prepare(`SELECT id FROM workflow_runs ORDER BY created_at DESC LIMIT 1`).pluck().get() as string | undefined) ?? null;
    if (!runId) return { runId: null, results: [], code: 2, error: 'no run to verify' };
    let ev: Evidence;
    try {
      ev = await fetchEvidence(opts.mockUrl ?? process.env.MOCK_URL ?? 'http://127.0.0.1:4010');
    } catch (e) {
      return { runId, results: [], code: 2, error: `game unreachable: ${(e as Error).message}` };
    }
    const results = computeInvariants(db, runId, ev);
    return { runId, results, code: results.every((r) => r.pass) ? 0 : 1 };
  } finally {
    db.close();
  }
}

export function formatTable(results: InvariantResult[]): string {
  return results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(24)} ${r.label}${r.pass ? '' : `  expected=${JSON.stringify(r.expected)} actual=${JSON.stringify(r.actual)}`}`).join('\n');
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  verifyRun({ ...(process.argv[2] ? { runId: process.argv[2] } : {}) }).then((r) => {
    if (r.error) console.error(`verify: ${r.error}`);
    else console.log(`run ${r.runId}\n${formatTable(r.results)}\n${r.results.filter((x) => x.pass).length}/${r.results.length} pass`);
    process.exitCode = r.code;
  }, (e: unknown) => {
    console.error(`verify: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  });
}
