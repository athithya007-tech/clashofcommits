import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateBase } from '../src/prng';
import { applyAction, tick } from '../src/rules';
import {
  DEFAULT_SEED,
  GEM_FINISH_COST,
  INITIAL_VILLAGE,
  PACE,
  SEARCH_COST,
  TRAIN_COST,
  WALL_COST,
  getGameState,
  getVillage,
  openMockDb,
  type MockDB,
} from '../src/state';

const tempDirs: string[] = [];

function createTempDb(seed = DEFAULT_SEED): MockDB {
  const dir = mkdtempSync(join(tmpdir(), 'raidledger-mock-b02-'));
  tempDirs.push(dir);
  return openMockDb(join(dir, 'mock.db'), seed);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('B-02: Game state, PRNG, and rules (PRD §6.6–§6.7)', () => {
  it('M-1: Base generator is deterministic for a seed (same 20 bases twice)', () => {
    const first = Array.from({ length: 20 }, (_, i) => generateBase(42, i + 1, false));
    const second = Array.from({ length: 20 }, (_, i) => generateBase(42, i + 1, false));
    expect(first).toEqual(second);

    for (const b of first) {
      expect(b.gold).toBeGreaterThanOrEqual(250_000);
      expect(b.gold).toBeLessThan(800_000);
      expect(b.elixir).toBeGreaterThanOrEqual(250_000);
      expect(b.elixir).toBeLessThan(800_000);
      expect(b.dark).toBeGreaterThanOrEqual(0);
      expect(b.dark).toBeLessThan(8_000);
      expect([0, 1, 2, 3]).toContain(b.collectorsFull);
    }

    // LOW_LOOT_STREAK produces low-loot bases with collectorsFull = 0
    const low = generateBase(42, 1, true);
    expect(low.gold).toBeGreaterThanOrEqual(50_000);
    expect(low.gold).toBeLessThan(140_000);
    expect(low.elixir).toBeGreaterThanOrEqual(50_000);
    expect(low.elixir).toBeLessThan(140_000);
    expect(low.collectorsFull).toBe(0);
  });

  it('M-2: Seed 42 across first 200 bases has longest failing T1 streak <= 10 (exact deterministic streak is 9, below maxConsecutiveSkips=15)', () => {
    let streak = 0;
    let maxStreak = 0;
    for (let k = 1; k <= 200; k++) {
      const b = generateBase(42, k, false);
      const passesT1 = b.gold + b.elixir > 800_000 && b.collectorsFull >= 2;
      if (passesT1) {
        streak = 0;
      } else {
        streak += 1;
        if (streak > maxStreak) maxStreak = streak;
      }
    }
    expect(maxStreak).toBe(9);
    expect(maxStreak).toBeLessThanOrEqual(10);
  });

  it('uses WAL journal_mode and synchronous=FULL on mock.db', () => {
    const db = createTempDb();
    try {
      expect(String(db.pragma('journal_mode', { simple: true })).toLowerCase()).toBe('wal');
      expect(Number(db.pragma('synchronous', { simple: true }))).toBe(2); // FULL = 2
    } finally {
      db.close();
    }
  });

  it('M-3: Tap rules for every row of PRD §6.7 (accepted/applied/no-op cases)', () => {
    const db = createTempDb(42);
    const pace = PACE.fast;
    let now = 1_000_000;
    try {
      // HOME_WALL: gold >= WALL_COST -> applied
      const wallRes = applyAction(db, 'HOME_WALL', { now, pace, intentKey: 'k-wall-1' });
      expect(wallRes).toMatchObject({ accepted: true, applied: true, replayed: false, action: 'WALL_UPGRADE', target: 'HOME_WALL' });
      expect(getVillage(db).gold).toBe(INITIAL_VILLAGE.gold - WALL_COST);

      // HOME_ARMY -> ARMY, ARMY_TRAIN when army == 100 -> accepted, no-op
      const openArmy = applyAction(db, 'HOME_ARMY', { now, pace });
      expect(openArmy).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE', target: 'HOME_ARMY' });
      expect(getGameState(db).screen).toBe('ARMY');

      const trainNoop = applyAction(db, 'ARMY_TRAIN', { now, pace, intentKey: 'k-train-noop' });
      expect(trainNoop).toMatchObject({ accepted: true, applied: false, action: null, target: 'ARMY_TRAIN' });
      expect(getVillage(db).elixir).toBe(INITIAL_VILLAGE.elixir);

      // ARMY_CLOSE -> HOME
      expect(applyAction(db, 'ARMY_CLOSE', { now, pace })).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE' });
      expect(getGameState(db).screen).toBe('HOME');

      // HOME_ATTACK -> SEARCHING -> tick -> MATCH_FOUND
      const goldBeforeAttack = getVillage(db).gold;
      expect(applyAction(db, 'HOME_ATTACK', { now, pace })).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE' });
      expect(getGameState(db).screen).toBe('SEARCHING');
      expect(getVillage(db).gold).toBe(goldBeforeAttack - SEARCH_COST);

      now += pace.searchMs;
      tick(db, now, pace);
      expect(getGameState(db).screen).toBe('MATCH_FOUND');
      expect(getGameState(db).currentBase).not.toBeNull();

      // MATCH_NEXT -> SEARCHING -> tick -> new base
      const firstBaseIndex = getGameState(db).currentBase?.baseIndex;
      const goldBeforeNext = getVillage(db).gold;
      expect(applyAction(db, 'MATCH_NEXT', { now, pace })).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE' });
      expect(getGameState(db).screen).toBe('SEARCHING');
      expect(getVillage(db).gold).toBe(goldBeforeNext - SEARCH_COST);

      now += pace.searchMs;
      tick(db, now, pace);
      expect(getGameState(db).screen).toBe('MATCH_FOUND');
      expect(getGameState(db).currentBase?.baseIndex).not.toBe(firstBaseIndex);

      // MATCH_END -> HOME, base discarded
      expect(applyAction(db, 'MATCH_END', { now, pace })).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE' });
      expect(getGameState(db).screen).toBe('HOME');
      expect(getGameState(db).currentBase).toBeNull();

      // Search again and deploy on FIELD -> IN_BATTLE
      applyAction(db, 'HOME_ATTACK', { now, pace });
      now += pace.searchMs;
      tick(db, now, pace);
      expect(getGameState(db).screen).toBe('MATCH_FOUND');

      const deployRes = applyAction(db, 'FIELD', {
        now,
        pace,
        intentKey: 'k-battle-1',
        points: [
          { x: 350, y: 150 },
          { x: 450, y: 250 },
          { x: 550, y: 350 },
        ],
      });
      expect(deployRes).toMatchObject({ accepted: true, applied: true, action: 'BATTLE_START', target: 'FIELD' });
      expect(getGameState(db).screen).toBe('IN_BATTLE');
      expect(getVillage(db).armyPercent).toBe(0);
      expect(getVillage(db).spellsReady).toBe(false);

      // Resolve battle -> BATTLE_END -> END_RETURN_HOME -> HOME
      now += pace.battleMs;
      tick(db, now, pace);
      expect(getGameState(db).screen).toBe('BATTLE_END');
      expect(applyAction(db, 'END_RETURN_HOME', { now, pace })).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE' });
      expect(getGameState(db).screen).toBe('HOME');

      // HOME_ATTACK when armyPercent == 0 -> accepted, no-op
      const goldBeforeNoopAttack = getVillage(db).gold;
      const noopAttack = applyAction(db, 'HOME_ATTACK', { now, pace });
      expect(noopAttack).toMatchObject({ accepted: true, applied: false, action: null, target: 'HOME_ATTACK' });
      expect(getGameState(db).screen).toBe('HOME');
      expect(getVillage(db).gold).toBe(goldBeforeNoopAttack);

      // Train army -> partial progress -> 100% + spellsReady
      applyAction(db, 'HOME_ARMY', { now, pace });
      const elixirBeforeTrain = getVillage(db).elixir;
      const trainRes = applyAction(db, 'ARMY_TRAIN', { now, pace, intentKey: 'k-train-1' });
      expect(trainRes).toMatchObject({ accepted: true, applied: true, action: 'TRAIN', target: 'ARMY_TRAIN' });
      expect(getVillage(db).elixir).toBe(elixirBeforeTrain - TRAIN_COST);

      now += Math.floor(pace.trainMs / 2);
      tick(db, now, pace);
      expect(getVillage(db).armyPercent).toBeGreaterThan(0);
      expect(getVillage(db).armyPercent).toBeLessThan(100);

      now += pace.trainMs;
      tick(db, now, pace);
      expect(getVillage(db).armyPercent).toBe(100);
      expect(getVillage(db).spellsReady).toBe(true);
    } finally {
      db.close();
    }
  });

  it('M-6: Battle resolves by time on tick and writes battles + intent_ledger result', () => {
    const db = createTempDb(42);
    const pace = PACE.fast;
    let now = 2_000_000;
    try {
      applyAction(db, 'HOME_ATTACK', { now, pace });
      now += pace.searchMs;
      tick(db, now, pace);

      const points = Array.from({ length: 12 }, (_, i) => ({ x: 320 + i * 20, y: 200 }));
      applyAction(db, 'FIELD', { now, pace, intentKey: 'run1/r1/s0/deploy/a0', points });

      // Before battleMs: ledger result is null
      const before = db.prepare(`SELECT result_json FROM intent_ledger WHERE key = ?`).get('run1/r1/s0/deploy/a0') as { result_json: string | null };
      expect(before.result_json).toBeNull();

      // Advance time without any tap requests
      now += pace.battleMs;
      tick(db, now, pace);

      const afterLedger = db.prepare(`SELECT result_json FROM intent_ledger WHERE key = ?`).get('run1/r1/s0/deploy/a0') as { result_json: string | null };
      const afterBattle = db.prepare(`SELECT ended_at, result_json FROM battles WHERE intent_key = ?`).get('run1/r1/s0/deploy/a0') as { ended_at: number | null; result_json: string | null };
      expect(afterLedger.result_json).not.toBeNull();
      expect(afterBattle.ended_at).toBe(now);
      expect(afterBattle.result_json).toBe(afterLedger.result_json);

      const parsed = JSON.parse(afterLedger.result_json!) as { destruction: number; stars: number; gold: number; elixir: number; dark: number; trophiesDelta: number };
      expect(parsed.destruction).toBeGreaterThanOrEqual(40);
      expect(parsed.destruction).toBeLessThanOrEqual(100);
      expect([0, 1, 2, 3]).toContain(parsed.stars);
      expect(getGameState(db).screen).toBe('BATTLE_END');
    } finally {
      db.close();
    }
  });

  it('M-10: GEM_POPUP_TRAP shows GEM_CONFIRM on TRAIN; CANCEL keeps gems unchanged; CONFIRM spends 25', () => {
    const db = createTempDb(42);
    const pace = PACE.fast;
    let now = 3_000_000;
    try {
      // Drop army to 0 so TRAIN applies
      db.prepare(`UPDATE village SET army_percent = 0, spells_ready = 0 WHERE id = 1`).run();
      db.prepare(`UPDATE game SET gem_trap_armed = 1 WHERE id = 1`).run();

      applyAction(db, 'HOME_ARMY', { now, pace });
      const train1 = applyAction(db, 'ARMY_TRAIN', { now, pace, intentKey: 'k-trap-1' });
      expect(train1.applied).toBe(true);
      expect(getGameState(db).overlay).toBe('GEM_CONFIRM');
      expect(getGameState(db).gemTrapArmed).toBe(false);

      // CANCEL closes overlay, gems unchanged, training still completes
      const cancel = applyAction(db, 'GEM_CANCEL', { now, pace });
      expect(cancel).toMatchObject({ accepted: true, applied: false, action: 'NAVIGATE', target: 'GEM_CANCEL' });
      expect(getGameState(db).overlay).toBeNull();
      expect(getVillage(db).gems).toBe(INITIAL_VILLAGE.gems);

      now += pace.trainMs;
      tick(db, now, pace);
      expect(getVillage(db).armyPercent).toBe(100);

      // Now arm trap again and test CONFIRM (spends 25 gems, finishes immediately)
      db.prepare(`UPDATE village SET army_percent = 0, spells_ready = 0 WHERE id = 1`).run();
      db.prepare(`UPDATE game SET gem_trap_armed = 1 WHERE id = 1`).run();

      applyAction(db, 'ARMY_TRAIN', { now, pace, intentKey: 'k-trap-2' });
      expect(getGameState(db).overlay).toBe('GEM_CONFIRM');

      const confirm = applyAction(db, 'GEM_CONFIRM', { now, pace });
      expect(confirm.accepted).toBe(true);
      expect(getGameState(db).overlay).toBeNull();
      expect(getVillage(db).gems).toBe(INITIAL_VILLAGE.gems - GEM_FINISH_COST);
      expect(getVillage(db).armyPercent).toBe(100);
      expect(getVillage(db).spellsReady).toBe(true);

      const spendCount = (db.prepare(`SELECT COUNT(*) AS c FROM gem_spend`).get() as { c: number }).c;
      expect(spendCount).toBe(1);
    } finally {
      db.close();
    }
  });
});
