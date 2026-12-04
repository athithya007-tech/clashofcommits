/**
 * A-11 boot recovery (PRD.md v1.1 §7.10): server_boots row + SERVER_BOOTED; RUNNING and WAITING(NETWORK) runs get
 * lease_expires_at = 0 and are reclaimed at epoch+1 by the next claim; other statuses are untouched.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootRecovery, currentBoot } from '../src/boot';
import { openEngineDb, type DB } from '../src/db';
import { claimRun, createRun, createWorkflow, getEvents, getRun, publishWorkflow } from '../src/repo';
import { t1 } from './helpers';

let dir: string;
let db: DB;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-boot-'));
  db = openEngineDb(join(dir, 'engine.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function queue(n: number): string[] {
  const { def, g } = t1(2);
  const wf = createWorkflow(db, { name: 'T1', draft: def, guardrails: g });
  publishWorkflow(db, wf.id);
  return Array.from({ length: n }, (_, i) => createRun(db, { workflowId: wf.id, triggerKind: 'MANUAL', triggerKey: `k${i}` }, 1000 + i).runId);
}

const setStatus = (id: string, status: string, wait: string | null, lease: number) =>
  db.prepare(`UPDATE workflow_runs SET status = ?, wait_reason = ?, lease_owner = 'worker-1', lease_epoch = 3, lease_expires_at = ? WHERE id = ?`)
    .run(status, wait, lease, id);

describe('bootRecovery', () => {
  it('records the boot and counts boots', () => {
    expect(currentBoot(db)).toBeNull();
    const a = bootRecovery(db, 111, 5000);
    const b = bootRecovery(db, 222, 6000);
    expect([a.bootCount, b.bootCount]).toEqual([1, 2]);
    expect(currentBoot(db)).toEqual({ bootCount: 2, bootedAt: 6000 });
    const booted = getEvents(db, {}).filter((e) => e.type === 'SERVER_BOOTED');
    expect(booted.map((e) => (e.payload as { pid: number }).pid)).toEqual([111, 222]);
    expect(booted[1]!.payload).toMatchObject({ bootCount: 2 });
  });

  it('frees the lease of RUNNING and WAITING(NETWORK) runs only; the next claim reclaims at epoch+1', () => {
    const [running, waitNet, waitDelay, paused] = queue(4) as [string, string, string, string];
    const far = Date.now() + 3_600_000;
    setStatus(running, 'RUNNING', null, far);
    setStatus(waitNet, 'WAITING', 'NETWORK', far);
    setStatus(waitDelay, 'WAITING', 'DELAY', far);
    setStatus(paused, 'PAUSED', null, far);

    const r = bootRecovery(db, 333);
    expect(r.recoveredRuns.sort()).toEqual([running, waitNet].sort());
    expect(getRun(db, running)!.lease_expires_at).toBe(0);
    expect(getRun(db, waitNet)!.lease_expires_at).toBe(0);
    expect(getRun(db, waitDelay)!.lease_expires_at).toBe(far);
    expect(getRun(db, paused)!.lease_expires_at).toBe(far);
    expect(db.prepare(`SELECT recovered_runs FROM server_boots`).pluck().get()).toBe(2);

    const claim = claimRun(db, { workerId: 'worker-2', pid: 2 }, Date.now(), 4000)!;
    expect(claim.runId).toBe(running);
    expect(claim).toMatchObject({ epoch: 4, reclaimed: true, previousOwner: 'worker-1' });
    expect(getEvents(db, { runId: running }).some((e) => e.type === 'LEASE_RECLAIMED')).toBe(true);
  });
});
