/**
 * npm run demo → tsx scripts/guardian.ts (PRD.md v1.1 §7.10). Node built-ins only.
 *
 * - Spawns the game (mock/src/server.ts) and the server (server/src/api.ts), each as
 *   `process.execPath --import tsx <file>` directly (never `shell: true`), stdio inherited.
 * - On a child's exit: restart with backoff 500 ms, doubling to 5000 ms; the backoff resets after 30 s of uptime.
 * - Writes ${DATA_DIR}/guardian.json = { guardianPid, server: {pid, starts}, game: {pid, starts}, updatedAt }
 *   on every change (tmp + rename).
 * - SIGINT / SIGTERM: kill both children and exit (Ctrl+C = full stop; the next `npm run demo` resumes, no reset).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { noteExpectedError } from '../shared/errors';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BACKOFF_START_MS = 500;
const BACKOFF_MAX_MS = 5000;
const STABLE_UPTIME_MS = 30_000;

export interface GuardianState {
  guardianPid: number;
  server: { pid: number | null; starts: number };
  game: { pid: number | null; starts: number };
  updatedAt: number;
}

export function guardianFile(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.DATA_DIR ? resolve(env.DATA_DIR) : resolve(ROOT, 'data');
  return resolve(dir, 'guardian.json');
}

/** Next backoff: doubled, capped; reset to the start after STABLE_UPTIME_MS of uptime. */
function nextBackoff(current: number, uptimeMs: number): { delay: number; next: number } {
  const base = uptimeMs >= STABLE_UPTIME_MS ? BACKOFF_START_MS : current;
  return { delay: base, next: Math.min(base * 2, BACKOFF_MAX_MS) };
}

function tsxImport(): string {
  try {
    return import.meta.resolve('tsx');
  } catch (err) {
    noteExpectedError('guardian:tsx-resolve', err);
    return 'tsx';
  }
}

function main(): void {
  const file = guardianFile();
  mkdirSync(dirname(file), { recursive: true });
  const state: GuardianState = { guardianPid: process.pid, server: { pid: null, starts: 0 }, game: { pid: null, starts: 0 }, updatedAt: Date.now() };
  const write = () => {
    state.updatedAt = Date.now();
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    // Windows: rename over a file another process has open fails with EPERM/EBUSY for a moment; retry, never crash.
    for (let i = 0; ; i++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (i >= 50 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          console.error(JSON.stringify({ svc: 'guardian', msg: 'guardian.json write failed', error: String(e) }));
          return;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  };
  const children: Record<'server' | 'game', ChildProcess | null> = { server: null, game: null };
  let stopping = false;

  function supervise(name: 'server' | 'game', script: string): void {
    let backoff = BACKOFF_START_MS;
    const launch = () => {
      if (stopping) return;
      const startedAt = Date.now();
      const child = spawn(process.execPath, ['--import', tsxImport(), resolve(ROOT, script)], {
        cwd: ROOT, stdio: 'inherit', env: process.env, windowsHide: true, shell: false,
      });
      children[name] = child;
      state[name].pid = child.pid ?? null;
      state[name].starts += 1;
      write();
      console.log(JSON.stringify({ svc: 'guardian', msg: `${name} started`, pid: child.pid, starts: state[name].starts }));
      child.on('error', (err) => console.error(JSON.stringify({ svc: 'guardian', msg: `${name} error`, error: err.message })));
      child.on('exit', (code, signal) => {
        children[name] = null;
        state[name].pid = null;
        write();
        if (stopping) return;
        const { delay, next } = nextBackoff(backoff, Date.now() - startedAt);
        backoff = next;
        console.log(JSON.stringify({ svc: 'guardian', msg: `${name} exited; restarting`, code, signal, inMs: delay }));
        setTimeout(launch, delay);
      });
    };
    launch();
  }

  supervise('game', 'mock/src/server.ts');
  supervise('server', 'server/src/api.ts');

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    for (const c of Object.values(children)) if (c && c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    write();
    setTimeout(() => process.exit(0), 200).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) main();
