/** Read models (events), worker + boot bookkeeping, and one-shot engine chaos flags. Part of the repo layer (see ../repo.ts). */
import { type ChaosEffect, type ChaosPoint, type EventType, type NodeKind } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendEvent, type EventInput, type WorkerIdent } from './core';
import { type ChaosFlagRow, type EventRow } from './rows';

// ---------------------------------------------------------------------------
// Events (reads)
// ---------------------------------------------------------------------------

export interface StoredEvent {
  id: number;
  type: EventType;
  runId: string | null;
  raidIndex: number | null;
  nodeId: string | null;
  workerPid: number | null;
  serverPid: number | null;
  epoch: number | null;
  at: number;
  payload: unknown;
}

const toEvent = (r: EventRow): StoredEvent => ({
  id: r.id,
  type: r.event_type,
  runId: r.run_id,
  raidIndex: r.raid_index,
  nodeId: r.node_id,
  workerPid: r.worker_pid,
  serverPid: r.server_pid,
  epoch: r.lease_epoch,
  at: r.created_at,
  payload: JSON.parse(r.payload_json) as unknown,
});

/** Events with id > after, ascending; filtered by run when runId is given. */
export function getEvents(db: DB, q: { runId?: string; after?: number; limit?: number }): StoredEvent[] {
  const after = q.after ?? 0;
  const limit = q.limit ?? 10_000;
  const rows = (
    q.runId !== undefined
      ? db.prepare(`SELECT * FROM execution_events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?`).all(q.runId, after, limit)
      : db.prepare(`SELECT * FROM execution_events WHERE id > ? ORDER BY id LIMIT ?`).all(after, limit)
  ) as EventRow[];
  return rows.map(toEvent);
}

/** Append one event in its own tx (worker / server lifecycle facts that change no other row). */
export function recordEvent(db: DB, e: EventInput): number {
  return withImmediateTx(db, () => appendEvent(db, e));
}

// ---------------------------------------------------------------------------
// Workers, server boots
// ---------------------------------------------------------------------------

export function registerWorker(db: DB, worker: WorkerIdent, now: number = Date.now()): void {
  withImmediateTx(db, () => {
    db.prepare(
      `INSERT INTO workers (id, pid, started_at, heartbeat_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at, heartbeat_at = excluded.heartbeat_at`,
    ).run(worker.workerId, worker.pid, now, now);
    appendEvent(db, { type: 'WORKER_STARTED', workerPid: worker.pid, payload: { workerId: worker.workerId, pid: worker.pid }, now });
  });
}

export function touchWorker(db: DB, workerId: string, now: number = Date.now()): void {
  db.prepare(`UPDATE workers SET heartbeat_at = ? WHERE id = ?`).run(now, workerId);
}

/** Insert a server_boots row and SERVER_BOOTED in one tx; returns the boot id and the boot count. */
export function recordServerBoot(db: DB, pid: number, now: number = Date.now(), recoveredRuns = 0): { bootId: number; bootCount: number } {
  return withImmediateTx(db, () => {
    const bootId = Number(
      db.prepare(`INSERT INTO server_boots (pid, booted_at, recovered_runs) VALUES (?, ?, ?)`).run(pid, now, recoveredRuns).lastInsertRowid,
    );
    const bootCount = db.prepare(`SELECT COUNT(*) FROM server_boots`).pluck().get() as number;
    appendEvent(db, { type: 'SERVER_BOOTED', serverPid: pid, payload: { bootId, bootCount, pid, recoveredRuns }, now });
    return { bootId, bootCount };
  });
}

// ---------------------------------------------------------------------------
// One-shot engine chaos (§5.1 chaos_flags)
// ---------------------------------------------------------------------------

export function addChaosFlag(
  db: DB,
  f: { point: ChaosPoint; raidIndex?: number | null; nodeKind?: NodeKind | null; effect: ChaosEffect },
  now: number = Date.now(),
): number {
  return withImmediateTx(db, () =>
    Number(
      db.prepare(`INSERT INTO chaos_flags (point, raid_index, node_kind, effect, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(f.point, f.raidIndex ?? null, f.nodeKind ?? null, f.effect, now).lastInsertRowid,
    ),
  );
}

export function listChaosFlags(db: DB): ChaosFlagRow[] {
  return db.prepare(`SELECT * FROM chaos_flags ORDER BY id`).all() as ChaosFlagRow[];
}

export function deleteChaosFlag(db: DB, id: number): boolean {
  return withImmediateTx(db, () => db.prepare(`DELETE FROM chaos_flags WHERE id = ?`).run(id).changes === 1);
}

/**
 * Find the oldest flag matching (point, raid or any, node kind or any) and DELETE it in a committed tx
 * before returning it, so the chaos fires at most once even if the process dies right after.
 */
export function takeChaosFlag(db: DB, at: { point: ChaosPoint; raidIndex: number; nodeKind: NodeKind }): ChaosFlagRow | null {
  return withImmediateTx(db, () => {
    const flag = db
      .prepare(
        `SELECT * FROM chaos_flags
          WHERE point = ? AND (raid_index IS NULL OR raid_index = ?) AND (node_kind IS NULL OR node_kind = ?)
          ORDER BY id LIMIT 1`,
      )
      .get(at.point, at.raidIndex, at.nodeKind) as ChaosFlagRow | undefined;
    if (!flag) return null;
    db.prepare(`DELETE FROM chaos_flags WHERE id = ?`).run(flag.id);
    return flag;
  });
}

/** Typed JSON column parse for read models. */
export function parseJson<T>(s: string | null): T | null {
  return s === null ? null : (JSON.parse(s) as T);
}
