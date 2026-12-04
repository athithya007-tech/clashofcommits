/**
 * A-11 e2e over real processes (guardian → game + server → worker), PRD.md v1.1 §13.1:
 * T-E2E-1 (shortened), T-E2E-2 (worker SIGKILL mid raid 4 deploy, timing-based; the exact chaos-point variant is in
 * judge.test.ts with A-12), T-E2E-3 (server SIGKILL mid raid 4 via the guardian → completes, boot count 2).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { getRaids, getRunIntents } from '../src/repo';
import { isAlive, killPid, runStatus, startStack, waitFor, waitRunDone, type Stack } from './helpers';

let stack: Stack | null = null;
afterEach(async () => {
  await stack?.close();
  stack = null;
});

async function evidence(s: Stack): Promise<{ totals: Record<string, number>; battles: { intentKey: string }[] }> {
  return (await fetch(`${s.mockUrl}/admin/evidence`)).json() as Promise<{ totals: Record<string, number>; battles: { intentKey: string }[] }>;
}

/** I1/I2/I4-style checks shared by every scenario. */
async function assertExactlyOnce(s: Stack, runId: string, raids: number): Promise<void> {
  const st = runStatus(s.db, runId);
  expect(st.status, st.error_message ?? '').toBe('COMPLETED');
  const rows = getRaids(s.db, runId);
  expect(rows.map((r) => [r.raid_index, r.status])).toEqual(Array.from({ length: raids }, (_, i) => [i + 1, 'COMPLETED']));
  const ev = await evidence(s);
  for (let i = 1; i <= raids; i++) {
    expect(ev.battles.filter((b) => b.intentKey.startsWith(`${runId}/r${i}/`)), `raid ${i} battles`).toHaveLength(1);
  }
  expect(ev.totals.gemsSpent).toBe(0);
  const types = s.events(runId).map((e) => e.type);
  const completed = s.events(runId).filter((e) => e.type === 'STEP_COMPLETED').map((e) => `${e.raidIndex}/${e.nodeId}/${JSON.stringify(e.payload)}`);
  expect(types.filter((t) => t === 'RAID_COMPLETED')).toHaveLength(raids);
  expect(completed.length).toBeGreaterThan(0);
  const epochs = s.events(runId).map((e) => e.epoch).filter((e): e is number => e !== null);
  expect(epochs).toEqual([...epochs].sort((a, b) => a - b)); // I7
}

const atRaid4Battle = (s: Stack, runId: string) => () =>
  s.events(runId).some((e) => e.type === 'TAP_SENT' && e.raidIndex === 4 && (e.payload as { target?: string }).target === 'FIELD');

describe('A-11 recovery e2e', () => {
  it('T-E2E-1 (5 raids): the supervised worker completes T1 end to end', async () => {
    stack = await startStack();
    const runId = stack.queueT1(5);
    await waitRunDone(stack.db, runId, 120_000);
    await assertExactlyOnce(stack, runId, 5);
  }, 150_000);

  it('T-E2E-2: SIGKILL the worker right after the raid-4 deploy tap → respawn, reclaim at epoch+1, completes', async () => {
    stack = await startStack();
    const runId = stack.queueT1(5);
    await waitFor('raid 4 deploy tap', atRaid4Battle(stack, runId), 120_000, 10);
    const victim = stack.leaseWorkerPid(runId)!;
    const epochBefore = runStatus(stack.db, runId).lease_epoch;
    killPid(victim);
    await waitFor('worker gone', () => !isAlive(victim), 3000);
    await waitRunDone(stack.db, runId, 120_000);
    await assertExactlyOnce(stack, runId, 5);
    const reclaimed = stack.events(runId).filter((e) => e.type === 'LEASE_RECLAIMED');
    expect(reclaimed.length).toBeGreaterThanOrEqual(1);
    expect(reclaimed[0]!.epoch).toBe(epochBefore + 1);
    expect(reclaimed[0]!.workerPid).not.toBe(victim);
    const reused = stack.events(runId).find((e) => e.type === 'RAIDS_REUSED');
    expect(reused?.payload).toMatchObject({ completedRaids: [1, 2, 3], resumingRaid: 4 });
    const battles = getRunIntents(stack.db, runId).filter((i) => i.action === 'BATTLE_START');
    expect(battles.every((i) => i.status === 'APPLIED')).toBe(true);
  }, 180_000);

  it('T-E2E-3: SIGKILL the server mid raid 4 → guardian restarts it, worker dies with it, run completes; boot count 2', async () => {
    stack = await startStack();
    const runId = stack.queueT1(5);
    await waitFor('raid 4 deploy tap', atRaid4Battle(stack, runId), 120_000, 10);
    const s0 = stack.guardianState()!;
    const oldWorker = stack.leaseWorkerPid(runId)!;
    killPid(s0.server.pid);
    await waitFor('old worker died with its server', () => !isAlive(oldWorker), 2000, 25);
    await waitFor('server restarted', () => {
      const s = stack!.guardianState();
      return s && s.server.starts === 2 && s.server.pid && s.server.pid !== s0.server.pid;
    }, 10_000);
    await waitRunDone(stack.db, runId, 120_000);
    await assertExactlyOnce(stack, runId, 5);
    expect(stack.db.prepare(`SELECT COUNT(*) FROM server_boots`).pluck().get()).toBe(2);
    const booted = stack.events().filter((e) => e.type === 'SERVER_BOOTED');
    expect(booted.at(-1)!.payload).toMatchObject({ bootCount: 2 });
    expect(stack.events(runId).some((e) => e.type === 'LEASE_RECLAIMED')).toBe(true);
  }, 180_000);
});
