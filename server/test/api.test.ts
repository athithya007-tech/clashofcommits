/**
 * A-13 route tests (PRD.md v1.1 §8, §11 SEC-2/4/9/10): the real Express app in-process, a real engine.db, the real
 * game (mock/src/server.ts) on a loopback port and a fake supervisor.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockServer, type MockServerHandle } from '../../mock/src/server';
import { RunDetail, RunSummary, SystemStatus, WorkflowDetail } from '../../shared/types';
import { createApi, listen, type Api } from '../src/api';
import { openEngineDb, type DB } from '../src/db';
import { recordEvent } from '../src/repo';
import type { Supervisor, WorkerStatus } from '../src/supervisor';
import { t1 } from './helpers';

let dir: string;
let db: DB;
let game: MockServerHandle;
let api: Api;
let server: Server;
let base: string;
let killed = 0;
const sup = { pid: 4242 as number | null, held: false, calls: [] as string[] };

const fakeSupervisor: Supervisor = {
  get child() { return null; },
  start: () => { sup.calls.push('start'); sup.held = false; return 4243; },
  kill: () => { sup.calls.push('kill'); return sup.pid ? { killedPid: sup.pid } : null; },
  stop: () => { sup.calls.push('stop'); sup.held = true; return { killedPid: sup.pid }; },
  status: (): WorkerStatus => ({ alive: true, pid: sup.pid, workerId: `worker-${sup.pid}`, heartbeatAgoMs: 10, held: sup.held }),
  shutdown: () => {},
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-api-'));
  db = openEngineDb(join(dir, 'engine.db'));
  game = createMockServer({ dbPath: join(dir, 'mock.db'), seed: 42 });
  const mockUrl = `http://127.0.0.1:${(await game.start(0, '127.0.0.1')).port}`;
  killed = 0;
  sup.calls = [];
  sup.held = false;
  api = createApi({
    db, supervisor: fakeSupervisor, mockUrl, boot: { bootCount: 3, bootedAt: 1000 },
    framesDir: join(dir, 'frames'), guardianFile: join(dir, 'guardian.json'), killServer: () => { killed++; },
    sse: { pollMs: 20, systemMs: 50 },
  });
  await api.refreshSystem();
  const l = await listen(api.app, 0);
  server = l.server;
  base = `http://127.0.0.1:${l.port}`;
});
afterEach(async () => {
  api.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await game.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noExplicitAny: dynamic HTTP test JSON helper across 80+ assertions
async function call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: method === 'GET' ? headers : { 'content-type': 'application/json', ...headers },
    ...(method === 'GET' ? {} : { body: body === undefined ? '{}' : JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as T };
}

async function queuedRun(raids = 2): Promise<{ wfId: string; runId: string }> {
  const wf = await call('POST', '/api/workflows', { name: 'Farm', templateId: 'dead-base-farmer' });
  const { def, g } = t1(raids);
  await call('PUT', `/api/workflows/${wf.body.id}`, { draft: def, guardrails: g });
  const q = await call('POST', `/api/workflows/${wf.body.id}/publish-and-queue`, { count: 1 });
  return { wfId: wf.body.id, runId: q.body.runIds[0] };
}

describe('§8 conventions and security', () => {
  it('SEC-2: a mutating request without application/json → 415; CORS allows only the Studio origin', async () => {
    const r = await fetch(`${base}/api/workflows`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"name":"x"}' });
    expect(r.status).toBe(415);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    const ok = await fetch(`${base}/api/workflows`, { headers: { origin: 'http://localhost:5173' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const evil = await fetch(`${base}/api/workflows`, { headers: { origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('malformed JSON and zod failures → 400 with the error envelope; unknown route → 404', async () => {
    const bad = await fetch(`${base}/api/workflows`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    expect(bad.status).toBe(400);
    const z = await call('POST', '/api/workflows', { name: '' });
    expect(z.status).toBe(400);
    expect(z.body.error).toMatchObject({ code: 'INVALID_REQUEST' });
    expect((await call('GET', '/api/nope')).body.error.code).toBe('NOT_FOUND');
  });

  it('SEC-4: /api/frames/:sha only accepts 64 hex chars; serves immutable PNGs', async () => {
    expect((await call('GET', '/api/frames/..%2F..%2Fengine.db')).status).toBe(400);
    expect((await call('GET', `/api/frames/${'A'.repeat(64)}`)).status).toBe(400);
    expect((await call('GET', `/api/frames/${'a'.repeat(64)}`)).status).toBe(404);
    mkdirSync(join(dir, 'frames'), { recursive: true });
    const sha = 'b'.repeat(64);
    writeFileSync(join(dir, 'frames', `${sha}.png`), Buffer.from('\x89PNG fake'));
    const r = await fetch(`${base}/api/frames/${sha}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('image/png');
    expect(r.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it('strict input validation on query/path params & proxied game chaos + sanitized 502 error', async () => {
    const { runId } = await queuedRun();
    expect((await call('DELETE', '/api/chaos/flags/abc')).status).toBe(400);
    expect((await call('DELETE', '/api/chaos/flags/0')).status).toBe(400);
    expect((await call('GET', `/api/runs/${runId}/events?after=abc`)).status).toBe(400);
    expect((await call('GET', `/api/runs/${runId}/events?limit=0`)).status).toBe(400);
    expect((await call('GET', '/api/runs?workflowId=../../bad')).status).toBe(400);
    expect((await call('POST', '/api/game/chaos', { fault: 'NOT_A_FAULT' })).status).toBe(400);

    await game.close();
    const down = await call('GET', `/api/runs/${runId}/invariants`);
    expect(down.status).toBe(502);
    expect(down.body.error.message).toBe('unable to fetch game evidence');
    const scrDown = await call('GET', '/api/game/screen.png');
    expect(scrDown.status).toBe(502);
    expect(scrDown.body.error.message).toBe('game service is unreachable');
    expect(JSON.stringify(scrDown.body)).not.toContain('127.0.0.1');
  });
});

describe('§8.1 workflows, templates, schedules', () => {
  it('templates; create from template; get; put saves even an invalid draft; validate; publish', async () => {
    const tpl = await call('GET', '/api/templates');
    expect(tpl.body.map((t: { id: string }) => t.id)).toContain('dead-base-farmer');
    const wf = await call('POST', '/api/workflows', { name: 'Farm', templateId: 'dead-base-farmer' });
    expect(wf.status).toBe(201);
    expect(WorkflowDetail.parse(wf.body).latestVersion).toBe(0);
    expect((await call('GET', '/api/workflows')).body).toEqual([expect.objectContaining({ id: wf.body.id, name: 'Farm', latestVersion: 0 })]);
    expect((await call('POST', '/api/workflows', { name: 'x', templateId: 'nope' })).status).toBe(404);

    const broken = { nodes: wf.body.draft.nodes.filter((n: { config: { kind: string } }) => n.config.kind !== 'trigger'), edges: [] };
    const put = await call('PUT', `/api/workflows/${wf.body.id}`, { name: 'Renamed', draft: broken, guardrails: wf.body.guardrails });
    expect(put.status).toBe(200);
    expect(put.body.workflow.name).toBe('Renamed');
    expect(put.body.validation.ok).toBe(false);
    expect((await call('PUT', `/api/workflows/${wf.body.id}`, { draft: { nodes: [] }, guardrails: wf.body.guardrails })).status).toBe(400);

    const pub = await call('POST', `/api/workflows/${wf.body.id}/publish`);
    expect(pub.status).toBe(400);
    expect(pub.body.error.code).toBe('INVALID_GRAPH');
    expect(Array.isArray(pub.body.error.details)).toBe(true);

    const { def, g } = t1();
    expect((await call('POST', `/api/workflows/${wf.body.id}/validate`, { draft: def, guardrails: g })).body).toEqual({ ok: true, errors: [] });
    await call('PUT', `/api/workflows/${wf.body.id}`, { draft: def, guardrails: g });
    const ok = await call('POST', `/api/workflows/${wf.body.id}/publish`);
    expect(ok.body).toMatchObject({ version: 1, contentHash: expect.any(String) });
    expect((await call('GET', `/api/workflows/${wf.body.id}`)).body.versions).toHaveLength(1);
  });

  it('publish-and-queue (Lock & Queue) creates count runs', async () => {
    const wf = await call('POST', '/api/workflows', { name: 'Farm', templateId: 'dead-base-farmer' });
    const q = await call('POST', `/api/workflows/${wf.body.id}/publish-and-queue`, { count: 3 });
    expect(q.status).toBe(200);
    expect(q.body.runIds).toHaveLength(3);
    expect((await call('POST', `/api/workflows/${wf.body.id}/publish-and-queue`, { count: 9 })).status).toBe(400);
  });

  it('schedules: create with 3-fire preview, INVALID_CRON, patch, delete', async () => {
    const wf = await call('POST', '/api/workflows', { name: 'Farm', templateId: 'dead-base-farmer' });
    expect((await call('POST', '/api/schedules', { workflowId: wf.body.id, cronExpr: 'not a cron' })).body.error.code).toBe('INVALID_CRON');
    const s = await call('POST', '/api/schedules', { workflowId: wf.body.id, cronExpr: '*/5 * * * *' });
    expect(s.status).toBe(201);
    expect(s.body.preview).toHaveLength(3);
    expect(s.body.schedule).toMatchObject({ enabled: true, nextRunAt: s.body.preview[0], lastFiredAt: null });
    expect((await call('GET', `/api/schedules?workflowId=${wf.body.id}`)).body).toHaveLength(1);
    expect((await call('PATCH', `/api/schedules/${s.body.schedule.id}`, { enabled: false })).body.enabled).toBe(false);
    expect((await call('DELETE', `/api/schedules/${s.body.schedule.id}`)).status).toBe(204);
    expect((await call('DELETE', `/api/schedules/${s.body.schedule.id}`)).status).toBe(404);
  });
});

describe('§8.2 runs', () => {
  it('POST /api/runs: 409 NOT_PUBLISHED, 201 created, 200 deduplicated by triggerKey', async () => {
    const wf = await call('POST', '/api/workflows', { name: 'Farm', templateId: 'dead-base-farmer' });
    const np = await call('POST', '/api/runs', { workflowId: wf.body.id });
    expect([np.status, np.body.error.code]).toEqual([409, 'NOT_PUBLISHED']);
    await call('POST', `/api/workflows/${wf.body.id}/publish`);
    const a = await call('POST', '/api/runs', { workflowId: wf.body.id, triggerKey: 'k1' });
    const b = await call('POST', '/api/runs', { workflowId: wf.body.id, triggerKey: 'k1' });
    expect([a.status, a.body.deduplicated, b.status, b.body.deduplicated]).toEqual([201, false, 200, true]);
    expect(b.body.runId).toBe(a.body.runId);
  });

  it('list + detail read models parse against the shared schemas; queue positions; events', async () => {
    const { runId } = await queuedRun(3);
    const second = await queuedRun(2);
    const list = await call('GET', '/api/runs');
    const runs = list.body.map((r: unknown) => RunSummary.parse(r));
    expect(runs.map((r: RunSummary) => [r.id, r.queuePosition])).toEqual([[second.runId, 2], [runId, 1]]);
    expect(runs[1]).toMatchObject({ status: 'PENDING', maxRaids: 3, raidsCompleted: 0, triggerKind: 'MANUAL' });
    const detail = RunDetail.parse((await call('GET', `/api/runs/${runId}`)).body);
    expect(detail.run).toMatchObject({ id: runId, leaseEpoch: 0, cursorNodeId: expect.any(String) });
    expect(detail.lastEventId).toBeGreaterThan(0);
    expect((await call('GET', '/api/runs/run_missing')).status).toBe(404);
    const ev = await call('GET', `/api/runs/${runId}/events?after=0`);
    expect(ev.body.map((e: { type: string }) => e.type)).toContain('RUN_CREATED');
    expect((await call('GET', `/api/runs/${runId}/events?after=${detail.lastEventId}`)).body).toEqual([]);
    expect((await call('GET', `/api/runs/${runId}/reports`)).body).toEqual([]);
    const ex = await fetch(`${base}/api/runs/${runId}/export`);
    expect(ex.headers.get('content-disposition')).toContain('attachment');
    expect(Object.keys((await ex.json()) as object)).toEqual(expect.arrayContaining(['run', 'steps', 'intents', 'raids', 'events']));
    const inv = await call('GET', `/api/runs/${runId}/invariants`);
    expect(inv.body.map((i: { id: string }) => i.id)).toHaveLength(8);
  });

  it('pause / resume / cancel transitions', async () => {
    const { runId } = await queuedRun();
    expect((await call('POST', `/api/runs/${runId}/pause`)).status).toBe(200);
    expect(db.prepare(`SELECT pause_requested FROM workflow_runs WHERE id = ?`).pluck().get(runId)).toBe(1);
    expect((await call('POST', `/api/runs/${runId}/resume`)).status).toBe(200); // withdraws the request
    db.prepare(`UPDATE workflow_runs SET status = 'PAUSED', pause_requested = 0 WHERE id = ?`).run(runId);
    expect((await call('POST', `/api/runs/${runId}/resume`)).body.status).toBe('PENDING');
    db.prepare(`UPDATE workflow_runs SET status = 'RUNNING', lease_owner = 'worker-1', lease_expires_at = ? WHERE id = ?`).run(Date.now() + 9999, runId);
    expect((await call('POST', `/api/runs/${runId}/cancel`)).body.status).toBe('RUNNING');
    expect(db.prepare(`SELECT pause_requested FROM workflow_runs WHERE id = ?`).pluck().get(runId)).toBe(2);
    db.prepare(`UPDATE workflow_runs SET status = 'PAUSED' WHERE id = ?`).run(runId);
    expect((await call('POST', `/api/runs/${runId}/cancel`)).body.status).toBe('CANCELLED');
    const again = await call('POST', `/api/runs/${runId}/cancel`);
    expect([again.status, again.body.error.code]).toEqual([409, 'INVALID_STATE']);
    expect((await call('POST', `/api/runs/${runId}/steps/stp_x/resolve`, { decision: 'MARK_APPLIED' })).status).toBe(404);
    expect((await call('POST', `/api/runs/${runId}/steps/stp_x/resolve`, { decision: 'NOPE' })).status).toBe(400);
  });
});

describe('§8.3 game proxy, system, worker, chaos, judge, reset', () => {
  it('system status matches SystemStatus', async () => {
    const s = SystemStatus.parse((await call('GET', '/api/system')).body);
    expect(s.server).toEqual({ pid: process.pid, bootCount: 3, bootedAt: 1000 });
    expect(s.game.reachable).toBe(true);
    expect(s.gameChaos).not.toBeNull();
    expect(s.worker).toMatchObject({ pid: 4242, held: false });
    expect(s.guardian).toBeNull();
  });

  it('game proxy: screen.png, evidence, chaos, restart-app; reset refuses while a run is active', async () => {
    const png = await fetch(`${base}/api/game/screen.png`);
    expect(png.status).toBe(200);
    expect(Buffer.from(await png.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG');
    expect((await call('GET', '/api/game/evidence')).body.totals).toBeDefined();
    expect((await call('POST', '/api/game/chaos', { fault: 'GEM_POPUP_TRAP' })).body.gemTrapArmed).toBe(true);
    expect((await call('GET', '/api/game/chaos')).body.gemTrapArmed).toBe(true);
    expect((await call('POST', '/api/game/restart-app')).status).toBe(200);
    const { runId } = await queuedRun();
    db.prepare(`UPDATE workflow_runs SET status = 'RUNNING' WHERE id = ?`).run(runId);
    expect((await call('POST', '/api/game/reset')).body.error.code).toBe('RUN_ACTIVE');
  });

  it('worker kill / stop / start and server kill', async () => {
    expect((await call('POST', '/api/worker/kill')).status).toBe(202);
    expect((await call('POST', '/api/worker/stop')).body).toEqual({ killedPid: 4242 });
    expect((await call('POST', '/api/worker/start')).body).toMatchObject({ pid: 4243 });
    expect(sup.calls).toEqual(['kill', 'stop', 'start']);
    const k = await call('POST', '/api/server/kill');
    expect([k.status, k.body.pid]).toEqual([202, process.pid]);
    await new Promise((r) => setTimeout(r, 150));
    expect(killed).toBe(1);
  });

  it('chaos flags CRUD and the judge flag', async () => {
    const f = await call('POST', '/api/chaos/flags', { point: 'BEFORE_ACTION', raidIndex: 2, effect: 'KILL_WORKER' });
    expect(f.status).toBe(201);
    expect(f.body).toMatchObject({ point: 'BEFORE_ACTION', raidIndex: 2, nodeKind: null, effect: 'KILL_WORKER' });
    expect((await call('POST', '/api/chaos/flags', { point: 'NOW', effect: 'KILL_WORKER' })).status).toBe(400);
    const j = await call('POST', '/api/judge', {});
    expect(j.body).toEqual({ armed: true, flagId: expect.any(Number) });
    const flags = (await call('GET', '/api/chaos/flags')).body;
    expect(flags.find((x: { id: number }) => x.id === j.body.flagId)).toMatchObject({
      point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'deploy_pattern', effect: 'JUDGE_FULL',
    });
    expect((await call('DELETE', `/api/chaos/flags/${f.body.id}`)).status).toBe(204);
    expect((await call('DELETE', `/api/chaos/flags/${f.body.id}`)).status).toBe(404);
  });

  it('SEC-10 demo reset: 409 while active, force wipes runs and re-seeds templates', async () => {
    const { runId } = await queuedRun();
    db.prepare(`UPDATE workflow_runs SET status = 'RUNNING' WHERE id = ?`).run(runId);
    expect((await call('POST', '/api/demo/reset', {})).status).toBe(409);
    const r = await call('POST', '/api/demo/reset', { force: true });
    expect(r.body).toMatchObject({ ok: true, workflowIds: ['wf_dead-base-farmer'] });
    expect((await call('GET', '/api/runs')).body).toEqual([]);
    expect((await call('GET', '/api/workflows')).body).toEqual([expect.objectContaining({ id: 'wf_dead-base-farmer', latestVersion: 1 })]);
    expect(sup.calls).toContain('kill');
  });
});

describe('§8.4 sandbox, alerts, settings', () => {
  it('sandbox: test runs in a child process; red team lists S1–S11 and runs one', async () => {
    const r = await call('POST', '/api/sandbox/test', { code: "return {verdict:'yes', reason: String(input.raidIndex)}" });
    expect(r.body).toMatchObject({ ok: true, verdict: 'yes', reason: '1' });
    expect((await call('POST', '/api/sandbox/test', { code: '' })).status).toBe(400);
    expect((await call('GET', '/api/sandbox/redteam')).body.map((c: { id: string }) => c.id)).toEqual(
      ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11']);
    expect((await call('POST', '/api/sandbox/redteam/S11')).body).toMatchObject({ id: 'S11', pass: true, result: { verdict: 'no' } });
    expect((await call('POST', '/api/sandbox/redteam/S99')).status).toBe(404);
  }, 20_000);

  it('SEC-9: the webhook URL must be a Discord webhook and is returned masked', async () => {
    expect((await call('GET', '/api/settings/alerts')).body).toEqual({ configured: false, maskedUrl: null });
    expect((await call('PUT', '/api/settings/alerts', { webhookUrl: 'http://127.0.0.1:4000/api/server/kill' })).status).toBe(400);
    const url = `https://discord.com/api/webhooks/123/${'s'.repeat(40)}`;
    const r = await call('PUT', '/api/settings/alerts', { webhookUrl: url });
    expect(r.body).toEqual({ configured: true, maskedUrl: `${url.slice(0, 40)}…` });
    expect(JSON.stringify((await call('GET', '/api/settings/alerts')).body)).not.toContain('s'.repeat(40));
    expect((await call('PUT', '/api/settings/alerts', { webhookUrl: null })).body.configured).toBe(false);
  });

  it('test alert is queued and listed; requeue-local', async () => {
    expect((await call('POST', '/api/alerts/test')).status).toBe(202);
    const list = (await call('GET', '/api/alerts')).body;
    expect(list[0]).toMatchObject({ kind: 'TEST', status: 'PENDING' });
    expect((await call('POST', '/api/alerts/requeue-local')).body).toEqual({ requeued: 0 });
  });
});

// ---------------------------------------------------------------------------
// §8.5 SSE
// ---------------------------------------------------------------------------

interface SseMsg { id?: string; event?: string; data?: string }

/** Minimal SSE reader: returns messages until `until` is satisfied, then aborts the stream. */
async function readSse(path: string, until: (msgs: SseMsg[]) => boolean, headers: Record<string, string> = {}, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const res = await fetch(base + path, { headers, signal: ctrl.signal });
  const msgs: SseMsg[] = [];
  let buf = '';
  let retry: string | null = null;
  try {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    while (!until(msgs)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const m: SseMsg = {};
        for (const line of block.split('\n')) {
          if (line.startsWith('retry: ')) retry = line.slice(7);
          else if (line.startsWith('id: ')) m.id = line.slice(4);
          else if (line.startsWith('event: ')) m.event = line.slice(7);
          else if (line.startsWith('data: ')) m.data = line.slice(6);
        }
        if (m.event) msgs.push(m);
      }
    }
  } catch {
    /* aborted */
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return { res, msgs, retry };
}

describe('§8.5 SSE stream', () => {
  it('headers, retry, engine events with ids, and system frames', async () => {
    const { runId } = await queuedRun();
    const { res, msgs, retry } = await readSse(`/api/stream?runId=${runId}`, (m) => m.some((x) => x.event === 'system') && m.some((x) => x.event === 'RUN_CREATED'));
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(retry).toBe('1000');
    const created = msgs.find((m) => m.event === 'RUN_CREATED')!;
    expect(JSON.parse(created.data!)).toMatchObject({ id: Number(created.id), type: 'RUN_CREATED', runId });
    const sys = msgs.find((m) => m.event === 'system')!;
    expect(sys.id).toBeUndefined();
    expect(SystemStatus.safeParse(JSON.parse(sys.data!)).success).toBe(true);
  });

  it('streams new events live and filters by run', async () => {
    const a = await queuedRun();
    const b = await queuedRun();
    const reading = readSse(`/api/stream?runId=${a.runId}`, (m) => m.some((x) => x.event === 'RAID_STARTED'));
    await new Promise((r) => setTimeout(r, 100));
    recordEvent(db, { runId: b.runId, type: 'RAID_COMPLETED', payload: {} });
    recordEvent(db, { runId: a.runId, type: 'RAID_STARTED', payload: {} });
    const { msgs } = await reading;
    expect(msgs.some((m) => m.event === 'RAID_COMPLETED')).toBe(false);
    expect(msgs.filter((m) => m.id).every((m) => JSON.parse(m.data!).runId === a.runId)).toBe(true);
  });

  it('reconnect with Last-Event-ID replays exactly the missed events (also ?after=)', async () => {
    const { runId } = await queuedRun();
    const first = await readSse(`/api/stream?runId=all`, (m) => m.some((x) => x.event === 'RUN_CREATED'));
    const lastId = Math.max(...first.msgs.filter((m) => m.id).map((m) => Number(m.id)));
    // events written while the client was disconnected
    const missed = [
      recordEvent(db, { runId, type: 'LEASE_CLAIMED', payload: {} }),
      recordEvent(db, { runId, type: 'RUN_STARTED', payload: {} }),
    ];
    const replay = await readSse(`/api/stream?runId=all`, (m) => m.filter((x) => x.id).length >= 2, { 'Last-Event-ID': String(lastId) });
    expect(replay.msgs.filter((m) => m.id).map((m) => Number(m.id))).toEqual(missed);
    const viaQuery = await readSse(`/api/stream?runId=${runId}&after=${missed[0]}`, (m) => m.filter((x) => x.id).length >= 1);
    expect(viaQuery.msgs.filter((m) => m.id).map((m) => Number(m.id))).toEqual([missed[1]]);
    // header wins over ?after
    const both = await readSse(`/api/stream?after=0`, (m) => m.filter((x) => x.id).length >= 1, { 'Last-Event-ID': String(missed[0]) });
    expect(Number(both.msgs.find((m) => m.id)!.id)).toBe(missed[1]);
  });

  it('closes its timers when the client disconnects; rejects a bad runId; enforces maxConnections cap', async () => {
    await readSse('/api/stream?runId=all', (m) => m.some((x) => x.event === 'system'));
    await new Promise((r) => setTimeout(r, 100));
    expect(api.sse.connections).toBe(0);
    expect((await call('GET', '/api/stream?runId=../../x')).status).toBe(400);

    const cappedApi = createApi({
      db, supervisor: fakeSupervisor, mockUrl: 'http://127.0.0.1:4010', boot: { bootCount: 1, bootedAt: 1000 },
      sse: { pollMs: 50, systemMs: 100, maxConnections: 1 },
    });
    const cappedSrv = await listen(cappedApi.app, 0);
    const cappedBase = `http://127.0.0.1:${cappedSrv.port}`;
    const ctrl = new AbortController();
    try {
      const first = await fetch(`${cappedBase}/api/stream?runId=all`, { signal: ctrl.signal });
      expect(first.status).toBe(200);
      const second = await fetch(`${cappedBase}/api/stream?runId=all`);
      expect(second.status).toBe(429);
      expect(((await second.json()) as { error: { code: string } }).error.code).toBe('TOO_MANY_STREAMS');
    } finally {
      ctrl.abort();
      cappedApi.close();
      cappedSrv.server.closeAllConnections();
      await new Promise<void>((r) => cappedSrv.server.close(() => r()));
    }
  });
});
