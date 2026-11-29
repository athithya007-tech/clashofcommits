/**
 * Worker process entry (SPEC.md §6.2–6.4). The ONLY executor.
 * Spawned by the supervisor as its own OS process so SIGKILL is real.
 * No graceful-shutdown hooks on purpose.
 *
 * Logs one JSON line per event to stdout, always with pid (and epoch when a lease is held).
 */
import { describeError } from './classify';
import { openEngineDb } from './db';
import { loadConfig, processClaimedRun, type LogFn } from './engine';
import { claimRun, registerWorker, touchWorker, type WorkerIdent } from './repo';

const worker: WorkerIdent = { workerId: `worker-${process.pid}`, pid: process.pid };
const config = loadConfig();

const log: LogFn = (msg, fields = {}) => {
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), svc: 'worker', pid: worker.pid, workerId: worker.workerId, msg, ...fields }) + '\n');
};

const db = openEngineDb();
const activeRuns = registerWorker(db, worker);
log('worker started', { db: db.name, activeRuns: activeRuns.length, config });

// Liveness for the UI pill, independent of any run lease.
setInterval(() => {
  try {
    touchWorker(db, worker.workerId);
  } catch (err) {
    log('liveness heartbeat error', { error: describeError(err) });
  }
}, config.heartbeatMs);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function loop(): Promise<never> {
  for (;;) {
    let claimed = false;
    try {
      const claim = claimRun(db, worker, Date.now(), config.leaseTtlMs);
      if (claim) {
        claimed = true;
        log(claim.reclaimed ? 'lease reclaimed' : 'lease claimed', {
          runId: claim.runId,
          epoch: claim.epoch,
          previousOwner: claim.previousOwner,
          previousWorker: claim.previousWorker,
        });
        const outcome = await processClaimedRun(db, claim, { config, log });
        log('run released', { runId: claim.runId, epoch: claim.epoch, outcome });
      }
    } catch (err) {
      log('loop error', { error: describeError(err), stack: err instanceof Error ? err.stack : undefined });
    }
    if (!claimed) await sleep(config.pollMs);
  }
}

void loop();
