import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockServer, type MockServer } from '../src/server';

let dir: string;
let mock: MockServer;
let base: string;

const SLOW_MS = 600;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'stepledger-mock-'));
  mock = createMockServer({ dbPath: join(dir, 'mock.db'), slowMs: SLOW_MS });
  const { port } = await mock.listen(0);
  base = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await mock.close();
  rmSync(dir, { recursive: true, force: true });
});

async function post(path: string, body: unknown, key?: string, signal?: AbortSignal) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body), signal: signal ?? null });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function evidence(orderId?: string) {
  const res = await fetch(`${base}/evidence${orderId ? `?orderId=${encodeURIComponent(orderId)}` : ''}`);
  return (await res.json()) as Record<string, any>;
}

const rows = (table: string) => mock.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const outcomes = () => mock.db.prepare(`SELECT outcome FROM requests ORDER BY seq`).pluck().all() as string[];
const setMode = (service: string, mode: string) => post('/chaos', { service, mode });

describe('idempotency', () => {
  it('same key twice → 1 ticket row; second response is 200 replayed:true with the same ticket', async () => {
    const key = 'run_1:generate_qr';
    const a = await post('/tickets', { orderId: 'ORD-901' }, key);
    const b = await post('/tickets', { orderId: 'ORD-901' }, key);

    expect(a.status).toBe(201);
    expect(a.body.replayed).toBe(false);
    expect(a.body.ticketId).toMatch(/^QR-901-[A-Z0-9]{3}$/);
    expect(b.status).toBe(200);
    expect(b.body.replayed).toBe(true);
    expect(b.body.ticketId).toBe(a.body.ticketId);
    expect(rows('tickets')).toBe(1);
    expect(outcomes()).toEqual(['CREATED', 'REPLAYED']);
  });

  it('same key + different body → 409 and no new row', async () => {
    const key = 'run_1:generate_qr';
    await post('/tickets', { orderId: 'ORD-901' }, key);
    const c = await post('/tickets', { orderId: 'ORD-999' }, key);
    expect(c.status).toBe(409);
    expect(rows('tickets')).toBe(1);
    expect(outcomes()).toEqual(['CREATED', 'CONFLICT_409']);
  });

  it('no key twice → 2 rows (keyless provider duplicates)', async () => {
    const a = await post('/tickets', { orderId: 'ORD-901' });
    const b = await post('/tickets', { orderId: 'ORD-901' });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.ticketId).not.toBe(b.body.ticketId);
    expect(rows('tickets')).toBe(2);
  });

  it('email and sheet honour keys the same way', async () => {
    const email = { orderId: 'ORD-901', to: 'ananya@example.com', ticketId: 'QR-901-AAA' };
    const sheet = { orderId: 'ORD-901', ticketId: 'QR-901-AAA', email: 'ananya@example.com' };
    expect((await post('/email', email, 'r:send_email')).status).toBe(201);
    expect((await post('/email', email, 'r:send_email')).body.replayed).toBe(true);
    expect((await post('/sheet', sheet, 'r:update_sheet')).status).toBe(201);
    expect((await post('/sheet', sheet, 'r:update_sheet')).body.replayed).toBe(true);
    expect(rows('emails')).toBe(1);
    expect(rows('sheet_rows')).toBe(1);
  });

  it('the same key on different services does not collide', async () => {
    await post('/tickets', { orderId: 'ORD-901' }, 'shared-key');
    const e = await post('/email', { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'QR-901-AAA' }, 'shared-key');
    expect(e.status).toBe(201);
  });
});

describe('fault modes', () => {
  it('OUTAGE_503 → 503 and 0 rows, logged REJECTED_503; HEALTHY again → succeeds', async () => {
    expect((await setMode('tickets', 'OUTAGE_503')).body.faultModes.tickets).toBe('OUTAGE_503');
    const r = await post('/tickets', { orderId: 'ORD-901' }, 'k1');
    expect(r.status).toBe(503);
    expect(rows('tickets')).toBe(0);
    expect(outcomes()).toEqual(['REJECTED_503']);

    await setMode('tickets', 'HEALTHY');
    expect((await post('/tickets', { orderId: 'ORD-901' }, 'k1')).status).toBe(201);
    expect(rows('tickets')).toBe(1);
  });

  it('outage on one service leaves the others healthy', async () => {
    await setMode('email', 'OUTAGE_503');
    expect((await post('/tickets', { orderId: 'ORD-901' }, 'k')).status).toBe(201);
    expect((await post('/email', { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'T' }, 'k2')).status).toBe(503);
  });

  it('PERMANENT_400 → 400 and 0 rows', async () => {
    await setMode('email', 'PERMANENT_400');
    const r = await post('/email', { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'T' }, 'k');
    expect(r.status).toBe(400);
    expect(rows('emails')).toBe(0);
    expect(outcomes()).toEqual(['REJECTED_400']);
  });

  it('invalid body → 400 REJECTED_400', async () => {
    const r = await post('/email', { orderId: 'ORD-901', to: 'not-an-email', ticketId: 'T' }, 'k');
    expect(r.status).toBe(400);
    expect(rows('emails')).toBe(0);
  });

  it('rejects an unknown fault mode', async () => {
    expect((await setMode('tickets', 'ON_FIRE')).status).toBe(400);
  });

  it('SLOW_TIMEOUT commits the effect before delaying; the retry with the same key replays it', async () => {
    await setMode('email', 'SLOW_TIMEOUT');
    const body = { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'T' };
    // Caller times out well before the mock responds.
    await expect(post('/email', body, 'r:send_email', AbortSignal.timeout(150))).rejects.toThrow();
    expect(rows('emails')).toBe(1); // effect happened even though the caller saw a timeout

    await setMode('email', 'HEALTHY');
    const retry = await post('/email', body, 'r:send_email');
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(rows('emails')).toBe(1);
    expect(outcomes()).toEqual(['CREATED', 'SLOW_TIMEOUT', 'REPLAYED']);
  });

  it('SLOW_TIMEOUT still answers a patient caller after the delay', async () => {
    await setMode('tickets', 'SLOW_TIMEOUT');
    const t0 = Date.now();
    const r = await post('/tickets', { orderId: 'ORD-5' }, 'k');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(SLOW_MS - 20);
    expect(r.status).toBe(201);
  });
});

describe('/evidence and /reset', () => {
  it('counts are correct and filtered by orderId', async () => {
    await post('/tickets', { orderId: 'ORD-901' }, 'a:generate_qr');
    await post('/tickets', { orderId: 'ORD-901' }, 'a:generate_qr'); // replay
    await setMode('email', 'OUTAGE_503');
    await post('/email', { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'T' }, 'a:send_email'); // 503
    await setMode('email', 'HEALTHY');
    await post('/email', { orderId: 'ORD-901', to: 'a@example.com', ticketId: 'T' }, 'a:send_email');
    await post('/sheet', { orderId: 'ORD-901', ticketId: 'T', email: 'a@example.com' }, 'a:update_sheet');
    await post('/tickets', { orderId: 'ORD-902' }, 'b:generate_qr'); // other order

    const e = await evidence('ORD-901');
    expect(e).toMatchObject({
      tickets: 1,
      emails: 1,
      sheetRows: 1,
      requests: { created: 3, replayed: 1, rejected: 1 },
      duplicatesBlocked: 1,
    });
    expect(e.ticketIds).toHaveLength(1);
    expect(e.recent[0].outcome).toBe('CREATED'); // newest first (the sheet write)
    expect(e.recent).toHaveLength(5);

    const all = await evidence();
    expect(all.tickets).toBe(2);
    expect(all.requests.created).toBe(4);

    expect(await evidence('ORD-404')).toMatchObject({ tickets: 0, emails: 0, sheetRows: 0, duplicatesBlocked: 0 });
  });

  it('/reset wipes rows and sets every service HEALTHY', async () => {
    await post('/tickets', { orderId: 'ORD-901' }, 'k');
    await setMode('email', 'OUTAGE_503');
    const r = await fetch(`${base}/reset`, { method: 'POST' });
    expect(await r.json()).toEqual({ ok: true });
    expect(rows('tickets')).toBe(0);
    expect(rows('requests')).toBe(0);
    const chaos = (await (await fetch(`${base}/chaos`)).json()) as Record<string, any>;
    expect(chaos.faultModes).toEqual({ tickets: 'HEALTHY', email: 'HEALTHY', sheet: 'HEALTHY' });
  });
});
