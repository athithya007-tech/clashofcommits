/**
 * Idempotency ledger, tap audit logging, and evidence aggregation (PRD §6.7–§6.8).
 */
import {
  getGameState,
  getVillage,
  withImmediateTx,
  type MockDB,
  type TapAction,
  type TapResponse,
  type TargetId,
  type VillageState,
} from './state';

export interface LedgerEntry {
  key: string;
  action: 'BATTLE_START' | 'TRAIN' | 'WALL_UPGRADE';
  appliedAt: number;
  result: unknown;
}

export type LedgerLookupResponse = { found: false } | { found: true; entry: LedgerEntry };

export interface Evidence {
  village: VillageState;
  totals: {
    battles: number;
    trains: number;
    wallUpgrades: number;
    gemsSpent: number;
    tapsAccepted: number;
    tapsIgnored: number;
    tapsRejectedWhileDown: number;
    duplicateIntentsBlocked: number;
  };
  battles: Array<{ intentKey: string; startedAt: number; endedAt: number | null; result: unknown }>;
  trains: Array<{ intentKey: string; at: number }>;
  wallUpgrades: Array<{ intentKey: string; at: number }>;
  recentTaps: Array<{
    at: number;
    x: number;
    y: number;
    target: string | null;
    accepted: boolean;
    applied: boolean;
    replayed: boolean;
    key: string | null;
  }>;
}

interface RawLedgerRow {
  key: string;
  action: 'BATTLE_START' | 'TRAIN' | 'WALL_UPGRADE';
  target: TargetId;
  result_json: string | null;
  applied_at: number;
}

export function lookupLedger(db: MockDB, key: string): LedgerLookupResponse {
  const row = db
    .prepare(`SELECT key, action, target, result_json, applied_at FROM intent_ledger WHERE key = ?`)
    .get(key) as RawLedgerRow | undefined;
  if (!row) return { found: false };
  return {
    found: true,
    entry: {
      key: row.key,
      action: row.action,
      appliedAt: row.applied_at,
      result: row.result_json === null ? null : (JSON.parse(row.result_json) as unknown),
    },
  };
}

/**
 * If key already exists in intent_ledger: do nothing to game state, increment replay_hits,
 * and return the replayed TapResponse. Otherwise return null.
 */
export function tryReplayIntent(db: MockDB, key: string): TapResponse | null {
  return withImmediateTx(db, () => {
    const row = db
      .prepare(`SELECT key, action, target, result_json FROM intent_ledger WHERE key = ?`)
      .get(key) as Omit<RawLedgerRow, 'applied_at'> | undefined;
    if (!row) return null;
    db.prepare(`UPDATE intent_ledger SET replay_hits = replay_hits + 1 WHERE key = ?`).run(key);
    return {
      accepted: true,
      applied: false,
      replayed: true,
      action: row.action as TapAction,
      target: row.target,
      result: row.result_json === null ? null : (JSON.parse(row.result_json) as unknown),
    };
  });
}

export function logTap(
  db: MockDB,
  entry: {
    at: number;
    x: number;
    y: number;
    target: TargetId | null;
    accepted: boolean;
    applied: boolean;
    replayed: boolean;
    key: string | null;
  },
): void {
  withImmediateTx(db, () => {
    db.prepare(
      `INSERT INTO taps_log (at, x, y, target, accepted, applied, replayed, key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.at,
      entry.x,
      entry.y,
      entry.target,
      entry.accepted ? 1 : 0,
      entry.applied ? 1 : 0,
      entry.replayed ? 1 : 0,
      entry.key,
    );
  });
}

export function recordTapRejectedWhileDown(db: MockDB): void {
  withImmediateTx(db, () => {
    db.prepare(`UPDATE game SET taps_rejected_while_down = taps_rejected_while_down + 1 WHERE id = 1`).run();
  });
}

export function getEvidence(db: MockDB): Evidence {
  const village = getVillage(db);
  const game = getGameState(db);

  const battlesCount = (db.prepare(`SELECT COUNT(*) AS c FROM battles`).get() as { c: number }).c;
  const trainsCount = (db.prepare(`SELECT COUNT(*) AS c FROM trains`).get() as { c: number }).c;
  const wallsCount = (db.prepare(`SELECT COUNT(*) AS c FROM wall_upgrades`).get() as { c: number }).c;
  const gemsSpent = (db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM gem_spend`).get() as { s: number }).s;
  const tapsAccepted = (db.prepare(`SELECT COUNT(*) AS c FROM taps_log WHERE accepted = 1`).get() as { c: number }).c;
  const tapsIgnored = (db.prepare(`SELECT COUNT(*) AS c FROM taps_log WHERE accepted = 0`).get() as { c: number }).c;
  const duplicateIntentsBlocked = (
    db.prepare(`SELECT COALESCE(SUM(replay_hits), 0) AS s FROM intent_ledger`).get() as { s: number }
  ).s;

  const battles = (
    db
      .prepare(`SELECT intent_key, started_at, ended_at, result_json FROM battles ORDER BY id DESC LIMIT 50`)
      .all() as Array<{ intent_key: string; started_at: number; ended_at: number | null; result_json: string | null }>
  ).map((b) => ({
    intentKey: b.intent_key,
    startedAt: b.started_at,
    endedAt: b.ended_at,
    result: b.result_json === null ? null : (JSON.parse(b.result_json) as unknown),
  }));

  const trains = (
    db.prepare(`SELECT intent_key, at FROM trains ORDER BY id DESC LIMIT 50`).all() as Array<{
      intent_key: string;
      at: number;
    }>
  ).map((t) => ({ intentKey: t.intent_key, at: t.at }));

  const wallUpgrades = (
    db.prepare(`SELECT intent_key, at FROM wall_upgrades ORDER BY id DESC LIMIT 50`).all() as Array<{
      intent_key: string;
      at: number;
    }>
  ).map((w) => ({ intentKey: w.intent_key, at: w.at }));

  const recentTaps = (
    db
      .prepare(`SELECT at, x, y, target, accepted, applied, replayed, key FROM taps_log ORDER BY id DESC LIMIT 30`)
      .all() as Array<{
      at: number;
      x: number;
      y: number;
      target: string | null;
      accepted: number;
      applied: number;
      replayed: number;
      key: string | null;
    }>
  ).map((r) => ({
    at: r.at,
    x: r.x,
    y: r.y,
    target: r.target,
    accepted: r.accepted === 1,
    applied: r.applied === 1,
    replayed: r.replayed === 1,
    key: r.key,
  }));

  return {
    village,
    totals: {
      battles: battlesCount,
      trains: trainsCount,
      wallUpgrades: wallsCount,
      gemsSpent,
      tapsAccepted,
      tapsIgnored,
      tapsRejectedWhileDown: game.tapsRejectedWhileDown,
      duplicateIntentsBlocked,
    },
    battles,
    trains,
    wallUpgrades,
    recentTaps,
  };
}
