/**
 * e2e harness (PRD.md v1.1 §13): REAL processes on random ports with a temporary DATA_DIR. No DB mocking.
 * `startStack()` launches scripts/guardian.ts, which spawns the game and the server; the server boots, recovers and
 * spawns the worker. The test keeps its own WAL connection to engine.db for setup and assertions.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkflowTemplate, type Guardrails, type WorkflowDef } from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { createRun, createWorkflow, getEvents, publishWorkflow, type StoredEvent } from '../src/repo';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUARDIAN = join(REPO_ROOT, 'scripts', 'guardian.ts');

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

export function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.unref();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      s.close(() => ok(port));
    });
  });
}

export function isAlive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function killPid(pid: number | null | undefined): void {
  if (!pid) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

/** Engine timing for e2e (faster leases than the demo's 4 s TTL). */
export const TEST_ENGINE_ENV = { LEASE_TTL_MS: '2000', HEARTBEAT_MS: '500', POLL_MS: '100', DEMO_PACE: 'fast' };

export const T1 = WorkflowTemplate.parse(
  JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')),
);

export function t1(raids?: number): { def: WorkflowDef; g: Guardrails } {
  const def = structuredClone(T1.definition);
  if (raids !== undefined) for (const n of def.nodes) if (n.config.kind === 'loop') n.config.count = raids;
  return { def, g: structuredClone(T1.guardrails) };
}

export interface GuardianJson {
  guardianPid: number;
  server: { pid: number | null; starts: number };
  game: { pid: number | null; starts: number };
  updatedAt: number;
}

export interface Stack {
  dir: string;
  apiUrl: string;
  mockUrl: string;
  db: DB;
  logs: string[];
  guardian: ChildProcess;
  guardianState(): GuardianJson | null;
  events(runId?: string): StoredEvent[];
  /** Pid of the worker currently holding the run's lease (from lease_owner = 'worker-<pid>'). */
  leaseWorkerPid(runId: string): number | null;
  /** Create + publish T1 (optionally with fewer raids) and queue one run. */
  queueT1(raids?: number, mutate?: (def: WorkflowDef, g: Guardrails) => void): string;
  close(): Promise<void>;
}

export async function startStack(opts: { env?: Record<string, string> } = {}): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), 'raidledger-e2e-'));
  const [apiPort, mockPort] = [await freePort(), await freePort()];
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const mockUrl = `http://127.0.0.1:${mockPort}`;
  const env = {
    ...process.env, ...TEST_ENGINE_ENV, DATA_DIR: dir, API_PORT: String(apiPort), MOCK_PORT: String(mockPort), MOCK_URL: mockUrl,
    BIND_HOST: '127.0.0.1', ...opts.env,
  };
  delete (env as Record<string, string | undefined>).MOCK_DB;
  const db = openEngineDb(join(dir, 'engine.db'));
  const logs: string[] = [];
  // POSIX: the guardian leads its own process group, so close() can kill the whole tree (guardian, game, server,
  // worker) in one call. Otherwise a server respawned mid-teardown is orphaned, keeps this process's stdout pipe
  // open and vitest never exits. Windows has no process groups; close() falls back to per-pid kills there.
  const POSIX_GROUP = process.platform !== 'win32';
  const guardian = spawn(process.execPath, ['--import', 'tsx', GUARDIAN], {
    cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: POSIX_GROUP,
  });
  for (const s of [guardian.stdout, guardian.stderr]) {
    s?.setEncoding('utf8');
    s?.on('data', (c: string) => {
      for (const l of c.split('\n')) if (l.trim()) logs.push(l);
      if (logs.length > 4000) logs.splice(0, logs.length - 4000);
    });
  }
  const gfile = join(dir, 'guardian.json');
  const guardianState = (): GuardianJson | null => {
    try {
      return existsSync(gfile) ? (JSON.parse(readFileSync(gfile, 'utf8')) as GuardianJson) : null;
    } catch {
      return null;
    }
  };

  const stack: Stack = {
    dir, apiUrl, mockUrl, db, logs, guardian, guardianState,
    events: (runId) => getEvents(db, { ...(runId ? { runId } : {}), limit: 1_000_000 }),
    leaseWorkerPid(runId) {
      const owner = db.prepare(`SELECT lease_owner FROM workflow_runs WHERE id = ?`).pluck().get(runId) as string | null | undefined;
      const m = owner ? /^worker-(\d+)$/.exec(owner) : null;
      return m ? Number(m[1]) : null;
    },
    queueT1(raids, mutate) {
      const { def, g } = t1(raids);
      mutate?.(def, g);
      const wf = createWorkflow(db, { name: T1.name, draft: def, guardrails: g });
      publishWorkflow(db, wf.id);
      return createRun(db, { workflowId: wf.id, triggerKind: 'MANUAL', triggerKey: `e2e-${Date.now()}` }).runId;
    },
    async close() {
      const st = guardianState();
      const workers = db.prepare(`SELECT pid FROM workers`).pluck().all() as number[];
      if (POSIX_GROUP && guardian.pid) killPid(-guardian.pid);
      killPid(guardian.pid);
      killPid(st?.server.pid);
      killPid(st?.game.pid);
      // a new server may have been spawned between reading the file and killing the guardian
      killPid(guardianState()?.server.pid);
      killPid(guardianState()?.game.pid);
      await sleep(300);
      if (POSIX_GROUP && guardian.pid) killPid(-guardian.pid); // anything respawned while we were killing
      for (const pid of [...workers, ...(db.prepare(`SELECT pid FROM workers`).pluck().all() as number[])]) {
        if (pid !== process.pid) killPid(pid);
      }
      db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };

  try {
    await waitFor('game + server up', async () => {
      const st = guardianState();
      if (!st?.server.pid || !st.game.pid) return false;
      const h = await fetch(`${mockUrl}/health`).then((r) => r.ok, () => false);
      const booted = db.prepare(`SELECT COUNT(*) FROM server_boots`).pluck().get() as number;
      return h && booted >= 1;
    }, 30_000, 100);
  } catch (e) {
    await stack.close();
    throw new Error(`${(e as Error).message}\n${logs.slice(-40).join('\n')}`);
  }
  return stack;
}

export function runStatus(db: DB, runId: string): { status: string; raid_index: number; error_message: string | null; lease_epoch: number } {
  return db.prepare(`SELECT status, raid_index, error_message, lease_epoch FROM workflow_runs WHERE id = ?`).get(runId) as {
    status: string; raid_index: number; error_message: string | null; lease_epoch: number;
  };
}

export async function waitRunDone(db: DB, runId: string, timeoutMs: number): Promise<string> {
  return waitFor(`run ${runId} terminal`, () => {
    const s = runStatus(db, runId).status;
    return ['COMPLETED', 'FAILED', 'NEEDS_ATTENTION', 'ABORTED_GUARDRAIL', 'CANCELLED'].includes(s) ? s : null;
  }, timeoutMs, 200);
}
