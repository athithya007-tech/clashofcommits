/**
 * Deterministic game rules and timer progression (PRD §6.7).
 */
import { basePrng, generateBase } from './prng';
import {
  DARK_CAP,
  GEM_FINISH_COST,
  SEARCH_COST,
  STORAGE_CAP,
  TRAIN_COST,
  WALL_COST,
  getGameState,
  getVillage,
  withImmediateTx,
  type BattleResult,
  type MockDB,
  type PaceConfig,
  type TapPoint,
  type TapResponse,
  type TargetId,
} from './state';

/**
 * Advance all absolute-timestamp timers (network down, freeze, reload, search, training, battle).
 * Safe to call on every HTTP request and on the 100 ms interval.
 */
export function tick(db: MockDB, now: number, pace: PaceConfig): void {
  withImmediateTx(db, () => {
    const g = getGameState(db);
    const v = getVillage(db);
    let dirty = false;

    // 1. Network-down expiry -> CONNECTION_LOST overlay
    if (g.networkDownUntil > 0 && now >= g.networkDownUntil) {
      db.prepare(`UPDATE game SET network_down_until = 0, overlay = 'CONNECTION_LOST' WHERE id = 1`).run();
      g.networkDownUntil = 0;
      g.overlay = 'CONNECTION_LOST';
      dirty = true;
    }

    // 2. Freeze expiry
    if (g.frozenUntil > 0 && now >= g.frozenUntil) {
      db.prepare(`UPDATE game SET frozen_until = 0 WHERE id = 1`).run();
      g.frozenUntil = 0;
      dirty = true;
    }

    // 3. Reload completion -> clear overlay and go HOME (running battle keeps resolving)
    if (g.reloadDoneAt !== null && now >= g.reloadDoneAt) {
      db.prepare(
        `UPDATE game SET reload_done_at = NULL, overlay = NULL, screen = 'HOME', current_base_json = NULL WHERE id = 1`,
      ).run();
      g.reloadDoneAt = null;
      g.overlay = null;
      g.screen = 'HOME';
      g.currentBase = null;
      dirty = true;
    }

    // 4. Search completion -> generate next base, transition to MATCH_FOUND
    if (g.screen === 'SEARCHING' && g.searchDoneAt !== null && now >= g.searchDoneAt) {
      const nextBaseIndex = g.baseIndex + 1;
      const isLowLoot = g.lowLootRemaining > 0;
      const nextLowLoot = isLowLoot ? g.lowLootRemaining - 1 : 0;
      const base = generateBase(g.seed, nextBaseIndex, isLowLoot);
      db.prepare(
        `UPDATE game
         SET base_index = ?, low_loot_remaining = ?, screen = 'MATCH_FOUND', search_done_at = NULL, current_base_json = ?
         WHERE id = 1`,
      ).run(nextBaseIndex, nextLowLoot, JSON.stringify(base));
      g.baseIndex = nextBaseIndex;
      g.lowLootRemaining = nextLowLoot;
      g.screen = 'MATCH_FOUND';
      g.searchDoneAt = null;
      g.currentBase = base;
      dirty = true;
    }

    // 5. Training progress
    if (g.trainDoneAt !== null) {
      if (now >= g.trainDoneAt) {
        db.prepare(`UPDATE village SET army_percent = 100, spells_ready = 1 WHERE id = 1`).run();
        db.prepare(`UPDATE game SET train_start_at = NULL, train_done_at = NULL WHERE id = 1`).run();
        v.armyPercent = 100;
        v.spellsReady = true;
        g.trainStartAt = null;
        g.trainDoneAt = null;
        dirty = true;
      } else {
        const start = g.trainStartAt ?? Math.max(0, g.trainDoneAt - pace.trainMs);
        const total = Math.max(1, g.trainDoneAt - start);
        const elapsed = Math.max(0, now - start);
        const pct = Math.min(99, Math.floor((100 * elapsed) / total));
        if (pct !== v.armyPercent) {
          db.prepare(`UPDATE village SET army_percent = ? WHERE id = 1`).run(pct);
          v.armyPercent = pct;
          dirty = true;
        }
      }
    }

    // 6. Battle resolution (happens at battle_end_at even if no one is looking or overlay is up)
    if (g.battleEndAt !== null && now >= g.battleEndAt && g.battleBase !== null && g.battleBaseIndex !== null) {
      const rb = basePrng(g.seed, g.battleBaseIndex);
      const p = g.battleDeployPoints.length;
      const destruction = Math.min(100, 40 + 4 * p + Math.floor(rb() * 20));
      const stars: 0 | 1 | 2 | 3 = destruction === 100 ? 3 : destruction >= 75 ? 2 : destruction >= 50 ? 1 : 0;

      const rawGold = Math.floor(g.battleBase.gold * (destruction / 100) * 0.9);
      const rawElixir = Math.floor(g.battleBase.elixir * (destruction / 100) * 0.9);
      const rawDark = Math.floor(g.battleBase.dark * (destruction / 100) * 0.9);

      const newGold = Math.min(STORAGE_CAP, v.gold + rawGold);
      const newElixir = Math.min(STORAGE_CAP, v.elixir + rawElixir);
      const newDark = Math.min(DARK_CAP, v.dark + rawDark);
      const lootGold = Math.max(0, newGold - v.gold);
      const lootElixir = Math.max(0, newElixir - v.elixir);
      const lootDark = Math.max(0, newDark - v.dark);
      const trophiesDelta = stars >= 1 ? 8 + 4 * stars : -10;
      const newTrophies = Math.max(0, v.trophies + trophiesDelta);

      const result: BattleResult = {
        destruction,
        stars,
        gold: lootGold,
        elixir: lootElixir,
        dark: lootDark,
        trophiesDelta,
      };
      const resultJson = JSON.stringify(result);

      db.prepare(`UPDATE village SET gold = ?, elixir = ?, dark = ?, trophies = ? WHERE id = 1`).run(
        newGold,
        newElixir,
        newDark,
        newTrophies,
      );

      if (g.battleIntentKey) {
        db.prepare(`UPDATE battles SET ended_at = ?, result_json = ? WHERE intent_key = ?`).run(
          now,
          resultJson,
          g.battleIntentKey,
        );
        db.prepare(`UPDATE intent_ledger SET result_json = ? WHERE key = ?`).run(resultJson, g.battleIntentKey);
      }

      const nextScreen = g.screen === 'IN_BATTLE' ? 'BATTLE_END' : g.screen;
      db.prepare(
        `UPDATE game
         SET screen = ?, last_battle_result_json = ?,
             battle_end_at = NULL, battle_intent_key = NULL,
             battle_deploy_points_json = NULL, battle_base_json = NULL, battle_base_index = NULL
         WHERE id = 1`,
      ).run(nextScreen, resultJson);
      dirty = true;
    }

    if (dirty) {
      db.prepare(`UPDATE game SET version = version + 1 WHERE id = 1`).run();
    }
  });
}

export interface ActionOptions {
  now: number;
  pace: PaceConfig;
  intentKey?: string;
  points?: TapPoint[];
}

/**
 * Apply a hit target according to PRD §6.7.
 * Caller is responsible for hit-testing against the active screen/overlay and checking freeze/network-down.
 * Idempotency-Key deduplication for irreversible actions is handled atomically inside this transaction.
 */
export function applyAction(db: MockDB, target: TargetId, opts: ActionOptions): TapResponse {
  const { now, pace, intentKey, points } = opts;

  return withImmediateTx(db, (): TapResponse => {
    const g = getGameState(db);
    const v = getVillage(db);

    const recordIntent = (action: 'BATTLE_START' | 'TRAIN' | 'WALL_UPGRADE', result: unknown): void => {
      if (!intentKey) return;
      db.prepare(
        `INSERT INTO intent_ledger (key, action, target, result_json, applied_at, replay_hits)
         VALUES (?, ?, ?, ?, ?, 0)`,
      ).run(intentKey, action, target, result === null ? null : JSON.stringify(result), now);
    };

    const bumpVersion = (): void => {
      db.prepare(`UPDATE game SET version = version + 1 WHERE id = 1`).run();
    };

    switch (target) {
      case 'HOME_ATTACK': {
        if (g.screen !== 'HOME' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        if (v.armyPercent === 100 && v.gold >= SEARCH_COST) {
          db.prepare(`UPDATE village SET gold = gold - ? WHERE id = 1`).run(SEARCH_COST);
          db.prepare(`UPDATE game SET screen = 'SEARCHING', search_done_at = ? WHERE id = 1`).run(now + pace.searchMs);
          bumpVersion();
          return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
        }
        return { accepted: true, applied: false, replayed: false, action: null, target };
      }

      case 'HOME_ARMY': {
        if (g.screen !== 'HOME' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET screen = 'ARMY' WHERE id = 1`).run();
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'ARMY_CLOSE': {
        if (g.screen !== 'ARMY' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET screen = 'HOME' WHERE id = 1`).run();
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'HOME_WALL': {
        if (g.screen !== 'HOME' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        if (v.gold < WALL_COST) {
          return { accepted: true, applied: false, replayed: false, action: null, target };
        }
        const newGold = v.gold - WALL_COST;
        db.prepare(`UPDATE village SET gold = ? WHERE id = 1`).run(newGold);
        const wallKey = intentKey ?? `wall:${now}:${g.version}`;
        db.prepare(`INSERT INTO wall_upgrades (intent_key, at) VALUES (?, ?)`).run(wallKey, now);
        const result = { goldAfter: newGold, cost: WALL_COST };
        recordIntent('WALL_UPGRADE', result);
        bumpVersion();
        return { accepted: true, applied: true, replayed: false, action: 'WALL_UPGRADE', target, result };
      }

      case 'ARMY_TRAIN': {
        if (g.screen !== 'ARMY' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        if (v.armyPercent >= 100 || v.elixir < TRAIN_COST) {
          return { accepted: true, applied: false, replayed: false, action: null, target };
        }
        const newElixir = v.elixir - TRAIN_COST;
        db.prepare(`UPDATE village SET elixir = ? WHERE id = 1`).run(newElixir);
        const trainDoneAt = now + pace.trainMs;
        const nextOverlay = g.gemTrapArmed ? 'GEM_CONFIRM' : null;
        db.prepare(
          `UPDATE game SET train_start_at = ?, train_done_at = ?, overlay = ?, gem_trap_armed = 0 WHERE id = 1`,
        ).run(now, trainDoneAt, nextOverlay);
        const trainKey = intentKey ?? `train:${now}:${g.version}`;
        db.prepare(`INSERT INTO trains (intent_key, at) VALUES (?, ?)`).run(trainKey, now);
        const result = { elixirAfter: newElixir, trainDoneAt };
        recordIntent('TRAIN', result);
        bumpVersion();
        return { accepted: true, applied: true, replayed: false, action: 'TRAIN', target, result };
      }

      case 'GEM_CONFIRM': {
        if (g.overlay !== 'GEM_CONFIRM') {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(
          `UPDATE village SET gems = MAX(0, gems - ?), army_percent = 100, spells_ready = 1 WHERE id = 1`,
        ).run(GEM_FINISH_COST);
        db.prepare(`UPDATE game SET overlay = NULL, train_start_at = NULL, train_done_at = NULL WHERE id = 1`).run();
        db.prepare(`INSERT INTO gem_spend (amount, reason, at) VALUES (?, 'GEM_CONFIRM', ?)`).run(GEM_FINISH_COST, now);
        bumpVersion();
        return { accepted: true, applied: true, replayed: false, action: 'NAVIGATE', target };
      }

      case 'GEM_CANCEL': {
        if (g.overlay !== 'GEM_CONFIRM') {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET overlay = NULL WHERE id = 1`).run();
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'MATCH_NEXT': {
        if (g.screen !== 'MATCH_FOUND' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        if (v.gold < SEARCH_COST) {
          return { accepted: true, applied: false, replayed: false, action: null, target };
        }
        db.prepare(`UPDATE village SET gold = gold - ? WHERE id = 1`).run(SEARCH_COST);
        db.prepare(
          `UPDATE game SET screen = 'SEARCHING', search_done_at = ?, current_base_json = NULL WHERE id = 1`,
        ).run(now + pace.searchMs);
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'MATCH_END': {
        if (g.screen !== 'MATCH_FOUND' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET screen = 'HOME', current_base_json = NULL WHERE id = 1`).run();
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'FIELD': {
        if (g.screen !== 'MATCH_FOUND' || g.overlay !== null || g.currentBase === null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        const deployPoints = points && points.length > 0 ? points : [{ x: 540, y: 300 }];
        const battleKey = intentKey ?? `battle:${now}:${g.version}`;
        const battleEndAt = now + pace.battleMs;
        const nextOverlay = g.battleDisconnectArmed ? 'CONNECTION_LOST' : null;

        db.prepare(`UPDATE village SET army_percent = 0, spells_ready = 0 WHERE id = 1`).run();
        db.prepare(
          `UPDATE game
           SET screen = 'IN_BATTLE', overlay = ?, battle_disconnect_armed = 0,
               battle_end_at = ?, battle_intent_key = ?,
               battle_deploy_points_json = ?, battle_base_json = ?, battle_base_index = ?,
               current_base_json = NULL
           WHERE id = 1`,
        ).run(
          nextOverlay,
          battleEndAt,
          battleKey,
          JSON.stringify(deployPoints),
          JSON.stringify(g.currentBase),
          g.currentBase.baseIndex,
        );
        db.prepare(`INSERT INTO battles (intent_key, started_at, ended_at, result_json) VALUES (?, ?, NULL, NULL)`).run(
          battleKey,
          now,
        );
        recordIntent('BATTLE_START', null);
        bumpVersion();
        return { accepted: true, applied: true, replayed: false, action: 'BATTLE_START', target, result: null };
      }

      case 'END_RETURN_HOME': {
        if (g.screen !== 'BATTLE_END' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET screen = 'HOME' WHERE id = 1`).run();
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'POPUP_RELOAD': {
        if (g.overlay !== 'CONNECTION_LOST' && g.overlay !== 'RELOAD_POPUP') {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        db.prepare(`UPDATE game SET reload_done_at = ? WHERE id = 1`).run(now + pace.reloadMs);
        bumpVersion();
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }

      case 'BATTLE_SURRENDER': {
        if (g.screen !== 'IN_BATTLE' || g.overlay !== null) {
          return { accepted: false, applied: false, replayed: false, action: null, target: null };
        }
        return { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target };
      }
    }
  });
}
