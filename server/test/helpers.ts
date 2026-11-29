/**
 * Test harness: REAL processes, REAL temp SQLite files. No DB mocking.
 *   - mock external services: separate child process with its own temp mock.db
 *   - worker(s): separate child processes spawned by the real supervisor (or extra ones for T12)
 *   - API: the real Express app, in this process, on an ephemeral port
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, listen } from '../src/api';
import { DEFAULT_WORKFLOW_ID, openEngineDb, seedDefaultWorkflow, type DB } from '../src/db';
import { createSupervisor, WORKER_SCRIPT, type Supervisor } from '../src/supervisor';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOCK_SCRIPT = join(REPO_ROOT, 'mock', 'src', 'server.ts');

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => T | Promise<T>, timeoutMs = 15_000, intervalMs = 50): Promise<NonNullable<T>> {
  const t0 = Date.now();
  let lastErr: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - t0 > timeoutMs) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}${lastErr ? ` (last error: ${(lastErr as Error).message})` : ''}`);
    }
    await sleep(intervalMs);
  }
}

/** Engine timing for tests (SPEC §6: tests use LEASE_TTL_MS=1500). */
export const TEST_ENGINE_ENV = {
  LEASE_TTL_MS: '1500',
  HEARTBEAT_MS: '400',
  POLL_MS: '100',
  HTTP_TIMEOUT_MS: '3000',
  BACKOFF_CAP_MS: '8000',
};

export interface ApiResult<T = any> {
  status: number;
  body: T;
}

export interface TestEnv {
  dir: string;
  engineDbPath: string;
  mockUrl: string;
  apiUrl: string;
  /** Separate read/write connection to the same engine.db (WAL), for assertions. */
  db: DB;
  supervisor: Supervisor;
  workerEnv: NodeJS.ProcessEnv;
  workerLogs: string[];
  api<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<ApiResult<T>>;
  /** Start the supervised worker and wait until its heartbeat is fresh. */
  startWorker(): Promise<number>;
  /** SIGKILL the supervised worker via the API and wait for the process to exit. */
  killWorker(): Promise<number>;
  /** Wait for the supervised worker process to exit on its own (e.g. a chaos self-SIGKILL). */
  waitWorkerExit(): Promise<void>;
  /** An extra, unsupervised worker process (T12). */
  spawnExtraWorker(): ChildProcess;
  close(): Promise<void>;
}

function drain(child: ChildProcess, sink: string[]): void {
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8');
    stream?.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) if (line.trim()) sink.push(line);
    });
  }
}

async function startMock(dir: string, slowMs: number): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn(process.execPath, ['--import', 'tsx', MOCK_SCRIPT], {
    cwd: REPO_ROOT,
    env: { ...process.env, MOCK_DB: join(dir, 'mock.db'), MOCK_PORT: '0', MOCK_SLOW_MS: String(slowMs) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const lines: string[] = [];
  drain(proc, lines);
  const port = await waitFor('mock to listen', () => {
    for (const l of lines) {
      try {
        const j = JSON.parse(l) as { svc?: string; port?: number };
        if (j.svc === 'mock' && j.port) return j.port;
      } catch {}
    }
    if (proc.exitCode !== null) throw new Error(`mock exited: ${lines.join('\n')}`);
    return 0;
  });
  return { proc, url: `http://127.0.0.1:${port}` };
}

export async function startEnv(opts: { workerEnv?: Record<string, string>; mockSlowMs?: number; autoStartWorker?: boolean } = {}): Promise<TestEnv> {
  const dir = mkdtempSync(join(tmpdir(), 'stepledger-it-'));
  const engineDbPath = join(dir, 'engine.db');
  const db = openEngineDb(engineDbPath);
  seedDefaultWorkflow(db);

  const mock = await startMock(dir, opts.mockSlowMs ?? 5000);
  const workerEnv: NodeJS.ProcessEnv = { ENGINE_DB: engineDbPath, MOCK_URL: mock.url, ...TEST_ENGINE_ENV, ...opts.workerEnv };
  const workerLogs: string[] = [];
  const supervisor = createSupervisor({ db, env: workerEnv, stdio: 'pipe', log: (m) => workerLogs.push(`[supervisor] ${m}`) });
  const extraWorkers: ChildProcess[] = [];

  const app = createApi({ db, supervisor, mockBaseUrl: mock.url });
  const { server, port } = await listen(app, 0);
  const apiUrl = `http://127.0.0.1:${port}`;

  const api: TestEnv['api'] = async (method, path, body) => {
    const res = await fetch(apiUrl + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const env: TestEnv = {
    dir,
    engineDbPath,
    mockUrl: mock.url,
    apiUrl,
    db,
    supervisor,
    workerEnv,
    workerLogs,
    api,
    async startWorker() {
      const r = await api<{ pid: number }>('POST', '/api/worker/start');
      if (r.status !== 200) throw new Error(`start worker failed: ${r.status} ${JSON.stringify(r.body)}`);
      const c = supervisor.child!;
      drain(c, workerLogs);
      await waitFor('worker heartbeat', async () => (await api('GET', '/api/worker/status')).body.alive === true);
      return r.body.pid;
    },
    async killWorker() {
      const c = supervisor.child!;
      const exited = new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once('exit', () => r())));
      const r = await api<{ killedPid: number }>('POST', '/api/worker/kill');
      if (r.status !== 202) throw new Error(`kill worker failed: ${r.status} ${JSON.stringify(r.body)}`);
      await exited;
      return r.body.killedPid;
    },
    async waitWorkerExit() {
      const c = supervisor.child;
      if (!c) return;
      await waitFor('worker process exit', () => c.exitCode !== null || c.signalCode !== null, 15_000);
    },
    spawnExtraWorker() {
      const c = spawn(process.execPath, ['--import', 'tsx', WORKER_SCRIPT], {
        cwd: REPO_ROOT,
        env: { ...process.env, ...workerEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      drain(c, workerLogs);
      extraWorkers.push(c);
      return c;
    },
    async close() {
      supervisor.killWorker();
      for (const w of extraWorkers) if (w.exitCode === null) w.kill('SIGKILL');
      mock.proc.kill('SIGKILL');
      await new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      });
      // Bounded wait: a child that never reports 'exit' must fail loudly, not hang the whole suite.
      const procs = [supervisor.child, mock.proc, ...extraWorkers].filter((p): p is ChildProcess => p !== null);
      const exited = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null;
      await Promise.all(
        procs.map((p) =>
          exited(p)
            ? null
            : Promise.race([new Promise((r) => p.once('exit', r)), sleep(5000)]).then(() => {
                if (!exited(p)) {
                  p.kill('SIGKILL');
                  console.warn(`[helpers] pid ${p.pid} did not exit within 5s of SIGKILL; killed again`);
                }
              }),
        ),
      );
      db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };

  if (opts.autoStartWorker !== false) await env.startWorker();
  return env;
}

// ---------------------------------------------------------------------------
// Assertion helpers
// ---------------------------------------------------------------------------

export const ORDER = (orderId: string) => ({ orderId, buyerEmail: 'ananya@example.com', eventName: 'Clash of Commits' });

export async function createRun(env: TestEnv, orderId: string): Promise<string> {
  const r = await env.api<{ runId: string; deduplicated: boolean }>('POST', '/api/runs', {
    workflowId: DEFAULT_WORKFLOW_ID,
    triggerKey: orderId,
    input: ORDER(orderId),
  });
  if (r.status !== 201) throw new Error(`create run failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.runId;
}

export async function runView(env: TestEnv, runId: string) {
  return (await env.api('GET', `/api/runs/${runId}`)).body as import('../../shared/types').GetRunResponse;
}

export async function waitRunStatus(env: TestEnv, runId: string, status: string, timeoutMs = 15_000) {
  return waitFor(`run ${runId} → ${status}`, async () => {
    const v = await runView(env, runId);
    return v.run.status === status ? v : null;
  }, timeoutMs);
}

export async function waitStep(env: TestEnv, runId: string, nodeId: string, pred: (s: import('../../shared/types').StepView) => boolean, what: string) {
  return waitFor(`${nodeId} ${what}`, async () => {
    const v = await runView(env, runId);
    return v.steps.find((s) => s.nodeId === nodeId && pred(s)) ?? null;
  });
}

export async function waitEvent(env: TestEnv, runId: string, type: string, nodeId?: string) {
  return waitFor(`event ${type}${nodeId ? ` on ${nodeId}` : ''}`, async () => {
    const v = await runView(env, runId);
    return v.events.find((e) => e.eventType === type && (nodeId === undefined || e.nodeId === nodeId)) ?? null;
  });
}

export async function evidence(env: TestEnv, orderId: string) {
  return (await env.api('GET', `/api/external-world?orderId=${encodeURIComponent(orderId)}`)).body as {
    tickets: number;
    emails: number;
    sheetRows: number;
    requests: { created: number; replayed: number; rejected: number };
    duplicatesBlocked: number;
    ticketIds: string[];
    recent: { service: string; outcome: string; idempotencyKey: string | null }[];
  };
}

export async function setFault(env: TestEnv, service: 'tickets' | 'email' | 'sheet', mode: string) {
  const r = await env.api('POST', '/api/chaos/service', { service, mode });
  if (r.status !== 200) throw new Error(`set fault failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Edit one node's config in the default workflow via PUT (new runs snapshot it). */
export async function patchNodeConfig(env: TestEnv, nodeId: string, patch: Record<string, unknown>) {
  const wf = (await env.api('GET', `/api/workflows/${DEFAULT_WORKFLOW_ID}`)).body.workflow;
  const def = structuredClone(wf.definition);
  const node = def.nodes.find((n: { id: string }) => n.id === nodeId);
  Object.assign(node.config, patch);
  const r = await env.api('PUT', `/api/workflows/${DEFAULT_WORKFLOW_ID}`, { definition: def });
  if (r.status !== 200) throw new Error(`PUT workflow failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.workflow;
}

/** Run scripts/verify.ts as a real child process against this env. */
export function runVerifyScript(env: TestEnv, orderId: string): Promise<{ code: number | null; output: string }> {
  return new Promise((ok) => {
    const c = spawn(process.execPath, ['--import', 'tsx', join(REPO_ROOT, 'scripts', 'verify.ts'), orderId], {
      cwd: REPO_ROOT,
      env: { ...process.env, ENGINE_DB: env.engineDbPath, MOCK_URL: env.mockUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    c.stdout.on('data', (d) => (output += d));
    c.stderr.on('data', (d) => (output += d));
    c.on('exit', (code) => ok({ code, output }));
  });
}
