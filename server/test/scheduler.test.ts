/** A-16: durable cron scheduler (§8.1) incl. T-E2E-12 (a schedule due during downtime fires exactly once after boot). */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootRecovery } from '../src/boot';
import { openEngineDb, type DB } from '../src/db';
import { createRun, createSchedule, createWorkflow, getEvents, listSchedules, publishWorkflow } from '../src/repo';
import { createScheduler, nextCronRun } from '../src/scheduler';
import { T1 } from './helpers';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
let dir = '';
let path = '';
let db: DB;
let clock = T0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-sched-'));
  path = join(dir, 'engine.db');
  db = openEngineDb(path);
  clock = T0;
  createWorkflow(db, { id: T1.id, name: T1.name, draft: T1.definition, guardrails: T1.guardrails }, T0);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const sched = () => createScheduler({ db, now: () => clock, log: () => undefined });
const runs = () => db.prepare(`SELECT id, trigger_kind, trigger_key FROM workflow_runs`).all() as { id: string; trigger_kind: string; trigger_key: string }[];

describe('scheduler', () => {
  it('nextCronRun is strictly after `from`', () => {
    expect(nextCronRun('*/5 * * * *', T0)).toBe(T0 + 5 * MIN);
    expect(nextCronRun('2020-01-01T00:00:00Z', T0)).toBeNull();
  });

  it('fires a due schedule once with trigger SCHEDULE and advances next_run_at from now', () => {
    publishWorkflow(db, T1.id, T0);
    const s = createSchedule(db, { workflowId: T1.id, cronExpr: '*/5 * * * *', nextRunAt: T0 + 5 * MIN }, T0);
    expect(sched().tick()).toEqual([]);
    clock = T0 + 5 * MIN;
    const [f] = sched().tick();
    expect(f).toMatchObject({ scheduleId: s.id, triggerKey: `schedule:${s.id}:${T0 + 5 * MIN}`, deduplicated: false, nextRunAt: T0 + 10 * MIN });
    expect(runs()).toEqual([{ id: f!.runId, trigger_kind: 'SCHEDULE', trigger_key: f!.triggerKey }]);
    expect(listSchedules(db)[0]).toMatchObject({ last_fired_at: clock, next_run_at: T0 + 10 * MIN });
    expect(sched().tick()).toEqual([]);
  });

  it('T-E2E-12: missed during downtime → exactly one run after boot', () => {
    publishWorkflow(db, T1.id, T0);
    createSchedule(db, { workflowId: T1.id, cronExpr: '*/5 * * * *', nextRunAt: T0 + 5 * MIN }, T0);
    db.close(); // engine down for 3 hours (36 missed fire times)
    clock = T0 + 180 * MIN + 7_000;
    db = openEngineDb(path);
    bootRecovery(db);
    const s = sched();
    expect(s.tick()).toHaveLength(1);
    expect(s.tick()).toHaveLength(0);
    expect(runs()).toHaveLength(1);
    expect(listSchedules(db)[0]!.next_run_at).toBe(T0 + 185 * MIN);
  });

  it('crash between run creation and schedule update is harmless (RUN_DEDUPLICATED)', () => {
    publishWorkflow(db, T1.id, T0);
    const s = createSchedule(db, { workflowId: T1.id, cronExpr: '*/5 * * * *', nextRunAt: T0 }, T0);
    createRun(db, { workflowId: T1.id, triggerKind: 'SCHEDULE', triggerKey: `schedule:${s.id}:${T0}` }, T0); // pre-crash run
    const [f] = sched().tick();
    expect(f!.deduplicated).toBe(true);
    expect(runs()).toHaveLength(1);
    expect(getEvents(db, {}).some((e) => e.type === 'RUN_DEDUPLICATED')).toBe(true);
  });

  it('no published version → skipped, no run, still advances; disabled schedules never fire', () => {
    const s = createSchedule(db, { workflowId: T1.id, cronExpr: '*/5 * * * *', nextRunAt: T0 }, T0);
    expect(sched().tick()).toEqual([expect.objectContaining({ skipped: 'NOT_PUBLISHED', runId: null })]);
    expect(runs()).toHaveLength(0);
    expect(listSchedules(db)[0]).toMatchObject({ id: s.id, next_run_at: T0 + 5 * MIN, last_fired_at: null });
    publishWorkflow(db, T1.id, T0);
    db.prepare(`UPDATE schedules SET enabled = 0`).run();
    clock = T0 + 60 * MIN;
    expect(sched().tick()).toEqual([]);
  });
});
