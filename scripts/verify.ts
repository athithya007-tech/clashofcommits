/**
 * npx tsx scripts/verify.ts <orderId>
 *
 * Prints evidence for an order and exits 1 if any invariant (SPEC.md §11) is violated:
 *   - tickets ≤ 1, emails ≤ 1, sheet rows ≤ 1 for the order        (mock /evidence)
 *   - every COMPLETED step has output_json                          (engine.db)
 *   - run COMPLETED ⇒ all steps COMPLETED
 *   - STEP_COMPLETED events per node ≤ 1
 * Exit 2: no run for that order, or the mock is unreachable (nothing could be verified).
 *
 * Env: ENGINE_DB, MOCK_URL (same defaults as the engine). Reads engine.db read-only; never opens mock.db.
 */
import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultEngineDbPath } from '../server/src/db';
import { defaultMockBaseUrl } from '../server/src/handlers';

export interface VerifyReport {
  orderId: string;
  found: boolean;
  runs: { id: string; status: string; steps: { nodeId: string; status: string; attempt: number; reused: number; deduped: number; hasOutput: boolean }[] }[];
  evidence: { tickets: number; emails: number; sheetRows: number; duplicatesBlocked: number; ticketIds?: string[] } | null;
  violations: string[];
}

export async function verifyOrder(orderId: string, opts: { engineDbPath?: string; mockBaseUrl?: string } = {}): Promise<VerifyReport> {
  const db = new Database(opts.engineDbPath ?? defaultEngineDbPath(), { readonly: true, fileMustExist: true });
  const violations: string[] = [];
  const report: VerifyReport = { orderId, found: false, runs: [], evidence: null, violations };
  try {
    const runs = db.prepare(`SELECT id, status FROM workflow_runs WHERE trigger_key = ? ORDER BY created_at`).all(orderId) as {
      id: string;
      status: string;
    }[];
    report.found = runs.length > 0;
    for (const run of runs) {
      const steps = db
        .prepare(
          `SELECT node_id, status, attempt, reused_count, deduped_on_retry, output_json FROM step_executions WHERE run_id = ? ORDER BY step_index`,
        )
        .all(run.id) as { node_id: string; status: string; attempt: number; reused_count: number; deduped_on_retry: number; output_json: string | null }[];
      report.runs.push({
        id: run.id,
        status: run.status,
        steps: steps.map((s) => ({
          nodeId: s.node_id,
          status: s.status,
          attempt: s.attempt,
          reused: s.reused_count,
          deduped: s.deduped_on_retry,
          hasOutput: s.output_json !== null,
        })),
      });
      for (const s of steps) {
        if (s.status === 'COMPLETED' && s.output_json === null) violations.push(`${run.id}:${s.node_id} is COMPLETED without output_json`);
      }
      if (run.status === 'COMPLETED') {
        const notDone = steps.filter((s) => s.status !== 'COMPLETED').map((s) => `${s.node_id}=${s.status}`);
        if (notDone.length) violations.push(`run ${run.id} is COMPLETED but steps are not: ${notDone.join(', ')}`);
      }
      const dupes = db
        .prepare(
          `SELECT node_id, COUNT(*) AS n FROM execution_events WHERE run_id = ? AND event_type = 'STEP_COMPLETED' GROUP BY node_id HAVING n > 1`,
        )
        .all(run.id) as { node_id: string; n: number }[];
      for (const d of dupes) violations.push(`${run.id}:${d.node_id} has ${d.n} STEP_COMPLETED events`);
    }
  } finally {
    db.close();
  }

  const base = opts.mockBaseUrl ?? defaultMockBaseUrl();
  try {
    const res = await fetch(`${base}/evidence?orderId=${encodeURIComponent(orderId)}`, { signal: AbortSignal.timeout(3000) });
    report.evidence = (await res.json()) as VerifyReport['evidence'];
  } catch {
    report.evidence = null;
  }
  const e = report.evidence;
  if (e) {
    if (e.tickets > 1) violations.push(`order ${orderId} has ${e.tickets} tickets`);
    if (e.emails > 1) violations.push(`order ${orderId} has ${e.emails} emails`);
    if (e.sheetRows > 1) violations.push(`order ${orderId} has ${e.sheetRows} sheet rows`);
  }
  return report;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const orderId = process.argv[2];
  if (!orderId) {
    console.error('usage: npx tsx scripts/verify.ts <orderId>');
    process.exit(2);
  }
  const r = await verifyOrder(orderId).catch((err: Error) => {
    console.error(`verify: ${err.message}`);
    process.exit(2);
  });
  console.log(`order ${r.orderId}`);
  for (const run of r.runs) {
    console.log(`  run ${run.id}  ${run.status}`);
    for (const s of run.steps) {
      console.log(
        `    ${s.nodeId.padEnd(14)} ${s.status.padEnd(16)} attempt=${s.attempt} reused=${s.reused} deduped=${s.deduped} output=${s.hasOutput ? 'yes' : 'no'}`,
      );
    }
  }
  if (r.evidence) {
    const e = r.evidence;
    console.log(`  external world: tickets=${e.tickets} emails=${e.emails} sheetRows=${e.sheetRows} duplicatesBlocked=${e.duplicatesBlocked}${e.ticketIds?.length ? ` ticketIds=${e.ticketIds.join(',')}` : ''}`);
  } else {
    console.log('  external world: mock unreachable');
  }
  if (!r.found) {
    console.log('RESULT: no run found for this order');
    process.exit(2);
  }
  if (!r.evidence) {
    console.log('RESULT: could not reach the mock; external-world invariants not checked');
    process.exit(2);
  }
  if (r.violations.length) {
    console.log('RESULT: INVARIANTS VIOLATED');
    for (const v of r.violations) console.log(`  ✗ ${v}`);
    process.exit(1);
  }
  console.log('RESULT: OK — no duplicates, every invariant holds');
  process.exit(0);
}
