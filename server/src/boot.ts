/**
 * Boot recovery (PRD.md v1.1 §7.10), runs in the API process before `listen`.
 *
 * 1. Insert a server_boots row; emit SERVER_BOOTED { pid, bootCount }.
 * 2. Every run in RUNNING or WAITING(NETWORK) gets lease_expires_at = 0, so it is claimable immediately. The previous
 *    server's worker is dead by construction (IPC disconnect / PARENT_PID check); if one survived, it is fenced anyway,
 *    because the next claim increments lease_epoch. LEASE_RECLAIMED is emitted by that normal claim.
 */
import { withImmediateTx, type DB } from './db';
import { recordServerBoot } from './repo';

export interface BootResult {
  bootId: number;
  bootCount: number;
  bootedAt: number;
  recoveredRuns: string[];
}

export function bootRecovery(db: DB, pid: number = process.pid, now: number = Date.now()): BootResult {
  const recoveredRuns = withImmediateTx(db, () => {
    const ids = db
      .prepare(
        `SELECT id FROM workflow_runs
          WHERE status = 'RUNNING' OR (status = 'WAITING' AND wait_reason = 'NETWORK')
          ORDER BY created_at`,
      )
      .pluck()
      .all() as string[];
    db.prepare(
      `UPDATE workflow_runs SET lease_expires_at = 0
        WHERE status = 'RUNNING' OR (status = 'WAITING' AND wait_reason = 'NETWORK')`,
    ).run();
    return ids;
  });
  const { bootId, bootCount } = recordServerBoot(db, pid, now, recoveredRuns.length);
  return { bootId, bootCount, bootedAt: now, recoveredRuns };
}

/** The current boot (latest server_boots row), for /api/system. */
export function currentBoot(db: DB): { bootCount: number; bootedAt: number } | null {
  const row = db.prepare(`SELECT COUNT(*) AS n, MAX(booted_at) AS at FROM server_boots`).get() as { n: number; at: number | null };
  return row.n > 0 && row.at !== null ? { bootCount: row.n, bootedAt: row.at } : null;
}
