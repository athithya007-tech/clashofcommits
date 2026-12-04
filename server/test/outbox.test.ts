/** A-15 / A-T-OUTBOX: Discord outbox dispatcher (§9.8) against a local stub HTTP server. */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DiscordBody } from '../../shared/types';
import { backoffMs, createOutbox, fallbackFormat, retryAfterMs } from '../src/alerts/outbox';
import { openEngineDb, type DB } from '../src/db';
import { enqueueTestAlert, getEvents, listDeliveries } from '../src/repo';

let server: Server;
let base = '';
let reply: { status: number; body?: string; headers?: Record<string, string> } = { status: 204 };
const received: unknown[] = [];
let dir = '';
let db: DB;
let clock = 1_000_000;

beforeAll(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c: Buffer) => { b += c.toString(); });
    req.on('end', () => {
      received.push(JSON.parse(b));
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
      res.end(reply.body ?? '');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-outbox-'));
  db = openEngineDb(join(dir, 'engine.db'));
  received.length = 0;
  clock = 1_000_000;
  return () => { db.close(); rmSync(dir, { recursive: true, force: true }); };
});

const outbox = (url: string | null) => createOutbox({ db, getUrl: () => url, now: () => clock, log: () => undefined });
const row = (id: number) => listDeliveries(db).find((d) => d.id === id)!;

describe('A-T-OUTBOX', () => {
  it('no URL → LOCAL_ONLY, nothing sent', async () => {
    const id = enqueueTestAlert(db, clock);
    expect(await outbox(null).tick()).toBe(1);
    expect(row(id)).toMatchObject({ status: 'LOCAL_ONLY', attempts: 0 });
    expect(received).toHaveLength(0);
  });

  it('2xx → DELIVERED with a valid Discord body and WEBHOOK_DELIVERED', async () => {
    reply = { status: 204 };
    const id = enqueueTestAlert(db, clock);
    await outbox(`${base}/ok`).tick();
    expect(row(id)).toMatchObject({ status: 'DELIVERED', attempts: 1, http_status: 204, delivered_at: clock });
    expect(DiscordBody.safeParse(received[0]).success).toBe(true);
    expect(getEvents(db, {}).some((e) => e.type === 'WEBHOOK_DELIVERED')).toBe(true);
  });

  it('429 with retry_after → RETRYING with that delay; not re-sent before it is due', async () => {
    reply = { status: 429, body: JSON.stringify({ retry_after: 2.5 }) };
    const id = enqueueTestAlert(db, clock);
    const ob = outbox(`${base}/rl`);
    await ob.tick();
    expect(row(id)).toMatchObject({ status: 'RETRYING', attempts: 1, http_status: 429, next_retry_at: clock + 2500 });
    expect(await ob.tick()).toBe(0);
    reply = { status: 200 };
    clock += 2500;
    await ob.tick();
    expect(row(id).status).toBe('DELIVERED');
  });

  it('404 → FAILED_PERMANENT and WEBHOOK_FAILED', async () => {
    reply = { status: 404, body: '{"message":"Unknown Webhook"}' };
    const id = enqueueTestAlert(db, clock);
    await outbox(`${base}/gone`).tick();
    expect(row(id)).toMatchObject({ status: 'FAILED_PERMANENT', attempts: 1, http_status: 404 });
    expect(getEvents(db, {}).some((e) => e.type === 'WEBHOOK_FAILED')).toBe(true);
  });

  it('5xx / network → exponential backoff; gives up after 8 attempts', async () => {
    reply = { status: 503 };
    const id = enqueueTestAlert(db, clock);
    const ob = outbox(`${base}/down`);
    await ob.tick();
    expect(row(id)).toMatchObject({ status: 'RETRYING', next_retry_at: clock + 2000 });
    for (let i = 0; i < 8; i++) { clock = row(id).next_retry_at; await ob.tick(); }
    expect(row(id)).toMatchObject({ status: 'FAILED_PERMANENT', attempts: 9 });

    const id2 = enqueueTestAlert(db, clock);
    await outbox('http://127.0.0.1:1/refused').tick();
    expect(row(id2)).toMatchObject({ status: 'RETRYING', http_status: null });
  });

  it('helpers: backoff cap, Retry-After header fallback, fallback formatter limits', () => {
    expect([backoffMs(1), backoffMs(10)]).toEqual([2000, 60_000]);
    expect(retryAfterMs('', '3')).toBe(3000);
    expect(retryAfterMs('nope', null)).toBe(5000);
    const b = fallbackFormat({
      kind: 'RUN_FAILED', eventId: 7, runId: 'run_x', workflowName: null, title: 't'.repeat(300), description: 'd'.repeat(9000),
      fields: Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, value: 'v'.repeat(1100) })), at: 0,
    });
    const e = b.embeds[0]!;
    expect(e.color).toBe(15548997);
    expect(e.title.length).toBe(256);
    expect(e.footer.text).toBe('event #7 · run run_x');
    expect(e.fields.length).toBeLessThanOrEqual(25);
    expect(e.title.length + e.description.length + e.footer.text.length +
      e.fields.reduce((n, f) => n + f.name.length + f.value.length, 0)).toBeLessThanOrEqual(6000);
  });
});
