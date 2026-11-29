/**
 * Reliability suite T1–T12 (SPEC.md §14) against real processes and real temp SQLite files.
 * Each test boots its own mock process + supervised worker process + API on fresh DBs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_WORKFLOW_ID, defaultWorkflowDefinition, openEngineDb, seedDefaultWorkflow } from '../src/db';
import {
  claimRun,
  completeStep,
  createRun as repoCreateRun,
  getRunEvents,
  getRunSteps,
  InvalidTransitionOrFenced,
  startStep,
} from '../src/repo';
import {
  createRun,
  evidence,
  patchNodeConfig,
  runVerifyScript,
  runView,
  setFault,
  startEnv,
  waitEvent,
  waitFor,
  waitRunStatus,
  waitStep,
  type TestEnv,
} from './helpers';

const NODES = ['receive_order', 'generate_qr', 'send_email', 'update_sheet'];
let env: TestEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

const stepOf = (v: Awaited<ReturnType<typeof runView>>, nodeId: string) => v.steps.find((s) => s.nodeId === nodeId)!;
const types = (v: Awaited<ReturnType<typeof runView>>) => v.events.map((e) => e.eventType);

// Tests within a file run one after another (vitest default); each owns its processes.
describe('reliability suite (real processes)', { timeout: 40_000 }, () => {
  it('T1 happy path: all HEALTHY → 4 steps once each, 1/1/1, exact event sequence', async () => {
    env = await startEnv();
    const runId = await createRun(env, 'ORD-100');
    const v = await waitRunStatus(env, runId, 'COMPLETED');

    for (const s of v.steps) expect(s).toMatchObject({ status: 'COMPLETED', attempt: 1, reusedCount: 0, provenance: ['FIRST_RUN'] });
    expect(types(v)).toEqual(['RUN_CREATED', 'LEASE_CLAIMED', ...NODES.flatMap(() => ['STEP_STARTED', 'STEP_COMPLETED']), 'RUN_COMPLETED']);
    expect(await evidence(env, 'ORD-100')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1, duplicatesBlocked: 0 });
  });

  it('T2 transient outage: email 503 → retry with backoff → HEALTHY → completes, emails=1', async () => {
    env = await startEnv();
    await setFault(env, 'email', 'OUTAGE_503');
    const runId = await createRun(env, 'ORD-200');
    await waitEvent(env, runId, 'STEP_RETRY_SCHEDULED', 'send_email');
    await setFault(env, 'email', 'HEALTHY');
    const v = await waitRunStatus(env, runId, 'COMPLETED');

    expect(stepOf(v, 'send_email')).toMatchObject({ status: 'COMPLETED', attempt: 2, provenance: ['RETRIED'] });
    expect(stepOf(v, 'receive_order').attempt).toBe(1);
    expect(stepOf(v, 'generate_qr').attempt).toBe(1);
    const emailEvents = v.events.filter((e) => e.nodeId === 'send_email').map((e) => e.eventType);
    expect(emailEvents.indexOf('STEP_RETRY_SCHEDULED')).toBeLessThan(emailEvents.indexOf('STEP_COMPLETED'));
    expect(await evidence(env, 'ORD-200')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
  });

  it('T3 SIGKILL worker while RETRYING → new worker reuses steps 1–2, retries only email; verify.ts exits 0', async () => {
    env = await startEnv();
    await setFault(env, 'email', 'OUTAGE_503');
    const runId = await createRun(env, 'ORD-901');
    await waitStep(env, runId, 'send_email', (s) => s.status === 'RETRYING', 'RETRYING');
    const ticketBefore = (await evidence(env, 'ORD-901')).ticketIds[0];

    const pidA = await env.killWorker();
    expect((await env.api('GET', '/api/worker/status')).body).toMatchObject({ alive: false, pid: pidA });
    const mid = await runView(env, runId);
    expect(mid.steps.map((s) => s.status)).toEqual(['COMPLETED', 'COMPLETED', 'RETRYING', 'PENDING']);
    expect(await evidence(env, 'ORD-901')).toMatchObject({ tickets: 1, emails: 0, sheetRows: 0 });

    await setFault(env, 'email', 'HEALTHY');
    const pidB = await env.startWorker();
    expect(pidB).not.toBe(pidA);
    const v = await waitRunStatus(env, runId, 'COMPLETED');

    for (const n of ['receive_order', 'generate_qr']) {
      expect(stepOf(v, n).attempt).toBe(1);
      expect(stepOf(v, n).reusedCount).toBeGreaterThanOrEqual(1);
      expect(stepOf(v, n).provenance).toContain('REUSED_FROM_CHECKPOINT');
    }
    expect(stepOf(v, 'send_email').attempt).toBeGreaterThanOrEqual(2);
    const pids = new Set(v.events.map((e) => e.workerPid).filter((p): p is number => p !== null));
    expect(pids).toEqual(new Set([pidA, pidB]));
    expect(v.events.find((e) => e.eventType === 'WORKER_STARTED' && e.workerPid === pidB)).toBeDefined();
    const claimB = v.events.find((e) => e.eventType === 'LEASE_CLAIMED' && e.workerPid === pidB)!;
    expect(claimB.payload).toEqual({ previousWorker: `worker-${pidA}` });
    expect(v.events.filter((e) => e.eventType === 'STEP_REUSED' && e.workerPid === pidB)).toHaveLength(2);

    const ext = await evidence(env, 'ORD-901');
    expect(ext).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
    expect(ext.ticketIds).toEqual([ticketBefore]);

    const verify = await runVerifyScript(env, 'ORD-901');
    expect(verify.output).toContain('RESULT: OK');
    expect(verify.code).toBe(0);
  });

  it('T4 crash after ticket side effect, before checkpoint → same key replayed, tickets=1, duplicates blocked=1', async () => {
    env = await startEnv();
    expect((await env.api('POST', '/api/chaos/crash', { nodeId: 'generate_qr' })).body.crashFlags).toEqual([
      { nodeId: 'generate_qr', point: 'AFTER_EFFECT_BEFORE_CHECKPOINT' },
    ]);
    const runId = await createRun(env, 'ORD-902');
    await env.waitWorkerExit(); // the worker SIGKILLed itself

    const mid = await runView(env, runId);
    expect(stepOf(mid, 'generate_qr')).toMatchObject({ status: 'RUNNING', attempt: 1 });
    expect(await evidence(env, 'ORD-902')).toMatchObject({ tickets: 1 }); // effect happened, checkpoint didn't
    expect((await env.api('GET', '/api/chaos')).body.crashFlags).toEqual([]); // one-shot

    await env.startWorker();
    const v = await waitRunStatus(env, runId, 'COMPLETED');
    expect(stepOf(v, 'generate_qr')).toMatchObject({ status: 'COMPLETED', attempt: 2, dedupedOnRetry: true });
    expect(stepOf(v, 'generate_qr').provenance).toEqual(['RETRIED', 'DEDUPED_BY_PROVIDER']);
    const t = types(v);
    for (const e of ['CHAOS_CRASH_TRIGGERED', 'LEASE_RECLAIMED', 'STEP_RECOVERING', 'STEP_DEDUPED']) expect(t).toContain(e);

    const ext = await evidence(env, 'ORD-902');
    expect(ext).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1, duplicatesBlocked: 1 });
    expect(ext.recent.filter((r) => r.service === 'tickets').map((r) => r.outcome).reverse()).toEqual(['CREATED', 'REPLAYED']);
    expect((await runVerifyScript(env, 'ORD-902')).code).toBe(0);
  });

  it('T5 permanent failure: email 400 → fails fast, no retry, step 4 untouched', async () => {
    env = await startEnv();
    await setFault(env, 'email', 'PERMANENT_400');
    const runId = await createRun(env, 'ORD-500');
    const v = await waitRunStatus(env, runId, 'FAILED');

    expect(stepOf(v, 'send_email')).toMatchObject({ status: 'FAILED', attempt: 1, errorClass: 'PERMANENT' });
    expect(stepOf(v, 'update_sheet')).toMatchObject({ status: 'PENDING', attempt: 0 });
    expect(types(v)).not.toContain('STEP_RETRY_SCHEDULED');
    expect(types(v).slice(-2)).toEqual(['STEP_FAILED', 'RUN_FAILED']);
    expect(v.run.errorMessage).toMatch(/PERMANENT/);
    expect(await evidence(env, 'ORD-500')).toMatchObject({ tickets: 1, emails: 0, sheetRows: 0 });
  });

  it('T6 attempts exhausted → FAILED; HEALTHY + operator resume → completes, steps 1–2 reused', async () => {
    env = await startEnv();
    await patchNodeConfig(env, 'send_email', { maxAttempts: 2, backoffMs: 100 });
    await setFault(env, 'email', 'OUTAGE_503');
    const runId = await createRun(env, 'ORD-600');
    const failed = await waitRunStatus(env, runId, 'FAILED');
    expect(stepOf(failed, 'send_email')).toMatchObject({ status: 'FAILED', attempt: 2, errorClass: 'RETRYABLE' });
    expect(stepOf(failed, 'send_email').lastError).toMatch(/attempts exhausted \(2\/2\)/);

    await setFault(env, 'email', 'HEALTHY');
    expect((await env.api('POST', `/api/runs/${runId}/resume`)).body).toEqual({ ok: true });
    const v = await waitRunStatus(env, runId, 'COMPLETED');

    expect(stepOf(v, 'receive_order').reusedCount).toBeGreaterThanOrEqual(1);
    expect(stepOf(v, 'generate_qr').reusedCount).toBeGreaterThanOrEqual(1);
    const t = types(v);
    const iFailed = t.indexOf('RUN_FAILED');
    const iResume = t.indexOf('OPERATOR_RESUME');
    expect(iFailed).toBeGreaterThan(-1);
    expect(iResume).toBeGreaterThan(iFailed);
    expect(t.indexOf('STEP_REUSED', iResume)).toBeGreaterThan(iResume);
    expect(t.at(-1)).toBe('RUN_COMPLETED');
    expect(await evidence(env, 'ORD-600')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
    expect((await env.api('POST', `/api/runs/${runId}/resume`)).status).toBe(409); // not resumable any more
  });

  it('T7 duplicate trigger: same order twice → one run, deduplicated:true, one ticket', async () => {
    env = await startEnv();
    const body = { workflowId: DEFAULT_WORKFLOW_ID, triggerKey: 'ORD-700', input: { orderId: 'ORD-700', buyerEmail: 'a@example.com', eventName: 'E' } };
    const [a, b] = [await env.api('POST', '/api/runs', body), await env.api('POST', '/api/runs', body)];
    expect(a).toMatchObject({ status: 201, body: { deduplicated: false } });
    expect(b).toMatchObject({ status: 200, body: { runId: a.body.runId, deduplicated: true } });

    const v = await waitRunStatus(env, a.body.runId, 'COMPLETED');
    expect(types(v)).toContain('RUN_DEDUPLICATED');
    expect((await env.api('GET', `/api/runs?workflowId=${DEFAULT_WORKFLOW_ID}`)).body.runs).toHaveLength(1);
    expect(await evidence(env, 'ORD-700')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
  });

  it('T8 invalid definitions (cycle, branch, orphan, unknown type) → 400, workflow unchanged', async () => {
    env = await startEnv({ autoStartWorker: false });
    const before = (await env.api('GET', `/api/workflows/${DEFAULT_WORKFLOW_ID}`)).body.workflow;
    const base = defaultWorkflowDefinition();
    const invalid = {
      cycle: { ...base, edges: [...base.edges, { source: 'update_sheet', target: 'generate_qr' }] },
      branch: { ...base, edges: [...base.edges, { source: 'generate_qr', target: 'update_sheet' }] },
      orphan: { ...base, edges: base.edges.slice(0, 2) },
      unknownType: { ...base, nodes: [...base.nodes, { id: 'charge', type: 'charge_card', label: 'Charge', config: base.nodes[1]!.config }] },
    };
    for (const [name, definition] of Object.entries(invalid)) {
      const r = await env.api('PUT', `/api/workflows/${DEFAULT_WORKFLOW_ID}`, { definition });
      expect(r.status, name).toBe(400);
      expect(r.body.error, name).toBe('INVALID_DEFINITION');
      expect(r.body.details.length, name).toBeGreaterThan(0);
    }
    expect((await env.api('GET', `/api/workflows/${DEFAULT_WORKFLOW_ID}`)).body.workflow).toEqual(before);

    const ok = await env.api('PUT', `/api/workflows/${DEFAULT_WORKFLOW_ID}`, { name: 'Renamed', definition: base });
    expect(ok.status).toBe(200);
    expect(ok.body.workflow).toMatchObject({ name: 'Renamed', version: before.version + 1 });
  });

  it('T9 zombie worker: stale epoch completeStep changes 0 rows and throws InvalidTransitionOrFenced', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stepledger-t9-'));
    const db = openEngineDb(join(dir, 'engine.db'));
    try {
      seedDefaultWorkflow(db);
      const { runId } = repoCreateRun(db, { workflowId: DEFAULT_WORKFLOW_ID, triggerKey: 'ORD-9', input: { orderId: 'ORD-9' } });
      const now = Date.now();
      const a = claimRun(db, { workerId: 'worker-A', pid: 1 }, now, 1500)!;
      expect(a.epoch).toBe(1);
      startStep(db, a, 'receive_order', { now });
      db.prepare(`UPDATE workflow_runs SET lease_expires_at = ? WHERE id = ?`).run(now - 1, runId); // force lease expiry
      const b = claimRun(db, { workerId: 'worker-B', pid: 2 }, now + 1, 1500)!;
      expect(b.epoch).toBe(2);

      const stepBefore = getRunSteps(db, runId).find((s) => s.node_id === 'receive_order');
      const eventsBefore = getRunEvents(db, runId).length;
      expect(() => completeStep(db, a, 'receive_order', { output: { zombie: true }, replayed: false })).toThrow(InvalidTransitionOrFenced);
      expect(getRunSteps(db, runId).find((s) => s.node_id === 'receive_order')).toEqual(stepBefore);
      expect(getRunEvents(db, runId)).toHaveLength(eventsBefore);
      expect(getRunEvents(db, runId).filter((e) => e.workerId === 'worker-A' && e.eventType !== 'LEASE_CLAIMED' && e.eventType !== 'STEP_STARTED')).toEqual([]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('T10 keyless provider + crash after send_email → NEEDS_ATTENTION, emails=1; mark-done finishes the run', async () => {
    env = await startEnv();
    await patchNodeConfig(env, 'send_email', { providerIdempotent: false });
    await env.api('POST', '/api/chaos/crash', { nodeId: 'send_email' });
    const runId = await createRun(env, 'ORD-903');
    await env.waitWorkerExit();
    expect(await evidence(env, 'ORD-903')).toMatchObject({ emails: 1 });

    await env.startWorker();
    const v = await waitRunStatus(env, runId, 'NEEDS_ATTENTION');
    expect(stepOf(v, 'send_email')).toMatchObject({ status: 'NEEDS_ATTENTION', errorClass: 'UNCERTAIN', attempt: 1, providerIdempotent: false });
    expect(types(v)).toContain('STEP_OUTCOME_UNKNOWN');
    expect(await evidence(env, 'ORD-903')).toMatchObject({ emails: 1 }); // no second send
    const emailReqs = (await evidence(env, 'ORD-903')).recent.filter((r) => r.service === 'email');
    expect(emailReqs).toHaveLength(1);
    expect(emailReqs[0]!.idempotencyKey).toBeNull(); // keyless

    expect((await env.api('POST', `/api/runs/${runId}/steps/send_email/mark-done`)).body).toEqual({ ok: true });
    const done = await waitRunStatus(env, runId, 'COMPLETED');
    expect(stepOf(done, 'update_sheet').status).toBe('COMPLETED');
    expect(types(done)).toContain('OPERATOR_MARK_DONE');
    expect(await evidence(env, 'ORD-903')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
  });

  it('T11 timeout after the effect: SLOW_TIMEOUT then HEALTHY → retry with same key is deduped, emails=1', async () => {
    env = await startEnv({ workerEnv: { HTTP_TIMEOUT_MS: '500' }, mockSlowMs: 2000 });
    await setFault(env, 'email', 'SLOW_TIMEOUT');
    const runId = await createRun(env, 'ORD-110');
    const retry = await waitEvent(env, runId, 'STEP_RETRY_SCHEDULED', 'send_email');
    expect(String(retry.payload.error)).toMatch(/Timeout/);
    await setFault(env, 'email', 'HEALTHY');
    const v = await waitRunStatus(env, runId, 'COMPLETED');

    expect(stepOf(v, 'send_email')).toMatchObject({ attempt: 2, dedupedOnRetry: true });
    expect(types(v)).toContain('STEP_DEDUPED');
    expect(await evidence(env, 'ORD-110')).toMatchObject({ emails: 1, duplicatesBlocked: 1 });
  });

  it('T12 two workers polling one run → one owner per epoch, run completes once, 1/1/1', async () => {
    env = await startEnv();
    const extra = env.spawnExtraWorker();
    await waitFor('second worker heartbeat', () =>
      env!.db.prepare(`SELECT 1 FROM workers WHERE id = ? AND heartbeat_at > ?`).get(`worker-${extra.pid}`, Date.now() - 2000),
    );
    const runId = await createRun(env, 'ORD-120');
    const v = await waitRunStatus(env, runId, 'COMPLETED');
    await waitFor('settle', () => true);

    const claims = v.events.filter((e) => e.eventType === 'LEASE_CLAIMED' || e.eventType === 'LEASE_RECLAIMED');
    const epochs = claims.map((c) => c.leaseEpoch);
    expect(new Set(epochs).size).toBe(epochs.length); // exactly one claim per epoch
    expect(types(v).filter((t) => t === 'RUN_COMPLETED')).toHaveLength(1);
    for (const n of NODES) expect(v.events.filter((e) => e.eventType === 'STEP_COMPLETED' && e.nodeId === n)).toHaveLength(1);
    expect(await evidence(env, 'ORD-120')).toMatchObject({ tickets: 1, emails: 1, sheetRows: 1 });
  });
});
