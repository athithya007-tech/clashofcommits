/**
 * A-09: per-run circuit breaker (PRD.md v1.1 §7.7). A-T-BREAKER: CLOSED counting, OPEN at 3 consecutive
 * TRANSIENT_NETWORK failures (run WAITING/NETWORK, lease kept, no captures/taps), /health probes with full-jitter
 * backoff, HALF_OPEN → CLOSED, and the step re-run without spending an attempt.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkflowTemplate, type WorkflowDef } from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { CircuitBreaker, probeDelayMs } from '../src/engine/breaker';
import { NetworkInterrupted, PermanentError, TransientNetworkError } from '../src/engine/errors';
import type { ExecAdapter, TapResponse } from '../src/engine/executor';
import { processClaimedRun, type FactSource, type NodeHandler } from '../src/engine/walker';
import {
  InvalidTransitionOrFenced,
  claimRun,
  createRun,
  createWorkflow,
  getEvents,
  getRun,
  getRunSteps,
  markRunning,
  publishWorkflow,
  type Claim,
} from '../src/repo';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T1 = WorkflowTemplate.parse(JSON.parse(readFileSync(resolve(REPO_ROOT, 'shared', 'templates', 'dead-base-farmer.json'), 'utf8')));
const T0 = 1_700_000_000_000;

let dir: string;
let db: DB;
let clock: number;
let claim: Claim;
let sleeps: number[];

function seedRun(def: WorkflowDef = T1.definition): void {
  createWorkflow(db, { id: 'wf', name: 'wf', draft: def, guardrails: T1.guardrails }, T0);
  publishWorkflow(db, 'wf', T0);
  createRun(db, { workflowId: 'wf', triggerKind: 'MANUAL', triggerKey: 'k' }, T0);
  claim = claimRun(db, { workerId: 'w', pid: 7 }, T0, 4000)!;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a09-'));
  db = openEngineDb(join(dir, 'engine.db'));
  clock = T0;
  sleeps = [];
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const transient = () => new TransientNetworkError('HTTP 503 from game');

interface Net { down: boolean; healthFailures: number; checkFailures: number; captures: number; probes: number }
function breaker(net: Net, extra: Partial<ConstructorParameters<typeof CircuitBreaker>[0]> = {}): CircuitBreaker {
  return new CircuitBreaker({
    db, claim,
    probe: async () => { net.probes++; if (net.healthFailures > 0) { net.healthFailures--; throw transient(); } },
    check: async () => { if (net.checkFailures > 0) { net.checkFailures--; throw transient(); } },
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    random: () => 0.5,
    ...extra,
  });
}
const types = () => getEvents(db, { runId: claim.runId }).map((e) => e.type);

describe('CircuitBreaker (§7.7)', () => {
  beforeEach(() => { seedRun(); markRunning(db, claim, T0); });

  it('CLOSED: a read that fails twice then succeeds is retried in place; the count resets', async () => {
    const net: Net = { down: false, healthFailures: 0, checkFailures: 0, captures: 0, probes: 0 };
    const b = breaker(net);
    let n = 0;
    const r = await b.call(async () => { if (++n <= 2) throw transient(); return 'png'; }, { retry: true });
    expect(r).toBe('png');
    expect([b.state, b.failures]).toEqual(['CLOSED', 0]);
    expect(types()).not.toContain('BREAKER_OPENED');
  });

  it('3 consecutive failures → OPEN: WAITING/NETWORK with the lease kept, /health probes, HALF_OPEN → CLOSED, step re-run', async () => {
    const net: Net = { down: true, healthFailures: 3, checkFailures: 0, captures: 0, probes: 0 };
    const b = breaker(net);
    const seen: string[] = [];
    let calls = 0;
    const p = b.call(async () => { calls++; throw transient(); }, { retry: true });
    await expect(p).rejects.toBeInstanceOf(NetworkInterrupted);
    expect(calls).toBe(3); // no captures while OPEN
    expect(net.probes).toBe(4);
    for (const e of getEvents(db, { runId: claim.runId })) seen.push(e.type);
    expect(seen.filter((t) => t.startsWith('BREAKER_') || t === 'RUN_WAITING' || t === 'RUN_RESUMED'))
      .toEqual(['BREAKER_OPENED', 'RUN_WAITING', 'BREAKER_HALF_OPEN', 'BREAKER_CLOSED', 'RUN_RESUMED']);
    const opened = getEvents(db, { runId: claim.runId }).find((e) => e.type === 'BREAKER_OPENED')!;
    expect(opened.payload).toEqual({ failures: 3, lastError: 'HTTP 503 from game' });
    const run = getRun(db, claim.runId)!;
    expect([run.status, run.wait_reason, run.lease_owner, run.lease_epoch]).toEqual(['RUNNING', null, 'w', claim.epoch]);
    expect([b.state, b.failures]).toEqual(['CLOSED', 0]);
  });

  it('while OPEN the run is WAITING with wait_reason NETWORK and still leased', async () => {
    const net: Net = { down: true, healthFailures: 1, checkFailures: 0, captures: 0, probes: 0 };
    let during: unknown;
    const b = breaker(net, {
      probe: async () => { during = getRun(db, claim.runId); net.probes++; if (net.healthFailures-- > 0) throw transient(); },
    });
    await expect(b.call(async () => { throw transient(); }, { retry: true })).rejects.toBeInstanceOf(NetworkInterrupted);
    expect(during).toMatchObject({ status: 'WAITING', wait_reason: 'NETWORK', lease_owner: 'w' });
  });

  it('probe backoff is full jitter: random(0, min(5000, 500·2^k))', () => {
    expect([0, 1, 2, 3, 4, 5].map((k) => probeDelayMs(k, () => 0.5))).toEqual([250, 500, 1000, 2000, 2500, 2500]);
    expect(probeDelayMs(9, () => 0.999)).toBeLessThan(5000);
    const net: Net = { down: true, healthFailures: 4, checkFailures: 0, captures: 0, probes: 0 };
    return breaker(net).call(async () => { throw transient(); }, { retry: true }).catch(() => {
      // the 2 in-place read retries, then one sleep per probe
      expect(sleeps.slice(-5)).toEqual([250, 500, 1000, 2000, 2500]);
    });
  });

  it('a failed HALF_OPEN check goes back to OPEN, then closes on the next good probe + check', async () => {
    const net: Net = { down: true, healthFailures: 0, checkFailures: 1, captures: 0, probes: 0 };
    const b = breaker(net);
    await expect(b.call(async () => { throw transient(); }, { retry: true })).rejects.toBeInstanceOf(NetworkInterrupted);
    expect(types().filter((t) => t.startsWith('BREAKER_'))).toEqual(['BREAKER_OPENED', 'BREAKER_HALF_OPEN', 'BREAKER_OPENED', 'BREAKER_HALF_OPEN', 'BREAKER_CLOSED']);
    expect(getRun(db, claim.runId)!.status).toBe('RUNNING');
  });

  it('a tap is never re-sent blindly: one failure → NetworkInterrupted (step re-runs from ensure)', async () => {
    const b = breaker({ down: true, healthFailures: 0, checkFailures: 0, captures: 0, probes: 0 });
    let taps = 0;
    await expect(b.call(async () => { taps++; throw transient(); }, { retry: false })).rejects.toBeInstanceOf(NetworkInterrupted);
    expect([taps, b.failures, b.state]).toEqual([1, 1, 'CLOSED']);
  });

  it('non-network errors pass through untouched and do not count', async () => {
    const b = breaker({ down: false, healthFailures: 0, checkFailures: 0, captures: 0, probes: 0 });
    await expect(b.call(async () => { throw new PermanentError('HTTP 400'); }, { retry: true })).rejects.toBeInstanceOf(PermanentError);
    expect(b.failures).toBe(0);
  });

  it('a newer lease while OPEN stops the probing (fenced)', async () => {
    const b = breaker({ down: true, healthFailures: 99, checkFailures: 0, captures: 0, probes: 0 }, { isFenced: () => clock > T0 + 3000 });
    await expect(b.call(async () => { throw transient(); }, { retry: true })).rejects.toBeInstanceOf(InvalidTransitionOrFenced);
  });

  it('the run deadline still applies while OPEN', async () => {
    const b = breaker({ down: true, healthFailures: 999, checkFailures: 0, captures: 0, probes: 0 }, { deadlineAt: T0 + 20_000 });
    await expect(b.call(async () => { throw transient(); }, { retry: true })).rejects.toMatchObject({ rule: 'MAX_RUN_DURATION' });
  });

  it('wrap(adapter): reads retried, taps not, restartApp passes through (works while the network is down)', async () => {
    let captures = 0, taps = 0, restarts = 0;
    const none: TapResponse = { accepted: true, applied: false, replayed: false, action: 'NAVIGATE', target: 'HOME_ARMY' };
    const raw: ExecAdapter = {
      capture: async () => { if (++captures === 1) throw transient(); return Buffer.from('ok'); },
      tap: async () => { taps++; throw transient(); },
      tapSequence: async () => none,
      lookupIntent: async () => ({ supported: true, found: false }),
      restartApp: async () => { restarts++; },
    };
    const a = breaker({ down: false, healthFailures: 0, checkFailures: 0, captures: 0, probes: 0 }).wrap(raw);
    expect((await a.capture()).toString()).toBe('ok');
    await expect(a.tap({ x: 1, y: 1 })).rejects.toBeInstanceOf(NetworkInterrupted);
    await a.restartApp();
    expect([captures, taps, restarts]).toEqual([2, 1, 1]);
  });
});

describe('walker + NetworkInterrupted (T-E2E-4 shape)', () => {
  it('the interrupted step re-runs at the same attempt; the run completes', async () => {
    const def: WorkflowDef = {
      nodes: [
        { id: 'start', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } },
        { id: 'read', label: 'Read', position: { x: 0, y: 0 }, config: { kind: 'read_village' } },
      ],
      edges: [{ id: 'e1', source: 'start', sourceHandle: 'out', target: 'read' }],
    };
    seedRun(def);
    let runs = 0;
    const read: NodeHandler<FactSource> = async () => {
      if (++runs < 3) throw new NetworkInterrupted('network recovered; re-run the step');
      return { branch: 'out', output: null, guardrails: [] };
    };
    const outcome = await processClaimedRun({
      db, handlers: { trigger: async () => ({ branch: 'out', output: null, guardrails: [] }), read_village: read },
      makeExec: () => ({ facts: () => ({}) }), isFenced: () => false, now: () => clock,
    }, claim);
    expect(outcome).toBe('COMPLETED');
    expect(runs).toBe(3);
    const step = getRunSteps(db, claim.runId).find((s) => s.node_id === 'read')!;
    expect([step.status, step.attempt]).toEqual(['COMPLETED', 1]);
    expect(types().filter((t) => t === 'STEP_RETRY_SCHEDULED')).toEqual([]);
  });
});
