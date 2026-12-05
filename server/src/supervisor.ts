/**
 * Supervisor (PRD.md v1.1 §7.10), runs inside the API process.
 *
 * - Spawns the worker as `process.execPath --import tsx worker.ts` directly (never `shell: true`), so the child PID is
 *   the worker itself and `child.kill('SIGKILL')` leaves no orphaned grandchild on Windows.
 * - stdio ['inherit','inherit','inherit','ipc'] and env PARENT_PID=<server pid>: the worker dies on IPC disconnect.
 * - Auto-respawn RESPAWN_MS after the worker exits, unless the operator pressed "Stop worker" (manual hold).
 */
import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { DB } from './db';
import { noteExpectedError } from '../../shared/errors';
import { recordEvent } from './repo';

const WORKER_SCRIPT = fileURLToPath(new URL('./worker.ts', import.meta.url));
const RESPAWN_MS = 1000;
const ALIVE_HEARTBEAT_MS = 3000;

export interface WorkerStatus {
  alive: boolean;
  pid: number | null;
  workerId: string | null;
  heartbeatAgoMs: number | null;
  held: boolean;
}

export interface SupervisorOptions {
  db: DB;
  /** Extra env for the worker (DATA_DIR, MOCK_URL, LEASE_TTL_MS, ...), merged over process.env. */
  env?: NodeJS.ProcessEnv;
  /** 'inherit' (default) shows the worker's logs in the server console; 'pipe' lets tests capture them. */
  stdio?: 'inherit' | 'pipe' | 'ignore';
  /** Worker entry (tests may point at a fixture). */
  script?: string;
  respawnMs?: number;
  log?: (msg: string) => void;
}

export interface Supervisor {
  /** Spawn the worker if none is running; clears the manual hold. Returns the new pid, or null if one runs. */
  start(): number | null;
  /** SIGKILL the worker (it auto-respawns after RESPAWN_MS). */
  kill(): { killedPid: number } | null;
  /** Kill + hold: no auto-respawn until start(). */
  stop(): { killedPid: number | null };
  status(): WorkerStatus;
  /** Stop respawning and kill the worker (server shutdown, tests). */
  shutdown(): void;
  readonly child: ChildProcess | null;
}

/** Absolute file URL of tsx's loader, so the worker resolves it regardless of cwd. */
function tsxImport(): string {
  try {
    return import.meta.resolve('tsx');
  } catch (err) {
    noteExpectedError('supervisor:tsx-resolve', err);
    return 'tsx';
  }
}

const isRunning = (c: ChildProcess | null): c is ChildProcess => c !== null && c.exitCode === null && c.signalCode === null;

export function createSupervisor(opts: SupervisorOptions): Supervisor {
  const log = opts.log ?? ((m: string) => console.log(JSON.stringify({ svc: 'supervisor', pid: process.pid, msg: m })));
  const respawnMs = opts.respawnMs ?? RESPAWN_MS;
  let child: ChildProcess | null = null;
  let lastPid: number | null = null;
  let held = false;
  let closed = false;
  let respawnTimer: NodeJS.Timeout | null = null;

  function spawnWorker(): number {
    const io = opts.stdio ?? 'inherit';
    const stdio: StdioOptions = [io === 'pipe' ? 'ignore' : io, io, io, 'ipc'];
    const c = spawn(process.execPath, ['--import', tsxImport(), opts.script ?? WORKER_SCRIPT], {
      stdio,
      env: { ...process.env, ...opts.env, PARENT_PID: String(process.pid) },
      windowsHide: true,
      shell: false,
    });
    if (c.pid === undefined) throw new Error('failed to spawn worker');
    const pid = c.pid;
    child = c;
    lastPid = pid;
    c.on('error', (err) => log(`worker pid ${pid} error: ${err.message}`));
    c.on('exit', (code, signal) => {
      log(`worker pid ${pid} exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
      try {
        recordEvent(opts.db, { type: 'WORKER_EXITED', workerPid: pid, serverPid: process.pid, payload: { pid, code, signal, held } });
      } catch (err) {
        /* the DB may be closing with the server */
        noteExpectedError('supervisor:worker-exit-event', err);
      }
      if (child === c) child = null;
      if (!held && !closed) {
        respawnTimer = setTimeout(() => {
          respawnTimer = null;
          if (!held && !closed && !isRunning(child)) spawnWorker();
        }, respawnMs);
      }
    });
    log(`worker started pid ${pid}`);
    return pid;
  }

  function killChild(): number | null {
    if (!isRunning(child)) return null;
    const pid = child.pid!;
    child.kill('SIGKILL');
    log(`worker pid ${pid} sent SIGKILL`);
    return pid;
  }

  return {
    get child() {
      return child;
    },
    start() {
      held = false;
      if (isRunning(child) || closed) return null;
      if (respawnTimer) {
        clearTimeout(respawnTimer);
        respawnTimer = null;
      }
      return spawnWorker();
    },
    kill() {
      const pid = killChild();
      return pid === null ? null : { killedPid: pid };
    },
    stop() {
      held = true;
      if (respawnTimer) {
        clearTimeout(respawnTimer);
        respawnTimer = null;
      }
      return { killedPid: killChild() };
    },
    status() {
      const pid = child?.pid ?? lastPid;
      const workerId = pid ? `worker-${pid}` : null;
      const row = workerId
        ? (opts.db.prepare(`SELECT heartbeat_at FROM workers WHERE id = ?`).get(workerId) as { heartbeat_at: number } | undefined)
        : undefined;
      const heartbeatAgoMs = row ? Math.max(0, Date.now() - row.heartbeat_at) : null;
      const alive = isRunning(child) && heartbeatAgoMs !== null && heartbeatAgoMs < ALIVE_HEARTBEAT_MS;
      return { alive, pid: pid ?? null, workerId, heartbeatAgoMs, held };
    },
    shutdown() {
      closed = true;
      if (respawnTimer) {
        clearTimeout(respawnTimer);
        respawnTimer = null;
      }
      killChild();
    },
  };
}
