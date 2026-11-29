/**
 * Supervisor (SPEC.md §6.8), runs inside the API process.
 * Spawns the worker as a real child process (node --import tsx, no shell/npx wrapper → real PID)
 * and kills it with SIGKILL. No graceful shutdown, no auto-respawn (MVP).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { WorkerStatusResponse } from '../../shared/types';
import type { DB } from './db';
import { getWorkerRow } from './repo';

export const WORKER_SCRIPT = fileURLToPath(new URL('./worker.ts', import.meta.url));
const ALIVE_HEARTBEAT_MS = 3000;

export interface SupervisorOptions {
  db: DB;
  /** Extra env for the worker (ENGINE_DB, LEASE_TTL_MS, MOCK_URL, ...). Merged over process.env. */
  env?: NodeJS.ProcessEnv;
  /** 'inherit' (default) shows worker JSON logs in the API console; 'pipe' lets tests capture them. */
  stdio?: 'inherit' | 'pipe' | 'ignore';
  log?: (msg: string) => void;
}

export interface Supervisor {
  startWorker(): number | null;
  killWorker(): { killedPid: number } | null;
  getWorkerStatus(): WorkerStatusResponse;
  readonly child: ChildProcess | null;
}

/** Absolute file URL of tsx's loader, so the worker resolves it regardless of cwd. */
function tsxImport(): string {
  try {
    return import.meta.resolve('tsx');
  } catch {
    return 'tsx';
  }
}

function isRunning(c: ChildProcess | null): c is ChildProcess {
  return c !== null && c.exitCode === null && c.signalCode === null && !c.killed;
}

export function createSupervisor(opts: SupervisorOptions): Supervisor {
  const log = opts.log ?? ((m: string) => console.log(`[supervisor] ${m}`));
  let child: ChildProcess | null = null;
  let lastPid: number | null = null;

  return {
    get child() {
      return child;
    },

    startWorker() {
      if (isRunning(child)) return null;
      const c = spawn(process.execPath, ['--import', tsxImport(), WORKER_SCRIPT], {
        stdio: opts.stdio ?? 'inherit',
        env: { ...process.env, ...opts.env },
        windowsHide: true,
      });
      if (c.pid === undefined) throw new Error('failed to spawn worker');
      child = c;
      lastPid = c.pid;
      const pid = c.pid;
      c.on('exit', (code, signal) => log(`worker pid ${pid} exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`));
      c.on('error', (err) => log(`worker pid ${pid} error: ${err.message}`));
      log(`worker started pid ${pid}`);
      return pid;
    },

    killWorker() {
      if (!isRunning(child)) return null;
      const pid = child.pid!;
      child.kill('SIGKILL'); // force-terminates on every platform; no graceful hooks
      log(`worker pid ${pid} sent SIGKILL`);
      return { killedPid: pid };
    },

    getWorkerStatus() {
      const pid = child?.pid ?? lastPid;
      const workerId = pid ? `worker-${pid}` : null;
      const row = workerId ? getWorkerRow(opts.db, workerId) : undefined;
      const heartbeatAgoMs = row ? Math.max(0, Date.now() - row.heartbeat_at) : null;
      const alive = isRunning(child) && heartbeatAgoMs !== null && heartbeatAgoMs < ALIVE_HEARTBEAT_MS;
      return { alive, pid: pid ?? null, workerId, heartbeatAgoMs };
    },
  };
}
