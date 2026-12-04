/**
 * A-12 e2e over real processes (guardian → game + server → worker), PRD.md v1.1 §13.1, §9.9:
 * T-E2E-2 at the exact chaos point (KILL_WORKER at AFTER_ACTION_BEFORE_CHECKPOINT, raid 4 deploy) and the
 * JUDGE_FULL scenario (network down 8 s + server SIGKILL) → completes with I1–I8 green.
 * `npm run judge` itself (the API-driven T-E2E-13) is in judge.test.ts, once the §8 routes exist (A-13).
 */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatTable, verifyRun } from '../../scripts/verify';
import { addChaosFlag, getRunIntents } from '../src/repo';
import { runStatus, startStack, waitRunDone, type Stack } from './helpers';

let stack: Stack | null = null;
afterEach(async () => {
  await stack?.close();
  stack = null;
});

async function invariants(s: Stack, runId: string) {
  const v = await verifyRun({ runId, engineDbPath: join(s.dir, 'engine.db'), mockUrl: s.mockUrl });
  expect(v.code, `${v.error ?? ''}\n${formatTable(v.results)}`).toBe(0);
  expect(v.results).toHaveLength(8);
}

const reconciledFromLedger = (s: Stack, runId: string) =>
  s.events(runId).filter((e) => e.type === 'INTENT_RECONCILED' && e.raidIndex === 4)
    .map((e) => e.payload as { verdict: string; source: string });

describe('A-12 chaos e2e', () => {
  it('T-E2E-2: KILL_WORKER after the raid-4 deploy tap, before its checkpoint → APPLIED via LEDGER, I1–I8 pass', async () => {
    stack = await startStack();
    addChaosFlag(stack.db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern', effect: 'KILL_WORKER' });
    const runId = stack.queueT1(5);
    await waitRunDone(stack.db, runId, 150_000);
    expect(runStatus(stack.db, runId).status, runStatus(stack.db, runId).error_message ?? '').toBe('COMPLETED');
    const types = stack.events(runId).map((e) => e.type);
    expect(types).toContain('CHAOS_TRIGGERED');
    expect(types).toContain('LEASE_RECLAIMED');
    expect(reconciledFromLedger(stack, runId)).toContainEqual(expect.objectContaining({ verdict: 'APPLIED', source: 'LEDGER' }));
    expect(getRunIntents(stack.db, runId).filter((i) => i.action === 'BATTLE_START' && i.raid_index === 4)).toHaveLength(1);
    await invariants(stack, runId);
  }, 180_000);

  it('JUDGE_FULL at raid 4: network down + server killed → guardian restart, breaker cycle, reconcile, I1–I8 pass', async () => {
    stack = await startStack();
    addChaosFlag(stack.db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern', effect: 'JUDGE_FULL' });
    const runId = stack.queueT1(6);
    await waitRunDone(stack.db, runId, 170_000);
    expect(runStatus(stack.db, runId).status, runStatus(stack.db, runId).error_message ?? '').toBe('COMPLETED');
    expect(stack.guardianState()!.server.starts).toBe(2);
    expect(stack.db.prepare(`SELECT COUNT(*) FROM server_boots`).pluck().get()).toBe(2);
    const ev = stack.events(runId);
    const types = ev.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['CHAOS_TRIGGERED', 'LEASE_RECLAIMED', 'RAIDS_REUSED', 'BREAKER_OPENED', 'BREAKER_CLOSED', 'SCREEN_RECOVERY']));
    expect(ev.find((e) => e.type === 'RAIDS_REUSED')!.payload).toMatchObject({ completedRaids: [1, 2, 3], resumingRaid: 4 });
    expect(reconciledFromLedger(stack, runId)).toContainEqual(expect.objectContaining({ verdict: 'APPLIED', source: 'LEDGER' }));
    await invariants(stack, runId);
  }, 200_000);
});
