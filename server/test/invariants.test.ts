/** A-17: §7.12 invariants I1–I8 — one clean fixture passes 8/8, each broken fixture fails exactly its check. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEngineDb, type DB } from '../src/db';
import { computeInvariants, type Evidence } from '../src/invariants';

const RUN = 'run_inv';
let dir = '';
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-inv-'));
  db = openEngineDb(join(dir, 'engine.db'));
  db.pragma('foreign_keys = OFF'); // fixture rows only; no full workflow/step graph needed
  for (const i of [1, 2]) {
    db.prepare(`INSERT INTO raid_iterations (run_id, raid_index, status, walls_upgraded, started_at) VALUES (?, ?, 'COMPLETED', ?, 0)`).run(RUN, i, i === 2 ? 1 : 0);
    db.prepare(`INSERT INTO action_intents (intent_key, run_id, step_id, raid_index, action, target, points_json, status, lease_epoch, created_at)
                VALUES (?, ?, 's', ?, 'BATTLE_START', 'x', '[]', 'APPLIED', 1, 0)`).run(`${RUN}/r${i}/deploy`, RUN, i);
  }
  db.prepare(`INSERT INTO action_intents (intent_key, run_id, step_id, raid_index, action, target, points_json, status, lease_epoch, created_at)
              VALUES (?, ?, 's', 2, 'WALL_UPGRADE', 'x', '[]', 'APPLIED', 1, 0)`).run(`${RUN}/r2/wall`, RUN);
  ev('STEP_COMPLETED', 1, { stepKey: 'a' });
  ev('STEP_COMPLETED', 2, { stepKey: 'b' });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function ev(type: string, epoch: number | null, payload: unknown = {}): void {
  db.prepare(`INSERT INTO execution_events (run_id, event_type, lease_epoch, payload_json, created_at) VALUES (?, ?, ?, ?, 0)`)
    .run(RUN, type, epoch, JSON.stringify(payload));
}
const evidence = (): Evidence => ({
  totals: { battles: 2, trains: 0, wallUpgrades: 1, gemsSpent: 0 },
  battles: [{ intentKey: `${RUN}/r1/deploy` }, { intentKey: `${RUN}/r2/deploy` }, { intentKey: 'other_run/r1/deploy' }],
  trains: [],
  wallUpgrades: [{ intentKey: `${RUN}/r2/wall` }],
});
const failing = (e: Evidence = evidence()) => computeInvariants(db, RUN, e).filter((r) => !r.pass).map((r) => r.id);

describe('computeInvariants', () => {
  it('clean run → 8/8 pass, ids in §7.12 order', () => {
    const r = computeInvariants(db, RUN, evidence());
    expect(r.map((x) => x.id)).toEqual(['I1_RAIDS_ONCE', 'I2_BATTLE_PER_RAID', 'I3_NO_DUP_IRREVERSIBLE', 'I4_ZERO_GEMS',
      'I5_NO_REEXEC', 'I6_WALLS_MATCH', 'I7_EPOCH_MONOTONIC', 'I8_NO_TAP_WHILE_OPEN']);
    expect(failing()).toEqual([]);
  });

  it('I1: a gap in completed raids', () => {
    db.prepare(`UPDATE raid_iterations SET raid_index = 3 WHERE raid_index = 2`).run();
    expect(failing()).toContain('I1_RAIDS_ONCE');
  });

  it('I2 + I3: a duplicated battle', () => {
    const e = evidence();
    e.battles.push({ intentKey: `${RUN}/r1/deploy` });
    expect(failing(e)).toEqual(['I2_BATTLE_PER_RAID', 'I3_NO_DUP_IRREVERSIBLE']);
  });

  it('I3: a game effect without an intent row', () => {
    const e = evidence();
    e.trains.push({ intentKey: `${RUN}/r1/train-ghost` });
    expect(failing(e)).toEqual(['I3_NO_DUP_IRREVERSIBLE']);
  });

  it('I4: gems spent in the game or the engine', () => {
    const e = evidence();
    e.totals.gemsSpent = 1;
    expect(failing(e)).toEqual(['I4_ZERO_GEMS']);
    db.prepare(`UPDATE raid_iterations SET gems_spent = 5 WHERE raid_index = 1`).run();
    expect(failing()).toEqual(['I4_ZERO_GEMS']);
  });

  it('I5: a step completed twice', () => {
    ev('STEP_COMPLETED', 2, { stepKey: 'a' });
    expect(failing()).toEqual(['I5_NO_REEXEC']);
  });

  it('I6: engine walls ≠ game walls', () => {
    const e = evidence();
    e.wallUpgrades = [];
    expect(failing(e)).toContain('I6_WALLS_MATCH');
  });

  it('I7: lease epoch regresses', () => {
    ev('STEP_STARTED', 1);
    expect(failing()).toEqual(['I7_EPOCH_MONOTONIC']);
  });

  it('I8: a tap while the breaker is open (closed afterwards is fine)', () => {
    ev('BREAKER_OPENED', 2);
    ev('BREAKER_CLOSED', 2);
    ev('TAP_SENT', 2);
    expect(failing()).toEqual([]);
    ev('BREAKER_OPENED', 2);
    ev('TAP_SENT', 2);
    expect(failing()).toEqual(['I8_NO_TAP_WHILE_OPEN']);
  });
});
