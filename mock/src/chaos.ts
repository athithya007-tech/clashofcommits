/**
 * Admin chaos fault injection for the game testbed (PRD §6.8).
 */
import { getGameState, withImmediateTx, type MockDB } from './state';

export type ChaosFault =
  | 'NETWORK_DOWN'
  | 'CONNECTION_LOST'
  | 'RELOAD_POPUP'
  | 'EMULATOR_FREEZE'
  | 'LOW_LOOT_STREAK'
  | 'GEM_POPUP_TRAP'
  | 'BATTLE_DISCONNECT'
  | 'CLEAR_ALL';

export interface GameChaosState {
  networkDownUntil: number;
  frozenUntil: number;
  lowLootRemaining: number;
  gemTrapArmed: boolean;
  battleDisconnectArmed: boolean;
}

export interface ChaosFaultRequest {
  fault: ChaosFault;
  durationMs?: number;
  count?: number;
}

export function getChaosState(db: MockDB): GameChaosState {
  const g = getGameState(db);
  return {
    networkDownUntil: g.networkDownUntil,
    frozenUntil: g.frozenUntil,
    lowLootRemaining: g.lowLootRemaining,
    gemTrapArmed: g.gemTrapArmed,
    battleDisconnectArmed: g.battleDisconnectArmed,
  };
}

export function applyChaosFault(db: MockDB, req: ChaosFaultRequest, now: number): GameChaosState {
  withImmediateTx(db, () => {
    switch (req.fault) {
      case 'NETWORK_DOWN': {
        const dur = Math.min(60_000, Math.max(1, req.durationMs ?? 8_000));
        db.prepare(`UPDATE game SET network_down_until = ?, version = version + 1 WHERE id = 1`).run(now + dur);
        break;
      }
      case 'CONNECTION_LOST': {
        db.prepare(`UPDATE game SET overlay = 'CONNECTION_LOST', version = version + 1 WHERE id = 1`).run();
        break;
      }
      case 'RELOAD_POPUP': {
        db.prepare(`UPDATE game SET overlay = 'RELOAD_POPUP', version = version + 1 WHERE id = 1`).run();
        break;
      }
      case 'EMULATOR_FREEZE': {
        const dur = Math.min(120_000, Math.max(1, req.durationMs ?? 20_000));
        db.prepare(`UPDATE game SET frozen_until = ?, version = version + 1 WHERE id = 1`).run(now + dur);
        break;
      }
      case 'LOW_LOOT_STREAK': {
        const count = Math.max(1, req.count ?? 20);
        db.prepare(`UPDATE game SET low_loot_remaining = ?, version = version + 1 WHERE id = 1`).run(count);
        break;
      }
      case 'GEM_POPUP_TRAP': {
        db.prepare(`UPDATE game SET gem_trap_armed = 1 WHERE id = 1`).run();
        break;
      }
      case 'BATTLE_DISCONNECT': {
        db.prepare(`UPDATE game SET battle_disconnect_armed = 1 WHERE id = 1`).run();
        break;
      }
      case 'CLEAR_ALL': {
        db.prepare(
          `UPDATE game
           SET network_down_until = 0, frozen_until = 0, low_loot_remaining = 0,
               gem_trap_armed = 0, battle_disconnect_armed = 0,
               overlay = NULL, reload_done_at = NULL, version = version + 1
           WHERE id = 1`,
        ).run();
        break;
      }
    }
  });
  return getChaosState(db);
}
