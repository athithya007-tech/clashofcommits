/**
 * A-11 supervisor + worker process lifecycle (PRD.md v1.1 §7.1, §7.10), with real OS processes.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEngineDb, type DB } from '../src/db';
import { getEvents } from '../src/repo';
import { createSupervisor, type Supervisor } from '../src/supervisor';
import { isAlive, killPid, REPO_ROOT, sleep, TEST_ENGINE_ENV, waitFor } from './helpers';

let dir: string;
let db: DB;
let sup: Supervisor | null = null;
const env = () => ({ ...TEST_ENGINE_ENV, DATA_DIR: dir, MOCK_URL: 'http://127.0.0.1:9' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-sup-'));
  db = openEngineDb(join(dir, 'engine.db'));
});
afterEach(async () => {
  sup?.shutdown();
  sup = null;
  await sleep(200);
  for (const pid of db.prepare(`SELECT pid FROM workers`).pluck().all() as number[]) killPid(pid);
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const heartbeatOf = (pid: number) => () =>
  (db.prepare(`SELECT heartbeat_at FROM workers WHERE id = ?`).pluck().get(`worker-${pid}`) as number | undefined) ?? null;

describe('supervisor', () => {
  it('spawns a real worker that registers (WORKER_STARTED) and is reported alive', async () => {
    sup = createSupervisor({ db, env: env(), stdio: 'ignore', log: () => {} });
    const pid = sup.start()!;
    expect(pid).toBeGreaterThan(0);
    expect(sup.start()).toBeNull(); // already running
    await waitFor('worker registered', heartbeatOf(pid), 20_000);
    await waitFor('alive', () => sup!.status().alive, 5000);
    expect(sup.status()).toMatchObject({ pid, workerId: `worker-${pid}`, held: false });
    expect(getEvents(db, {}).some((e) => e.type === 'WORKER_STARTED' && e.workerPid === pid)).toBe(true);
  }, 30_000);

  it('kill = SIGKILL; auto-respawns ~1 s later with a new pid; WORKER_EXITED recorded', async () => {
    sup = createSupervisor({ db, env: env(), stdio: 'ignore', log: () => {} });
    const first = sup.start()!;
    await waitFor('worker registered', heartbeatOf(first), 20_000);
    const t0 = Date.now();
    expect(sup.kill()).toEqual({ killedPid: first });
    await waitFor('first gone', () => !isAlive(first), 3000);
    const second = await waitFor('respawn', () => {
      const p = sup!.child?.pid;
      return p && p !== first ? p : null;
    }, 5000);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    expect(second).not.toBe(first);
    await waitFor('exit event', () => getEvents(db, {}).some((e) => e.type === 'WORKER_EXITED' && e.workerPid === first), 3000);
  }, 40_000);

  it('stop holds (no respawn) until start releases the hold', async () => {
    sup = createSupervisor({ db, env: env(), stdio: 'ignore', log: () => {} });
    const first = sup.start()!;
    await waitFor('worker registered', heartbeatOf(first), 20_000);
    expect(sup.stop()).toEqual({ killedPid: first });
    await sleep(1600);
    expect(sup.child).toBeNull();
    expect(sup.status()).toMatchObject({ alive: false, held: true });
    const next = sup.start()!;
    expect(next).not.toBe(first);
    expect(sup.status().held).toBe(false);
  }, 40_000);

  it('the worker dies within 2 s when its server is SIGKILLed (IPC disconnect / PARENT_PID)', async () => {
    const parent = spawn(process.execPath, ['--import', 'tsx', join(REPO_ROOT, 'server', 'test', 'fixtures', 'supervised-parent.ts')], {
      cwd: REPO_ROOT, env: { ...process.env, ...env() }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, shell: false,
    });
    let out = '';
    parent.stdout!.setEncoding('utf8').on('data', (c: string) => (out += c));
    const { workerPid } = await waitFor('parent ready', () => {
      const line = out.split('\n').find((l) => l.includes('workerPid'));
      return line ? (JSON.parse(line) as { workerPid: number }) : null;
    }, 20_000);
    await waitFor('worker registered', heartbeatOf(workerPid), 20_000);
    expect(isAlive(workerPid)).toBe(true);
    parent.kill('SIGKILL');
    const t0 = Date.now();
    await waitFor('worker gone', () => !isAlive(workerPid), 2000, 25);
    expect(Date.now() - t0).toBeLessThan(2000);
  }, 40_000);
});
