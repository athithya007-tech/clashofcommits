/**
 * A-10: MockGameAdapter (PRD.md v1.1 §6.8) against Track 2's real game server (mock/src/server.ts) on an ephemeral
 * loopback port, plus §7.7 error classification (503 / refused / timeout → TRANSIENT_NETWORK, other 4xx/5xx →
 * PERMANENT) and the A-T-ISO scan of the adapter sources.
 */
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockServer, type MockServerHandle } from '../../mock/src/server';
import { buttonCenter, deployPointToPixel } from '../../shared/game-contract';
import { HTTP_TIMEOUT_MS, defaultMockUrl } from '../src/adapters/GameAdapter';
import { MockGameAdapter } from '../src/adapters/MockGameAdapter';
import { PermanentError, TransientNetworkError } from '../src/engine/errors';
import { observe } from '../src/vision/observe';

const PACE = { searchMs: 40, battleMs: 150, trainMs: 100, reloadMs: 40 };
let dir: string;
let game: MockServerHandle;
let url: string;
let adapter: MockGameAdapter;

const admin = async (path: string, body?: unknown) => {
  const r = await fetch(`${url}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json() as Promise<Record<string, unknown>>;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-a10-'));
  game = createMockServer({ dbPath: join(dir, 'mock.db'), pace: PACE, seed: 42 });
  const { port } = await game.start(0, '127.0.0.1');
  url = `http://127.0.0.1:${port}`;
  adapter = new MockGameAdapter({ baseUrl: url });
});
afterEach(async () => {
  await game.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('MockGameAdapter against the game (§6.8)', () => {
  it('health and capture: a 960×540 PNG the vision pipeline classifies as HOME', async () => {
    expect(await adapter.health()).toMatchObject({ ok: true });
    const png = await adapter.capture();
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const o = observe(png, Date.now());
    expect(o).toMatchObject({ screen: 'HOME', confidence: 1 });
    expect(o.values['home.gold']).toBeGreaterThan(0);
  });

  it('tap: a NAVIGATE button returns a TapResponse and changes the screen', async () => {
    const r = await adapter.tap(buttonCenter('HOME_ARMY'));
    expect(r).toMatchObject({ accepted: true, action: 'NAVIGATE', target: 'HOME_ARMY' });
    expect(observe(await adapter.capture(), 0).screen).toBe('ARMY');
  });

  it('a keyed tap lands in the ledger; the same key is replayed, never re-applied', async () => {
    await adapter.tap(buttonCenter('HOME_WALL'), { intentKey: 'run/r1/s0/walls/a0' });
    expect(await adapter.lookupIntent('run/r1/s0/walls/a0')).toMatchObject({ supported: true, found: true, entry: { action: 'WALL_UPGRADE' } });
    const again = await adapter.tap(buttonCenter('HOME_WALL'), { intentKey: 'run/r1/s0/walls/a0' });
    expect(again).toMatchObject({ accepted: true, applied: false, replayed: true, action: 'WALL_UPGRADE' });
    expect(await adapter.lookupIntent('nope')).toEqual({ supported: true, found: false });
  });

  it('tapSequence: one atomic deploy (Idempotency-Key) on MATCH_FOUND', async () => {
    await adapter.tap(buttonCenter('HOME_ATTACK'));
    for (let i = 0; i < 50 && observe(await adapter.capture(), 0).screen !== 'MATCH_FOUND'; i++) await sleep(20);
    const pts = [{ u: 0.1, v: 0.1 }, { u: 0.9, v: 0.9 }].map(deployPointToPixel);
    const r = await adapter.tapSequence(pts, { intentKey: 'run/r1/s0/deploy/a0' });
    expect(r).toMatchObject({ accepted: true, applied: true, action: 'BATTLE_START', target: 'FIELD' });
    const led = await adapter.lookupIntent('run/r1/s0/deploy/a0');
    expect(led).toMatchObject({ supported: true, found: true, entry: { action: 'BATTLE_START' } });
  });

  it('restartApp works even while the network is down', async () => {
    await admin('/admin/chaos', { fault: 'NETWORK_DOWN', durationMs: 5000 });
    await expect(adapter.restartApp()).resolves.toBeUndefined();
  });
});

describe('error classification (§7.7)', () => {
  it('HTTP 503 (NETWORK_DOWN) on every worker endpoint → TransientNetworkError', async () => {
    await admin('/admin/chaos', { fault: 'NETWORK_DOWN', durationMs: 5000 });
    await expect(adapter.health()).rejects.toBeInstanceOf(TransientNetworkError);
    await expect(adapter.capture()).rejects.toBeInstanceOf(TransientNetworkError);
    await expect(adapter.tap({ x: 1, y: 1 })).rejects.toBeInstanceOf(TransientNetworkError);
    await expect(adapter.lookupIntent('k')).rejects.toBeInstanceOf(TransientNetworkError);
  });

  it('connection refused → TransientNetworkError', async () => {
    const tmp: Server = createServer();
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', r));
    const port = (tmp.address() as { port: number }).port;
    await new Promise((r) => tmp.close(r));
    await expect(new MockGameAdapter({ baseUrl: `http://127.0.0.1:${port}` }).capture()).rejects.toBeInstanceOf(TransientNetworkError);
  });

  it(`no answer within the timeout (HTTP_TIMEOUT_MS = ${HTTP_TIMEOUT_MS}) → TransientNetworkError`, async () => {
    const hang: Server = createServer(() => { /* never answers */ });
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const port = (hang.address() as { port: number }).port;
    const slow = new MockGameAdapter({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 100 });
    await expect(slow.capture()).rejects.toBeInstanceOf(TransientNetworkError);
    hang.closeAllConnections();
    await new Promise((r) => hang.close(r));
  });

  it('other 4xx → PermanentError (e.g. a deploy with no points)', async () => {
    await expect(adapter.tapSequence([], { intentKey: 'k' })).rejects.toBeInstanceOf(PermanentError);
  });

  it('a malformed TapResponse body → PermanentError', async () => {
    const bad: Server = createServer((_q, s) => { s.setHeader('content-type', 'application/json'); s.end('{"accepted":"yes"}'); });
    await new Promise<void>((r) => bad.listen(0, '127.0.0.1', r));
    const port = (bad.address() as { port: number }).port;
    await expect(new MockGameAdapter({ baseUrl: `http://127.0.0.1:${port}` }).tap({ x: 1, y: 1 })).rejects.toBeInstanceOf(PermanentError);
    await new Promise((r) => bad.close(r));
  });
});

describe('configuration and isolation', () => {
  it('MOCK_URL defaults to http://127.0.0.1:4010 and requires ALLOW_REMOTE_MOCK=1 for non-loopback hosts', () => {
    expect(defaultMockUrl({})).toBe('http://127.0.0.1:4010');
    expect(() => defaultMockUrl({ MOCK_URL: 'http://10.0.0.5:4010/' })).toThrow();
    expect(defaultMockUrl({ MOCK_URL: 'http://10.0.0.5:4010/', ALLOW_REMOTE_MOCK: '1' })).toBe('http://10.0.0.5:4010');
  });

  it('A-T-ISO (adapters): no /admin/ in worker-side adapter code', () => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'adapters');
    for (const f of readdirSync(src)) expect(readFileSync(join(src, f), 'utf8'), f).not.toContain('/admin/');
  });
});
