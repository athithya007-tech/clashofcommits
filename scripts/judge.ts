/**
 * npm run judge (PRD.md v1.1 §9.9): the Judge Mode scenario, headless.
 *
 *   1. demo:fresh-equivalent reset through the API (POST /api/demo/reset {force:true}).
 *   2. Queue template T1 (POST /api/workflows {templateId} → publish-and-queue).
 *   3. Arm the judge flag (POST /api/judge {raidIndex: 4}).
 *   4. Wait for the run to finish (timeout 180 s); the server is SIGKILLed mid-run and the guardian restarts it.
 *   5. Run verify (I1–I8); the exit code is the result.
 *
 * Uses the stack at API_PORT/MOCK_URL if it is up (`npm run demo` in another window); otherwise starts
 * scripts/guardian.ts itself and stops it afterwards. Also prints the survival checklist (L1–L5 proofs) from events.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateMockUrl } from '../shared/url';
import { noteExpectedError } from '../shared/errors';
import { formatTable, verifyRun } from './verify';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TERMINAL = ['COMPLETED', 'FAILED', 'NEEDS_ATTENTION', 'ABORTED_GUARDRAIL', 'CANCELLED'];

export interface JudgeOptions {
  apiUrl?: string;
  mockUrl?: string;
  dataDir?: string;
  raidIndex?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export interface JudgeCheck { id: string; label: string; pass: boolean }
export interface JudgeResult { code: 0 | 1 | 2; runId: string | null; status: string | null; checks: JudgeCheck[]; error?: string }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Ev { id: number; type: string; payload: unknown; raidIndex: number | null; epoch: number | null }

async function api<T>(base: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    signal: AbortSignal.timeout(5000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function reachable(apiUrl: string): Promise<boolean> {
  try {
    await api(apiUrl, 'GET', '/api/system');
    return true;
  } catch (err) {
    noteExpectedError('judge:reachable', err);
    return false;
  }
}

/** Survival proofs visible in the event log (§3.3, §9.9). */
function survivalChecklist(events: Ev[], bootsBefore: number, bootsAfter: number, raidIndex: number): JudgeCheck[] {
  const has = (t: string, p?: (e: Ev) => boolean) => events.some((e) => e.type === t && (!p || p(e)));
  const reused = events.find((e) => e.type === 'RAIDS_REUSED')?.payload as { completedRaids?: number[] } | undefined;
  const opened = events.findIndex((e) => e.type === 'BREAKER_OPENED');
  const closed = events.findIndex((e, i) => i > opened && e.type === 'BREAKER_CLOSED');
  const tapsOffline = opened >= 0 ? events.slice(opened, closed < 0 ? undefined : closed).filter((e) => e.type === 'TAP_SENT').length : -1;
  return [
    { id: 'CHAOS', label: `JUDGE_FULL fired at raid ${raidIndex} deploy`, pass: has('CHAOS_TRIGGERED', (e) => (e.payload as { effect?: string }).effect === 'JUDGE_FULL') },
    { id: 'L2_SERVER', label: 'server restarted (boot count +1)', pass: bootsAfter > bootsBefore },
    { id: 'L1_RECLAIM', label: 'new worker reclaimed the lease at epoch+1', pass: has('LEASE_RECLAIMED') },
    { id: 'REUSE', label: `raids 1..${raidIndex - 1} reused, not re-run`, pass: JSON.stringify(reused?.completedRaids) === JSON.stringify(Array.from({ length: raidIndex - 1 }, (_, i) => i + 1)) },
    { id: 'L4_BREAKER', label: 'breaker OPEN → CLOSED with 0 taps while offline', pass: opened >= 0 && closed > opened && tapsOffline === 0 },
    { id: 'L5_POPUP', label: 'CONNECTION_LOST popup handled by the FSM', pass: has('SCREEN_RECOVERY') },
    { id: 'RECONCILE', label: 'deploy intent reconciled APPLIED from the LEDGER (no re-deploy)', pass: has('INTENT_RECONCILED', (e) => {
      const p = e.payload as { verdict?: string; source?: string };
      return p.verdict === 'APPLIED' && p.source === 'LEDGER';
    }) },
  ];
}

export async function runJudge(opts: JudgeOptions = {}): Promise<JudgeResult> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const apiUrl = opts.apiUrl ?? `http://127.0.0.1:${process.env.API_PORT ?? 4000}`;
  const mockUrl = validateMockUrl(opts.mockUrl ?? process.env.MOCK_URL ?? `http://127.0.0.1:${process.env.MOCK_PORT ?? 4010}`);
  const dataDir = opts.dataDir ?? (process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(ROOT, 'data'));
  const raidIndex = opts.raidIndex ?? 4;
  const timeoutMs = opts.timeoutMs ?? 180_000;

  let guardian: ChildProcess | null = null;
  // A caller that names its stack owns it: wait for that stack, never start a second one on the default ports.
  if (!(await reachable(apiUrl))) {
    if (opts.apiUrl === undefined) {
      log(`judge: no stack at ${apiUrl}; starting scripts/guardian.ts`);
      // POSIX: lead a process group so stopGuardian() can take down the guardian and everything it spawned.
      guardian = spawn(process.execPath, ['--import', 'tsx', resolve(ROOT, 'scripts', 'guardian.ts')], {
        cwd: ROOT, stdio: 'inherit', env: process.env, windowsHide: true, shell: false, detached: process.platform !== 'win32',
      });
    }
    const t0 = Date.now();
    while (!(await reachable(apiUrl))) {
      if (Date.now() - t0 > 30_000) return { code: 2, runId: null, status: null, checks: [], error: 'stack did not come up' };
      await sleep(250);
    }
  }
  try {
    log('judge: 1/5 reset');
    await api(apiUrl, 'POST', '/api/demo/reset', { force: true });
    const boots0 = (await api<{ server: { bootCount: number } }>(apiUrl, 'GET', '/api/system')).server.bootCount;

    log('judge: 2/5 queue T1');
    const wf = await api<{ id: string }>(apiUrl, 'POST', '/api/workflows', { name: 'Judge Mode', templateId: 'dead-base-farmer' });
    const q = await api<{ runIds: string[] }>(apiUrl, 'POST', `/api/workflows/${wf.id}/publish-and-queue`, { count: 1 });
    const runId = q.runIds[0]!;

    log(`judge: 3/5 arm JUDGE_FULL at raid ${raidIndex} (run ${runId})`);
    await api(apiUrl, 'POST', '/api/judge', { raidIndex });

    log('judge: 4/5 waiting for the run (the server will be killed and restarted)');
    const t0 = Date.now();
    let status: string | null = null;
    while (Date.now() - t0 < timeoutMs) {
      try {
        status = (await api<{ run: { status: string } }>(apiUrl, 'GET', `/api/runs/${runId}`)).run.status;
        if (TERMINAL.includes(status)) break;
      } catch (err) {
        /* the server is down during the scenario; keep polling */
        noteExpectedError('judge:poll-run', err);
      }
      await sleep(500);
    }
    if (!status || !TERMINAL.includes(status)) return { code: 1, runId, status, checks: [], error: `run not finished after ${timeoutMs} ms` };

    const events = await api<Ev[]>(apiUrl, 'GET', `/api/runs/${runId}/events?after=0&limit=100000`);
    const boots1 = (await api<{ server: { bootCount: number } }>(apiUrl, 'GET', '/api/system')).server.bootCount;
    const checks = survivalChecklist(events, boots0, boots1, raidIndex);
    for (const c of checks) log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.id.padEnd(11)} ${c.label}`);

    log('judge: 5/5 verify');
    const v = await verifyRun({ runId, engineDbPath: resolve(dataDir, 'engine.db'), mockUrl });
    if (v.error) log(`verify: ${v.error}`);
    else log(`${formatTable(v.results)}\n${v.results.filter((r) => r.pass).length}/${v.results.length} invariants pass`);
    const code = status === 'COMPLETED' ? v.code : 1;
    log(`judge: run ${status}; exit ${code}`);
    return { code, runId, status, checks };
  } finally {
    if (guardian) stopGuardian(guardian, ownDataDir());
  }
}

/** Data directory of a guardian this process spawned: it inherits this process's environment. */
function ownDataDir(): string {
  return process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(ROOT, 'data');
}

/** Ctrl+C equivalent: the guardian's own children are killed too (a SIGKILLed guardian would orphan them). */
function stopGuardian(g: ChildProcess, dataDir: string): void {
  const file = resolve(dataDir, 'guardian.json');
  const st = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { server?: { pid: number | null }; game?: { pid: number | null } }) : {};
  const group = process.platform !== 'win32' && g.pid ? [-g.pid] : [];
  for (const pid of [...group, g.pid, st.server?.pid, st.game?.pid]) {
    if (!pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {
      /* gone */
      noteExpectedError('judge:stop-guardian', err);
    }
  }
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  runJudge().then((r) => {
    if (r.error) console.error(`judge: ${r.error}`);
    process.exit(r.code);
  }, (e: unknown) => {
    console.error(`judge: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  });
}
