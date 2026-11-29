import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_WORKFLOW_ID, openEngineDb, seedDefaultWorkflow, withImmediateTx, type DB } from '../src/db';
import {
  claimRun,
  completeRun,
  completeStep,
  createRun,
  failStep,
  getRun,
  getRunEvents,
  getRunSteps,
  getRunView,
  heartbeat,
  InvalidDefinition,
  InvalidTransitionOrFenced,
  listRuns,
  markNeedsAttention,
  markStepReused,
  scheduleRetry,
  startStep,
  transitionStep,
  transitionStepOperator,
  WorkflowNotFound,
  type Claim,
} from '../src/repo';

const TTL = 1500;
const A = { workerId: 'worker-111', pid: 111 };
const B = { workerId: 'worker-222', pid: 222 };
const INPUT = { orderId: 'ORD-901', buyerEmail: 'ananya@example.com', eventName: 'Clash of Commits' };
const NODES = ['receive_order', 'generate_qr', 'send_email', 'update_sheet'];

let dir: string;
let db: DB;
let t: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stepledger-repo-'));
  db = openEngineDb(join(dir, 'engine.db'));
  seedDefaultWorkflow(db);
  db.prepare(`INSERT INTO workers (id, pid, started_at, heartbeat_at) VALUES (?, ?, 0, 0), (?, ?, 0, 0)`).run(A.workerId, A.pid, B.workerId, B.pid);
  t = 1_000_000;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const newRun = (trigger = 'ORD-901') => createRun(db, { workflowId: DEFAULT_WORKFLOW_ID, triggerKey: trigger, input: INPUT }, t);
const eventTypes = (runId: string) => getRunEvents(db, runId).map((e) => e.eventType);
const step = (runId: string, nodeId: string) => getRunSteps(db, runId).find((s) => s.node_id === nodeId)!;
const count = (sql: string, ...p: unknown[]) => db.prepare(sql).pluck().get(...p) as number;

/** Run a step through start → complete under `c`. */
function runStep(c: Claim, nodeId: string, output: unknown = { ok: true }, replayed = false) {
  startStep(db, c, nodeId, { now: ++t });
  completeStep(db, c, nodeId, { output, replayed }, ++t);
}

describe('createRun (§6.1)', () => {
  it('creates a PENDING run with one step per node, in topological order, keys written up front', () => {
    const { runId, deduplicated } = newRun();
    expect(deduplicated).toBe(false);
    const run = getRun(db, runId)!;
    expect(run.status).toBe('PENDING');
    expect(run.next_wake_at).toBe(0);

    const steps = getRunSteps(db, runId);
    expect(steps.map((s) => s.node_id)).toEqual(NODES);
    expect(steps.map((s) => s.step_index)).toEqual([0, 1, 2, 3]);
    for (const s of steps) {
      expect(s.idempotency_key).toBe(`${runId}:${s.node_id}`);
      expect(s.status).toBe('PENDING');
      expect(s.attempt).toBe(0);
      expect(s.max_attempts).toBe(5);
      expect(s.backoff_ms).toBe(1000);
    }
    expect(steps.map((s) => s.provider_idempotent)).toEqual([0, 1, 1, 1]);
    expect(eventTypes(runId)).toEqual(['RUN_CREATED']);
  });

  it('a duplicate trigger returns the existing run with deduplicated:true and RUN_DEDUPLICATED', () => {
    const first = newRun('ORD-901');
    const second = newRun('ORD-901');
    expect(second).toEqual({ runId: first.runId, deduplicated: true });
    expect(count(`SELECT COUNT(*) FROM workflow_runs`)).toBe(1);
    expect(count(`SELECT COUNT(*) FROM step_executions`)).toBe(4);
    expect(eventTypes(first.runId)).toEqual(['RUN_CREATED', 'RUN_DEDUPLICATED']);
    expect(newRun('ORD-902').deduplicated).toBe(false);
  });

  it('freezes the definition: editing the workflow later does not change the run', () => {
    const { runId } = newRun();
    db.prepare(`UPDATE workflows SET definition_json = '{"nodes":[],"edges":[]}', version = 2`).run();
    expect(JSON.parse(getRun(db, runId)!.definition_snapshot).nodes).toHaveLength(4);
  });

  it('rejects unknown workflows and invalid stored definitions without writing anything', () => {
    expect(() => createRun(db, { workflowId: 'nope', triggerKey: 'x', input: {} })).toThrow(WorkflowNotFound);
    db.prepare(`UPDATE workflows SET definition_json = ?`).run(
      JSON.stringify({ nodes: [{ id: 'a', type: 'generate_qr', label: 'a', config: { maxAttempts: 1, backoffMs: 0, providerIdempotent: true } }], edges: [{ source: 'a', target: 'a' }] }),
    );
    expect(() => newRun()).toThrow(InvalidDefinition);
    expect(count(`SELECT COUNT(*) FROM workflow_runs`)).toBe(0);
  });
});

describe('claimRun (§6.2)', () => {
  it('two claims in a row: only one gets the run', () => {
    newRun();
    const a = claimRun(db, A, t, TTL);
    const b = claimRun(db, B, t + 1, TTL);
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    expect(a!.epoch).toBe(1);
    expect(getRun(db, a!.runId)).toMatchObject({ status: 'RUNNING', lease_owner: A.workerId, lease_epoch: 1, lease_expires_at: t + TTL });
    expect(eventTypes(a!.runId)).toEqual(['RUN_CREATED', 'LEASE_CLAIMED']);
  });

  it('an expired lease is reclaimed with epoch+1 and LEASE_RECLAIMED {previousOwner}', () => {
    newRun();
    const a = claimRun(db, A, t, TTL)!;
    expect(claimRun(db, B, t + TTL - 1, TTL)).toBeNull(); // still live
    const b = claimRun(db, B, t + TTL + 1, TTL)!;
    expect(b).toMatchObject({ runId: a.runId, epoch: 2, reclaimed: true, previousOwner: A.workerId });
    const ev = getRunEvents(db, a.runId).at(-1)!;
    expect(ev).toMatchObject({ eventType: 'LEASE_RECLAIMED', workerId: B.workerId, workerPid: B.pid, leaseEpoch: 2, payload: { previousOwner: A.workerId } });
  });

  it('claims oldest first and returns null when nothing is claimable', () => {
    expect(claimRun(db, A, t, TTL)).toBeNull();
    const r1 = newRun('ORD-1');
    t += 10;
    newRun('ORD-2');
    expect(claimRun(db, A, t, TTL)!.runId).toBe(r1.runId);
  });
});

describe('heartbeat (§6.3)', () => {
  it('extends the lease while we hold the epoch; FENCED (+LEASE_FENCED) after another worker reclaims', () => {
    newRun();
    const a = claimRun(db, A, t, TTL)!;
    expect(heartbeat(db, a, t + 1000, TTL)).toBe('OK');
    expect(getRun(db, a.runId)!.lease_expires_at).toBe(t + 1000 + TTL);
    expect(count(`SELECT heartbeat_at FROM workers WHERE id = ?`, A.workerId)).toBe(t + 1000);

    claimRun(db, B, t + 1000 + TTL + 1, TTL);
    expect(heartbeat(db, a, t + 5000, TTL)).toBe('FENCED');
    expect(eventTypes(a.runId).at(-1)).toBe('LEASE_FENCED');
    expect(getRun(db, a.runId)!.lease_owner).toBe(B.workerId);
  });

  it('RELEASED (no fence event) once we released the lease ourselves', () => {
    newRun();
    const a = claimRun(db, A, t, TTL)!;
    startStep(db, a, 'receive_order', { now: ++t });
    scheduleRetry(db, a, 'receive_order', { error: 'x', errorClass: 'RETRYABLE', delayMs: 100 }, ++t);
    expect(heartbeat(db, a, ++t, TTL)).toBe('RELEASED');
    expect(eventTypes(a.runId)).not.toContain('LEASE_FENCED');
  });
});

describe('transitions (§5)', () => {
  it('happy path: every step start → complete, then run COMPLETED, lease released', () => {
    const { runId } = newRun();
    const c = claimRun(db, A, t, TTL)!;
    for (const n of NODES) runStep(c, n, { n });
    completeRun(db, c, ++t);
    expect(getRun(db, runId)).toMatchObject({ status: 'COMPLETED', lease_owner: null, lease_expires_at: null });
    for (const s of getRunSteps(db, runId)) {
      expect(s).toMatchObject({ status: 'COMPLETED', attempt: 1, reused_count: 0 });
      expect(s.dispatched_at).not.toBeNull();
      expect(JSON.parse(s.output_json!)).toEqual({ n: s.node_id });
    }
    expect(eventTypes(runId)).toEqual([
      'RUN_CREATED',
      'LEASE_CLAIMED',
      ...NODES.flatMap(() => ['STEP_STARTED', 'STEP_COMPLETED']),
      'RUN_COMPLETED',
    ]);
  });

  it('COMPLETED → RUNNING throws InvalidTransitionOrFenced', () => {
    const { runId } = newRun();
    const c = claimRun(db, A, t, TTL)!;
    runStep(c, 'receive_order');
    expect(() => withImmediateTx(db, () => transitionStep(db, runId, 'receive_order', ['COMPLETED'], 'RUNNING', c.epoch))).toThrow(
      InvalidTransitionOrFenced,
    );
    expect(() => startStep(db, c, 'receive_order', { now: ++t })).toThrow(InvalidTransitionOrFenced);
    expect(step(runId, 'receive_order')).toMatchObject({ status: 'COMPLETED', attempt: 1 });
  });

  it('rejects other illegal transitions and a wrong current status', () => {
    const { runId } = newRun();
    const c = claimRun(db, A, t, TTL)!;
    const tx = (f: () => unknown) => () => withImmediateTx(db, f);
    expect(tx(() => transitionStep(db, runId, 'generate_qr', ['PENDING'], 'COMPLETED', c.epoch))).toThrow(/illegal/);
    expect(tx(() => transitionStep(db, runId, 'generate_qr', ['FAILED'], 'RUNNING', c.epoch))).toThrow(/illegal/);
    // legal pair, but the step is PENDING, not RUNNING
    expect(tx(() => transitionStep(db, runId, 'generate_qr', ['RUNNING'], 'COMPLETED', c.epoch))).toThrow(InvalidTransitionOrFenced);
  });

  it('transitionStep refuses to run outside a transaction', () => {
    const { runId } = newRun();
    const c = claimRun(db, A, t, TTL)!;
    expect(() => transitionStep(db, runId, 'receive_order', ['PENDING'], 'RUNNING', c.epoch)).toThrow(/inside a transaction/);
  });

  it('a stale-epoch completeStep changes 0 rows, throws, and leaves the new owner intact (T9)', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    startStep(db, a, 'receive_order', { now: ++t });

    const b = claimRun(db, B, t + TTL + 10, TTL)!; // A's lease expired; B takes epoch 2
    expect(b.epoch).toBe(2);
    const before = step(runId, 'receive_order');
    const eventsBefore = getRunEvents(db, runId).length;

    expect(() => completeStep(db, a, 'receive_order', { output: { from: 'A' }, replayed: false }, t + TTL + 20)).toThrow(
      InvalidTransitionOrFenced,
    );
    expect(step(runId, 'receive_order')).toEqual(before); // 0 rows changed
    expect(getRunEvents(db, runId)).toHaveLength(eventsBefore); // no event from A
    expect(getRun(db, runId)).toMatchObject({ lease_owner: B.workerId, lease_epoch: 2 });

    // Every other A write is fenced too.
    expect(() => scheduleRetry(db, a, 'receive_order', { error: 'x', errorClass: 'RETRYABLE', delayMs: 1 })).toThrow(InvalidTransitionOrFenced);
    expect(() => failStep(db, a, 'receive_order', { error: 'x', errorClass: 'PERMANENT' })).toThrow(InvalidTransitionOrFenced);
    expect(() => completeRun(db, a)).toThrow(InvalidTransitionOrFenced);
  });

  it('retry: step RETRYING, lease released, run sleeps until next_wake_at; re-dispatch keeps the SAME key', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    runStep(a, 'generate_qr', { ticketId: 'QR-901-A7F' });
    const key = step(runId, 'send_email').idempotency_key;

    startStep(db, a, 'send_email', { now: ++t });
    scheduleRetry(db, a, 'send_email', { error: 'HTTP 503', errorClass: 'RETRYABLE', delayMs: 1000 }, ++t);
    const wake = t + 1000;
    expect(step(runId, 'send_email')).toMatchObject({ status: 'RETRYING', attempt: 1, last_error: 'HTTP 503', error_class: 'RETRYABLE' });
    expect(getRun(db, runId)).toMatchObject({ status: 'RUNNING', lease_owner: null, lease_expires_at: null, next_wake_at: wake });

    expect(claimRun(db, B, wake - 1, TTL)).toBeNull(); // not before next_wake_at
    const b = claimRun(db, B, wake, TTL)!;
    expect(b).toMatchObject({ epoch: 2, reclaimed: false, previousWorker: A.workerId });
    expect(getRunEvents(db, runId).at(-1)).toMatchObject({ eventType: 'LEASE_CLAIMED', payload: { previousWorker: A.workerId } });

    markStepReused(db, b, 'receive_order', ++t);
    markStepReused(db, b, 'generate_qr', ++t);
    startStep(db, b, 'send_email', { now: ++t });
    expect(step(runId, 'send_email')).toMatchObject({ status: 'RUNNING', attempt: 2, idempotency_key: key });
    completeStep(db, b, 'send_email', { output: { emailId: 'EM-1' }, replayed: false }, ++t);

    expect(step(runId, 'generate_qr')).toMatchObject({ attempt: 1, reused_count: 1, status: 'COMPLETED' });
    expect(eventTypes(runId).filter((e) => e === 'STEP_REUSED')).toHaveLength(2);
  });

  it('recovering a RUNNING step after a crash re-dispatches with the same key; replay sets deduped_on_retry', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    startStep(db, a, 'generate_qr', { now: ++t }); // A "dies" here
    const key = step(runId, 'generate_qr').idempotency_key;

    const b = claimRun(db, B, t + TTL + 1, TTL)!;
    expect(() => startStep(db, b, 'generate_qr', { now: ++t })).toThrow(InvalidTransitionOrFenced); // must say recovering
    startStep(db, b, 'generate_qr', { recovering: true, now: t + TTL + 2 });
    completeStep(db, b, 'generate_qr', { output: { ticketId: 'QR-1' }, replayed: true }, t + TTL + 3);

    expect(step(runId, 'generate_qr')).toMatchObject({ status: 'COMPLETED', attempt: 2, deduped_on_retry: 1, idempotency_key: key });
    expect(eventTypes(runId).slice(-4)).toEqual(['STEP_RECOVERING', 'STEP_STARTED', 'STEP_DEDUPED', 'STEP_COMPLETED']);
  });

  it('failStep: step + run FAILED, lease released, STEP_FAILED then RUN_FAILED', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    runStep(a, 'generate_qr');
    startStep(db, a, 'send_email', { now: ++t });
    failStep(db, a, 'send_email', { error: 'HTTP 400 invalid email', errorClass: 'PERMANENT' }, ++t);
    expect(step(runId, 'send_email')).toMatchObject({ status: 'FAILED', attempt: 1, error_class: 'PERMANENT' });
    expect(step(runId, 'update_sheet').status).toBe('PENDING');
    expect(getRun(db, runId)).toMatchObject({ status: 'FAILED', lease_owner: null });
    expect(getRun(db, runId)!.error_message).toMatch(/PERMANENT/);
    expect(eventTypes(runId).slice(-2)).toEqual(['STEP_FAILED', 'RUN_FAILED']);
    expect(claimRun(db, B, t + 10_000, TTL)).toBeNull(); // FAILED runs are not claimable
  });

  it('markNeedsAttention: step + run NEEDS_ATTENTION (UNCERTAIN), not claimable', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    startStep(db, a, 'generate_qr', { now: ++t });
    markNeedsAttention(db, a, 'generate_qr', { error: 'worker crashed after dispatch; provider has no idempotency key' }, ++t);
    expect(step(runId, 'generate_qr')).toMatchObject({ status: 'NEEDS_ATTENTION', error_class: 'UNCERTAIN' });
    expect(getRun(db, runId)).toMatchObject({ status: 'NEEDS_ATTENTION', lease_owner: null });
    expect(eventTypes(runId).slice(-2)).toEqual(['STEP_OUTCOME_UNKNOWN', 'RUN_NEEDS_ATTENTION']);
    expect(claimRun(db, B, t + 10_000, TTL)).toBeNull();
  });

  it('completeRun refuses while any step is not COMPLETED', () => {
    newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    expect(() => completeRun(db, a, ++t)).toThrow(InvalidTransitionOrFenced);
  });
});

describe('transitionStepOperator', () => {
  it('only works when the run holds no live lease, and only for operator transitions', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order');
    startStep(db, a, 'generate_qr', { now: ++t });
    const op = (from: 'FAILED' | 'NEEDS_ATTENTION', to: 'RETRYING' | 'COMPLETED', now: number) =>
      withImmediateTx(db, () => transitionStepOperator(db, runId, 'generate_qr', [from], to, now));

    expect(() => withImmediateTx(db, () => transitionStepOperator(db, runId, 'generate_qr', ['RUNNING'], 'COMPLETED', t))).toThrow(/illegal/);

    markNeedsAttention(db, a, 'generate_qr', { error: 'unknown' }, ++t);
    expect(op('NEEDS_ATTENTION', 'COMPLETED', ++t).status).toBe('COMPLETED');
  });

  it('is blocked while a worker holds a live lease', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    startStep(db, a, 'receive_order', { now: ++t });
    failStep(db, a, 'receive_order', { error: 'bad', errorClass: 'PERMANENT' }, ++t);
    // Simulate a live lease on the run (e.g. a worker that claimed it again).
    db.prepare(`UPDATE workflow_runs SET lease_owner = ?, lease_expires_at = ? WHERE id = ?`).run(B.workerId, t + TTL, runId);
    expect(() => withImmediateTx(db, () => transitionStepOperator(db, runId, 'receive_order', ['FAILED'], 'RETRYING', t + 1))).toThrow(
      InvalidTransitionOrFenced,
    );
    expect(withImmediateTx(db, () => transitionStepOperator(db, runId, 'receive_order', ['FAILED'], 'RETRYING', t + TTL + 1)).status).toBe(
      'RETRYING',
    );
  });
});

describe('read models', () => {
  it('getRunView: StepView with server-side provenance, events after an id, lease', () => {
    const { runId } = newRun();
    const a = claimRun(db, A, t, TTL)!;
    runStep(a, 'receive_order', { orderId: 'ORD-901' });
    runStep(a, 'generate_qr', { ticketId: 'QR-901-A7F' });
    startStep(db, a, 'send_email', { now: ++t });
    scheduleRetry(db, a, 'send_email', { error: 'HTTP 503', errorClass: 'RETRYABLE', delayMs: 0 }, ++t);

    const b = claimRun(db, B, ++t, TTL)!;
    markStepReused(db, b, 'receive_order', ++t);
    markStepReused(db, b, 'generate_qr', ++t);
    startStep(db, b, 'send_email', { now: ++t });
    completeStep(db, b, 'send_email', { output: { emailId: 'EM-901-X' }, replayed: true }, ++t);
    runStep(b, 'update_sheet', { rowId: 'ROW-901-Y' });
    completeRun(db, b, ++t);

    const v = getRunView(db, runId)!;
    expect(v.run).toMatchObject({ id: runId, status: 'COMPLETED', triggerKey: 'ORD-901', input: INPUT, lastWorkerId: B.workerId });
    expect(v.lease).toEqual({ owner: null, epoch: 2, expiresAt: null });
    const byNode = Object.fromEntries(v.steps.map((s) => [s.nodeId, s]));
    expect(byNode.receive_order!).toMatchObject({ provenance: ['REUSED_FROM_CHECKPOINT'], outputSummary: 'ORD-901', providerIdempotent: false });
    expect(byNode.generate_qr!).toMatchObject({ provenance: ['REUSED_FROM_CHECKPOINT'], outputSummary: 'QR-901-A7F', reusedCount: 1 });
    expect(byNode.send_email!).toMatchObject({ provenance: ['RETRIED', 'DEDUPED_BY_PROVIDER'], attempt: 2, dedupedOnRetry: true });
    expect(byNode.update_sheet!).toMatchObject({ provenance: ['FIRST_RUN'], outputSummary: 'ROW-901-Y' });
    expect(byNode.send_email!.idempotencyKey).toBe(`${runId}:send_email`);

    const after = v.events[5]!.id;
    expect(getRunView(db, runId, after)!.events.every((e) => e.id > after)).toBe(true);
    expect(new Set(v.events.map((e) => e.workerPid).filter(Boolean))).toEqual(new Set([A.pid, B.pid]));
    expect(getRunView(db, 'missing')).toBeNull();
  });

  it('listRuns filters by workflow, newest first', () => {
    newRun('ORD-1');
    t += 5;
    newRun('ORD-2');
    expect(listRuns(db, DEFAULT_WORKFLOW_ID).map((r) => r.triggerKey)).toEqual(['ORD-2', 'ORD-1']);
    expect(listRuns(db, 'other')).toEqual([]);
    expect(listRuns(db)).toHaveLength(2);
  });
});
