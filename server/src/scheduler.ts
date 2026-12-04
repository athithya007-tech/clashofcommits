/**
 * Durable cron scheduler (PRD.md v1.1 §8.1; API process, 1 s tick).
 *
 * State lives entirely in `schedules` (next_run_at, last_fired_at), so it survives restarts: a schedule that came due
 * while the engine was down fires exactly once on the first tick after boot. UNIQUE(workflow_id, trigger_key) makes a
 * crash between creating the run and advancing the schedule harmless (RUN_DEDUPLICATED). Runs only enter the queue;
 * the single worker still claims one run at a time (§7.1).
 */
import { Cron } from 'croner';
import type { DB } from './db';
import { fireDueSchedules, type ScheduleFire } from './repo';

export const SCHEDULER_TICK_MS = 1000;

/** Next fire time strictly after `from`, or null if the expression never fires again. Synchronous (safe in a tx). */
export function nextCronRun(expr: string, from: number): number | null {
  const d = new Cron(expr, { paused: true }).nextRun(new Date(from));
  return d ? d.getTime() : null;
}

export interface SchedulerDeps {
  db: DB;
  now?: () => number;
  log?: (m: string) => void;
}

export interface Scheduler {
  tick(): ScheduleFire[];
  start(): void;
  stop(): void;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.log(JSON.stringify({ svc: 'scheduler', pid: process.pid, msg: m })));
  let timer: NodeJS.Timeout | null = null;

  function tick(): ScheduleFire[] {
    const fired = fireDueSchedules(deps.db, now(), nextCronRun);
    for (const f of fired) {
      if (f.skipped) log(`schedule ${f.scheduleId}: workflow ${f.workflowId} has no published version; no run created`);
      else log(`schedule ${f.scheduleId} → run ${f.runId}${f.deduplicated ? ' (deduplicated)' : ''}`);
      if (f.nextRunAt === null) log(`schedule ${f.scheduleId} never fires again; disabled`);
    }
    return fired;
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        try { tick(); } catch (e) { log(`tick failed: ${e instanceof Error ? e.message : String(e)}`); }
      }, SCHEDULER_TICK_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
