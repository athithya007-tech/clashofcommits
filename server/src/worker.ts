/**
 * Worker process (PRD.md v1.1 §7.1). Spawned by the supervisor as its own OS process (node --import tsx, no shell),
 * so SIGKILL is real. No graceful-shutdown hooks on purpose.
 *
 * - Dies with its parent: IPC 'disconnect' → SIGKILL self; plus a PARENT_PID liveness check every HEARTBEAT_MS.
 * - Loop: claimRun → processClaimedRun (§7.2) with a lease heartbeat every HEARTBEAT_MS; a newer epoch fences the run.
 * - Composition (A-07..A-10): node handlers → ActionExecutor → screen FSM → circuit breaker → MockGameAdapter → vision.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACE } from '../../shared/game-contract';
import type { ChaosPoint, NodeKind } from '../../shared/types';
import { noteExpectedError } from '../../shared/errors';
import { defaultMockUrl } from './adapters/GameAdapter';
import { MockGameAdapter } from './adapters/MockGameAdapter';
import { dataDir, openEngineDb, type DB } from './db';
import { CircuitBreaker } from './engine/breaker';
import { defaultChaosDeps, maybeChaos } from './engine/chaos';
import { ActionExecutor, TapRateLimiter } from './engine/executor';
import { screenFsm } from './engine/fsm';
import { createNodeHandlers, type EngineExec } from './engine/nodes';
import { processClaimedRun, type WalkerDeps, type WalkOutcome } from './engine/walker';
import { claimRun, getRun, heartbeat, registerWorker, touchWorker, type Claim, type WorkerIdent } from './repo';
import { observe } from './vision/observe';
import { runScript } from './sandbox/quickjs';

export interface WorkerConfig {
  leaseTtlMs: number;
  heartbeatMs: number;
  pollMs: number;
  mockUrl: string;
  pace: { searchMs: number; battleMs: number; trainMs: number; reloadMs: number };
  framesDir: string;
}

/** The executor's one-shot chaos hook (wired to engine/chaos.ts by the worker). */
export type ChaosHook = (
  db: DB, claim: Claim, point: ChaosPoint, at: { raidIndex: number; nodeKind: NodeKind; intentKey: string }, cfg: WorkerConfig,
) => Promise<void> | void;

const num = (v: string | undefined, d: number): number => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

function loadWorkerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  return {
    leaseTtlMs: num(env.LEASE_TTL_MS, 4000),
    heartbeatMs: num(env.HEARTBEAT_MS, 1200),
    pollMs: num(env.POLL_MS, 500),
    mockUrl: defaultMockUrl(env),
    pace: env.DEMO_PACE === 'normal' ? PACE.normal : PACE.fast,
    framesDir: resolve(dataDir(), 'frames'),
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Real SIGKILL of this process; parks the thread so no further JS (e.g. a checkpoint) runs. */
export function killSelf(): never {
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  process.exit(137);
}

const SHA_RE = /^[a-f0-9]{64}$/;

/** Content-addressed frame store: data/frames/<sha>.png, written once (tmp + rename). */
function frameStore(dir: string): (png: Buffer, sha: string) => void {
  mkdirSync(dir, { recursive: true });
  return (png, sha) => {
    if (!SHA_RE.test(sha)) return;
    const file = resolve(dir, `${sha}.png`);
    if (existsSync(file)) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, png);
      renameSync(tmp, file);
    } catch (err) {
      noteExpectedError('worker:write-frame', err);
      try {
        rmSync(tmp, { force: true });
      } catch (rmErr) {
        /* best-effort cleanup */
        noteExpectedError('worker:cleanup-frame-tmp', rmErr);
      }
      /* frames are evidence, not state: a failed write never fails a step */
    }
  };
}

/** The worker's composition for one claim. */
function engineDeps(
  db: DB, claim: Claim, cfg: WorkerConfig, isFenced: () => boolean, chaos?: ChaosHook,
): WalkerDeps<EngineExec> {
  const raw = new MockGameAdapter({ baseUrl: cfg.mockUrl });
  const run = getRun(db, claim.runId)!;
  const breaker = new CircuitBreaker({
    db, claim, probe: async () => { await raw.health(); }, check: async () => { await raw.capture(); },
    now: Date.now, sleep, isFenced, deadlineAt: run.deadline_at,
  });
  const adapter = breaker.wrap(raw);
  const limiter = new TapRateLimiter();
  const storeFrame = frameStore(cfg.framesDir);
  const ensure = screenFsm({ reloadMs: cfg.pace.reloadMs });
  return {
    db,
    handlers: createNodeHandlers({ db, battleTimeoutMs: cfg.pace.battleMs + 10_000, runScript }),
    makeExec: ({ claim: c, node, step, cur, g }) => new ActionExecutor({
      db, claim: c, step, nodeKind: node.config.kind, g, getCtx: () => cur.ctx, adapter, observer: observe,
      now: Date.now, sleep, ensure, rateLimiter: limiter, storeFrame,
      ...(chaos ? { chaos: (point: ChaosPoint, at: { raidIndex: number; nodeKind: NodeKind; intentKey: string }) => chaos(db, c, point, at, cfg) } : {}),
    }),
    isFenced,
    now: Date.now,
  };
}

/** Run one claim with a lease heartbeat every HEARTBEAT_MS; a newer epoch fences it (§7.1). */
async function runClaim(db: DB, claim: Claim, cfg: WorkerConfig, chaos?: ChaosHook): Promise<WalkOutcome> {
  let fenced = false;
  const hb = setInterval(() => {
    try {
      if (heartbeat(db, claim, Date.now(), cfg.leaseTtlMs) === 'FENCED') fenced = true;
    } catch (err) {
      /* a busy DB skips one beat; the TTL covers it */
      noteExpectedError('worker:heartbeat', err);
    }
  }, cfg.heartbeatMs);
  try {
    return await processClaimedRun(engineDeps(db, claim, cfg, () => fenced, chaos), claim);
  } finally {
    clearInterval(hb);
  }
}

function log(msg: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), svc: 'worker', pid: process.pid, msg, ...fields })}\n`);
}

/** Die with the server (§7.1): IPC disconnect, plus the PARENT_PID check every HEARTBEAT_MS. */
function bindToParent(heartbeatMs: number, onBeat?: () => void): void {
  if (process.send) process.on('disconnect', () => killSelf());
  const parentPid = Number(process.env.PARENT_PID);
  setInterval(() => {
    if (Number.isInteger(parentPid) && parentPid > 0) {
      try {
        process.kill(parentPid, 0);
      } catch {
        killSelf();
      }
    }
    onBeat?.();
  }, heartbeatMs);
}

export async function main(chaos?: ChaosHook): Promise<never> {
  const cfg = loadWorkerConfig();
  const me: WorkerIdent = { workerId: `worker-${process.pid}`, pid: process.pid };
  const db = openEngineDb();
  bindToParent(cfg.heartbeatMs, () => {
    try {
      touchWorker(db, me.workerId);
    } catch (err) {
      /* next beat */
      noteExpectedError('worker:pulse', err);
    }
  });
  registerWorker(db, me);
  log('worker started', { workerId: me.workerId, parentPid: Number(process.env.PARENT_PID) || null });

  for (;;) {
    let claimed = false;
    try {
      const claim = claimRun(db, me, Date.now(), cfg.leaseTtlMs);
      if (claim) {
        claimed = true;
        log(claim.reclaimed ? 'lease reclaimed' : 'lease claimed', { runId: claim.runId, epoch: claim.epoch });
        const outcome = await runClaim(db, claim, cfg, chaos);
        log('run released', { runId: claim.runId, epoch: claim.epoch, outcome });
      }
    } catch (err) {
      log('loop error', { error: err instanceof Error ? err.stack ?? err.message : String(err) });
    }
    if (!claimed) await sleep(cfg.pollMs);
  }
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
/** Production chaos hook: engine/chaos.ts (§9.9). */
export const engineChaos: ChaosHook = async (db, claim, point, at, cfg) => {
  await maybeChaos(db, claim, point, at, defaultChaosDeps(cfg.mockUrl));
};

if (isDirectRun) void main(engineChaos);
