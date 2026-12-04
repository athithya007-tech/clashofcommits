/**
 * Persistent game state in data/mock.db (WAL, synchronous=FULL) and local PRD §6.6 constants
 * (until shared/game-contract.ts is merged from Track 1).
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BaseState } from './prng';

export type MockDB = Database.Database;

// ---------------------------------------------------------------------------
// PRD §6.6 Game constants (local copy until shared/game-contract.ts lands)
// ---------------------------------------------------------------------------

export const FRAME_W = 960;
export const FRAME_H = 540;
export const WALL_COST = 500_000;
export const SEARCH_COST = 1_000;
export const TRAIN_COST = 150_000;
export const STORAGE_CAP = 8_000_000;
export const DARK_CAP = 200_000;
export const GEM_FINISH_COST = 25;

export const INITIAL_VILLAGE = {
  gold: 1_200_000,
  elixir: 1_100_000,
  dark: 20_000,
  gems: 500,
  trophies: 2150,
  armyPercent: 100,
  spellsReady: true,
} as const;

export interface PaceConfig {
  searchMs: number;
  battleMs: number;
  trainMs: number;
  reloadMs: number;
}

export const PACE: Record<'fast' | 'normal', PaceConfig> = {
  fast: { searchMs: 400, battleMs: 1500, trainMs: 1200, reloadMs: 500 },
  normal: { searchMs: 1500, battleMs: 6000, trainMs: 8000, reloadMs: 2000 },
};

export const DEFAULT_SEED = 42;

export type BaseScreenId = 'HOME' | 'ARMY' | 'SEARCHING' | 'MATCH_FOUND' | 'IN_BATTLE' | 'BATTLE_END';
export type OverlayId = 'CONNECTION_LOST' | 'RELOAD_POPUP' | 'GEM_CONFIRM';
export type ScreenId = BaseScreenId | OverlayId | 'UNKNOWN';

export type ButtonId =
  | 'HOME_ATTACK'
  | 'HOME_ARMY'
  | 'HOME_WALL'
  | 'ARMY_TRAIN'
  | 'ARMY_CLOSE'
  | 'MATCH_NEXT'
  | 'MATCH_END'
  | 'BATTLE_SURRENDER'
  | 'END_RETURN_HOME'
  | 'POPUP_RELOAD'
  | 'GEM_CONFIRM'
  | 'GEM_CANCEL';

export type TargetId = ButtonId | 'FIELD';
export type TapAction = 'BATTLE_START' | 'TRAIN' | 'WALL_UPGRADE' | 'NAVIGATE' | null;

export interface TapPoint {
  x: number;
  y: number;
}

export interface TapResponse {
  accepted: boolean;
  applied: boolean;
  replayed: boolean;
  action: TapAction;
  target: TargetId | null;
  result?: unknown;
}

export interface BattleResult {
  destruction: number;
  stars: 0 | 1 | 2 | 3;
  gold: number;
  elixir: number;
  dark: number;
  trophiesDelta: number;
}

export interface VillageState {
  gold: number;
  elixir: number;
  dark: number;
  gems: number;
  trophies: number;
  armyPercent: number;
  spellsReady: boolean;
}

export interface GameState {
  version: number;
  seed: number;
  baseIndex: number;
  screen: BaseScreenId;
  overlay: OverlayId | null;
  searchDoneAt: number | null;
  battleEndAt: number | null;
  battleIntentKey: string | null;
  battleDeployPoints: TapPoint[];
  battleBase: BaseState | null;
  battleBaseIndex: number | null;
  trainStartAt: number | null;
  trainDoneAt: number | null;
  reloadDoneAt: number | null;
  currentBase: BaseState | null;
  lastBattleResult: BattleResult | null;
  networkDownUntil: number;
  frozenUntil: number;
  lowLootRemaining: number;
  gemTrapArmed: boolean;
  battleDisconnectArmed: boolean;
  tapsRejectedWhileDown: number;
}

// ---------------------------------------------------------------------------
// Paths and pace helpers
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function defaultMockDbPath(): string {
  if (process.env.MOCK_DB) return resolve(process.env.MOCK_DB);
  const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(REPO_ROOT, 'data');
  return resolve(dataDir, 'mock.db');
}

export function resolvePace(): PaceConfig {
  return process.env.DEMO_PACE === 'normal' ? PACE.normal : PACE.fast;
}

// ---------------------------------------------------------------------------
// Schema & PRAGMAs (PRD §6.7–§6.8)
// ---------------------------------------------------------------------------

const PRAGMAS = [
  'journal_mode = WAL',
  'synchronous = FULL',
  'busy_timeout = 5000',
  'foreign_keys = ON',
] as const;

export const MOCK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS game (
  id                         INTEGER PRIMARY KEY CHECK (id = 1),
  version                    INTEGER NOT NULL DEFAULT 1,
  seed                       INTEGER NOT NULL,
  base_index                 INTEGER NOT NULL DEFAULT 0,
  screen                     TEXT NOT NULL CHECK (screen IN ('HOME','ARMY','SEARCHING','MATCH_FOUND','IN_BATTLE','BATTLE_END')),
  overlay                    TEXT CHECK (overlay IN ('CONNECTION_LOST','RELOAD_POPUP','GEM_CONFIRM') OR overlay IS NULL),
  search_done_at             INTEGER,
  battle_end_at              INTEGER,
  battle_intent_key          TEXT,
  battle_deploy_points_json  TEXT,
  battle_base_json           TEXT,
  battle_base_index          INTEGER,
  train_start_at             INTEGER,
  train_done_at              INTEGER,
  reload_done_at             INTEGER,
  current_base_json          TEXT,
  last_battle_result_json    TEXT,
  network_down_until         INTEGER NOT NULL DEFAULT 0,
  frozen_until               INTEGER NOT NULL DEFAULT 0,
  low_loot_remaining         INTEGER NOT NULL DEFAULT 0,
  gem_trap_armed             INTEGER NOT NULL DEFAULT 0,
  battle_disconnect_armed    INTEGER NOT NULL DEFAULT 0,
  taps_rejected_while_down   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS village (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  gold          INTEGER NOT NULL,
  elixir        INTEGER NOT NULL,
  dark          INTEGER NOT NULL,
  gems          INTEGER NOT NULL,
  trophies      INTEGER NOT NULL,
  army_percent  INTEGER NOT NULL,
  spells_ready  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS intent_ledger (
  key          TEXT PRIMARY KEY,
  action       TEXT NOT NULL CHECK (action IN ('BATTLE_START','TRAIN','WALL_UPGRADE')),
  target       TEXT NOT NULL,
  result_json  TEXT,
  applied_at   INTEGER NOT NULL,
  replay_hits  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS battles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_key  TEXT NOT NULL UNIQUE,
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  result_json TEXT
);

CREATE TABLE IF NOT EXISTS trains (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_key TEXT NOT NULL UNIQUE,
  at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wall_upgrades (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_key TEXT NOT NULL UNIQUE,
  at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS gem_spend (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS taps_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  x        INTEGER NOT NULL,
  y        INTEGER NOT NULL,
  target   TEXT,
  accepted INTEGER NOT NULL,
  applied  INTEGER NOT NULL,
  replayed INTEGER NOT NULL,
  key      TEXT
);
`;

export function withImmediateTx<T>(db: MockDB, fn: () => T): T {
  return db.transaction(fn).immediate();
}

function seedRowsIfMissing(db: MockDB, seed: number): void {
  withImmediateTx(db, () => {
    db.prepare(
      `INSERT OR IGNORE INTO game (id, version, seed, base_index, screen, overlay)
       VALUES (1, 1, ?, 0, 'HOME', NULL)`,
    ).run(seed);

    db.prepare(
      `INSERT OR IGNORE INTO village (id, gold, elixir, dark, gems, trophies, army_percent, spells_ready)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      INITIAL_VILLAGE.gold,
      INITIAL_VILLAGE.elixir,
      INITIAL_VILLAGE.dark,
      INITIAL_VILLAGE.gems,
      INITIAL_VILLAGE.trophies,
      INITIAL_VILLAGE.armyPercent,
      INITIAL_VILLAGE.spellsReady ? 1 : 0,
    );
  });
}

/** Open or create mock.db with WAL + synchronous=FULL and seed singleton rows if empty. */
export function openMockDb(dbPath: string = defaultMockDbPath(), seed: number = DEFAULT_SEED): MockDB {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  for (const p of PRAGMAS) db.pragma(p);
  db.exec(MOCK_SCHEMA_SQL);
  seedRowsIfMissing(db, seed);
  return db;
}

/** Wipe all mock.db state and re-seed INITIAL_VILLAGE + clean HOME screen. */
export function resetMockDb(db: MockDB, seed: number = DEFAULT_SEED): void {
  withImmediateTx(db, () => {
    db.exec(`
      DELETE FROM taps_log;
      DELETE FROM gem_spend;
      DELETE FROM wall_upgrades;
      DELETE FROM trains;
      DELETE FROM battles;
      DELETE FROM intent_ledger;
      DELETE FROM village;
      DELETE FROM game;
    `);
    db.prepare(
      `INSERT INTO game (id, version, seed, base_index, screen, overlay)
       VALUES (1, 1, ?, 0, 'HOME', NULL)`,
    ).run(seed);
    db.prepare(
      `INSERT INTO village (id, gold, elixir, dark, gems, trophies, army_percent, spells_ready)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      INITIAL_VILLAGE.gold,
      INITIAL_VILLAGE.elixir,
      INITIAL_VILLAGE.dark,
      INITIAL_VILLAGE.gems,
      INITIAL_VILLAGE.trophies,
      INITIAL_VILLAGE.armyPercent,
      INITIAL_VILLAGE.spellsReady ? 1 : 0,
    );
  });
}

/** PRD §6.7 restart behaviour: if the game process starts with screen != HOME and no overlay, show RELOAD_POPUP. */
export function applyRestartOverlay(db: MockDB): void {
  withImmediateTx(db, () => {
    const row = db.prepare(`SELECT screen, overlay FROM game WHERE id = 1`).get() as {
      screen: BaseScreenId;
      overlay: OverlayId | null;
    };
    if (row.screen !== 'HOME' && row.overlay === null) {
      db.prepare(`UPDATE game SET overlay = 'RELOAD_POPUP', version = version + 1 WHERE id = 1`).run();
    }
  });
}

interface RawGameRow {
  version: number;
  seed: number;
  base_index: number;
  screen: BaseScreenId;
  overlay: OverlayId | null;
  search_done_at: number | null;
  battle_end_at: number | null;
  battle_intent_key: string | null;
  battle_deploy_points_json: string | null;
  battle_base_json: string | null;
  battle_base_index: number | null;
  train_start_at: number | null;
  train_done_at: number | null;
  reload_done_at: number | null;
  current_base_json: string | null;
  last_battle_result_json: string | null;
  network_down_until: number;
  frozen_until: number;
  low_loot_remaining: number;
  gem_trap_armed: number;
  battle_disconnect_armed: number;
  taps_rejected_while_down: number;
}

export function getGameState(db: MockDB): GameState {
  const row = db.prepare(`SELECT * FROM game WHERE id = 1`).get() as RawGameRow;
  return {
    version: row.version,
    seed: row.seed,
    baseIndex: row.base_index,
    screen: row.screen,
    overlay: row.overlay,
    searchDoneAt: row.search_done_at,
    battleEndAt: row.battle_end_at,
    battleIntentKey: row.battle_intent_key,
    battleDeployPoints: row.battle_deploy_points_json ? (JSON.parse(row.battle_deploy_points_json) as TapPoint[]) : [],
    battleBase: row.battle_base_json ? (JSON.parse(row.battle_base_json) as BaseState) : null,
    battleBaseIndex: row.battle_base_index,
    trainStartAt: row.train_start_at,
    trainDoneAt: row.train_done_at,
    reloadDoneAt: row.reload_done_at,
    currentBase: row.current_base_json ? (JSON.parse(row.current_base_json) as BaseState) : null,
    lastBattleResult: row.last_battle_result_json ? (JSON.parse(row.last_battle_result_json) as BattleResult) : null,
    networkDownUntil: row.network_down_until,
    frozenUntil: row.frozen_until,
    lowLootRemaining: row.low_loot_remaining,
    gemTrapArmed: row.gem_trap_armed === 1,
    battleDisconnectArmed: row.battle_disconnect_armed === 1,
    tapsRejectedWhileDown: row.taps_rejected_while_down,
  };
}

interface RawVillageRow {
  gold: number;
  elixir: number;
  dark: number;
  gems: number;
  trophies: number;
  army_percent: number;
  spells_ready: number;
}

export function getVillage(db: MockDB): VillageState {
  const row = db.prepare(`SELECT gold, elixir, dark, gems, trophies, army_percent, spells_ready FROM village WHERE id = 1`).get() as RawVillageRow;
  return {
    gold: row.gold,
    elixir: row.elixir,
    dark: row.dark,
    gems: row.gems,
    trophies: row.trophies,
    armyPercent: row.army_percent,
    spellsReady: row.spells_ready === 1,
  };
}
