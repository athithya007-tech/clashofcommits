/**
 * §7.12 invariants I1–I8, shared by GET /api/runs/:id/invariants and `npm run verify` (scripts/verify.ts).
 * Pure reads over engine.db plus the game's /admin/evidence (fetched by the caller: the API proxy or verify,
 * never worker-side code, SEC-8).
 */
import type Database from 'better-sqlite3';
import type { InvariantResult } from '../../shared/types';
import { validateMockUrl } from '../../shared/url';

export interface Evidence {
  totals: { battles: number; trains: number; wallUpgrades: number; gemsSpent: number };
  battles: { intentKey: string }[];
  trains: { intentKey: string }[];
  wallUpgrades: { intentKey: string }[];
}

type Db = Database.Database;

export function computeInvariants(db: Db, runId: string, ev: Evidence): InvariantResult[] {
  const res: InvariantResult[] = [];
  const add = (id: string, label: string, pass: boolean, expected: unknown, actual: unknown) => res.push({ id, label, pass, expected, actual });
  const prefix = `${runId}/`;
  const mine = (rows: { intentKey: string }[]) => rows.filter((r) => r.intentKey.startsWith(prefix));

  const raids = db.prepare(`SELECT raid_index, status, walls_upgraded, gems_spent FROM raid_iterations WHERE run_id = ? ORDER BY raid_index`)
    .all(runId) as { raid_index: number; status: string; walls_upgraded: number; gems_spent: number }[];
  const done = raids.filter((r) => r.status === 'COMPLETED').map((r) => r.raid_index);
  add('I1_RAIDS_ONCE', 'Each completed raid exactly once, contiguous from 1',
    done.every((r, i) => r === i + 1) && new Set(done).size === done.length,
    Array.from({ length: done.length }, (_, i) => i + 1), done);

  const perRaid = done.map((i) => mine(ev.battles).filter((b) => b.intentKey.startsWith(`${runId}/r${i}/`)).length);
  add('I2_BATTLE_PER_RAID', 'Exactly one game battle per completed raid', perRaid.every((n) => n === 1), done.map(() => 1), perRaid);

  const intents = db.prepare(`SELECT intent_key, action, status FROM action_intents WHERE run_id = ?`).all(runId) as
    { intent_key: string; action: string; status: string }[];
  const effects = new Map<string, number>();
  for (const r of [...mine(ev.battles), ...mine(ev.trains), ...mine(ev.wallUpgrades)]) effects.set(r.intentKey, (effects.get(r.intentKey) ?? 0) + 1);
  const applied = intents.filter((i) => i.status === 'APPLIED');
  const badApplied = applied.filter((i) => effects.get(i.intent_key) !== 1).map((i) => i.intent_key);
  const known = new Set(intents.map((i) => i.intent_key));
  const orphans = [...effects.keys()].filter((k) => !known.has(k));
  add('I3_NO_DUP_IRREVERSIBLE', 'Every APPLIED intent = one game effect; no effect without an intent',
    badApplied.length === 0 && orphans.length === 0, { badApplied: [], orphans: [] }, { badApplied, orphans });

  const gemsEngine = raids.reduce((s, r) => s + r.gems_spent, 0);
  add('I4_ZERO_GEMS', 'Zero gems spent (game and engine)', ev.totals.gemsSpent === 0 && gemsEngine === 0,
    { game: 0, engine: 0 }, { game: ev.totals.gemsSpent, engine: gemsEngine });

  const events = db.prepare(`SELECT id, event_type, lease_epoch, payload_json FROM execution_events WHERE run_id = ? ORDER BY id`).all(runId) as
    { id: number; event_type: string; lease_epoch: number | null; payload_json: string }[];
  const completions = new Map<string, number>();
  for (const e of events) {
    if (e.event_type !== 'STEP_COMPLETED') continue;
    const k = (JSON.parse(e.payload_json) as { stepKey?: string }).stepKey ?? `#${e.id}`;
    completions.set(k, (completions.get(k) ?? 0) + 1);
  }
  const reexec = [...completions].filter(([, n]) => n > 1).map(([k]) => k);
  add('I5_NO_REEXEC', 'No step completed twice', reexec.length === 0, [], reexec);

  const wallsEngine = raids.reduce((s, r) => s + r.walls_upgraded, 0);
  const wallsGame = mine(ev.wallUpgrades).length;
  add('I6_WALLS_MATCH', 'Engine walls upgraded = game wall upgrades', wallsEngine === wallsGame, wallsGame, wallsEngine);

  let prev = -Infinity;
  let regress: number | null = null;
  for (const e of events) {
    if (e.lease_epoch === null) continue;
    if (e.lease_epoch < prev && regress === null) regress = e.id;
    prev = Math.max(prev, e.lease_epoch);
  }
  add('I7_EPOCH_MONOTONIC', 'lease_epoch non-decreasing in event order', regress === null, null, regress);

  let open = false;
  let tapsOpen = 0;
  for (const e of events) {
    if (e.event_type === 'BREAKER_OPENED') open = true;
    else if (e.event_type === 'BREAKER_CLOSED') open = false;
    else if (e.event_type === 'TAP_SENT' && open) tapsOpen++;
  }
  add('I8_NO_TAP_WHILE_OPEN', 'No tap while the breaker is open', tapsOpen === 0, 0, tapsOpen);
  return res;
}

export async function fetchEvidence(mockUrl: string): Promise<Evidence> {
  const safeBase = validateMockUrl(mockUrl);
  const r = await fetch(`${safeBase}/admin/evidence`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`/admin/evidence → HTTP ${r.status}`);
  return (await r.json()) as Evidence;
}
