/**
 * Engine-side crash points (SPEC.md §6.4 step 3). One-shot: the flag is deleted in a committed
 * transaction BEFORE the process kills itself, so the next worker does not crash again.
 */
import type { CrashFlag, CrashPoint } from '../../shared/types';
import { withImmediateTx, type DB } from './db';
import { appendEvent, type LeaseCtx } from './repo';

export function setCrashFlag(db: DB, nodeId: string, point: CrashPoint = 'AFTER_EFFECT_BEFORE_CHECKPOINT'): CrashFlag[] {
  db.prepare(`INSERT INTO chaos_flags (node_id, point) VALUES (?, ?) ON CONFLICT(node_id) DO UPDATE SET point = excluded.point`).run(
    nodeId,
    point,
  );
  return listCrashFlags(db);
}

export function clearCrashFlag(db: DB, nodeId: string): CrashFlag[] {
  db.prepare(`DELETE FROM chaos_flags WHERE node_id = ?`).run(nodeId);
  return listCrashFlags(db);
}

export function listCrashFlags(db: DB): CrashFlag[] {
  const rows = db.prepare(`SELECT node_id, point FROM chaos_flags ORDER BY node_id`).all() as { node_id: string; point: CrashPoint }[];
  return rows.map((r) => ({ nodeId: r.node_id, point: r.point }));
}

/** Real SIGKILL of the current process, then block so no further JS (e.g. the checkpoint) can run. */
export function killSelf(): never {
  process.kill(process.pid, 'SIGKILL');
  // SIGKILL is not catchable, but delivery can lag a moment on POSIX: park the thread until it lands.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
  process.exit(137); // unreachable in practice
}

/**
 * If a crash flag exists for (point, nodeId): delete it + record CHAOS_CRASH_TRIGGERED (one committed tx),
 * then kill this process. `kill` is injectable for unit tests.
 */
export function maybeCrash(db: DB, point: CrashPoint, nodeId: string, ctx: LeaseCtx, kill: () => void = killSelf): boolean {
  const triggered = withImmediateTx(db, () => {
    const del = db.prepare(`DELETE FROM chaos_flags WHERE node_id = ? AND point = ?`).run(nodeId, point);
    if (del.changes === 0) return false;
    appendEvent(db, {
      runId: ctx.runId,
      type: 'CHAOS_CRASH_TRIGGERED',
      nodeId,
      workerId: ctx.workerId,
      workerPid: ctx.pid,
      epoch: ctx.epoch,
      payload: { point },
    });
    return true;
  });
  if (triggered) kill();
  return triggered;
}
