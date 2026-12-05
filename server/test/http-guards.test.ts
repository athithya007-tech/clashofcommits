/** §11 HTTP hardening: security headers, DNS-rebinding Host guard, cross-origin write guard, rate limiting. */
import express, { type NextFunction, type Request, type Response } from 'express';
import { request, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listen } from '../src/api';
import {
  adminTokenGuard,
  hostGuard,
  hostName,
  isDestructive,
  isExpensive,
  isMutating,
  isSseStream,
  originGuard,
  rateLimit,
  securityHeaders,
} from '../src/security';
import { validateMockUrl } from '../../shared/url';

class Denied extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
const deny = (status: number, code: string, message: string) => new Denied(status, code, message);

let clock = 0;
let adminToken: string | undefined;
const app = express();
app.use(securityHeaders());
app.use(hostGuard(deny, ['demo.example.com']));
app.use(originGuard(['http://localhost:5173'], deny));
app.use(adminTokenGuard(deny, () => adminToken));
app.use(rateLimit({ windowMs: 1000, max: 3, applies: isDestructive, now: () => clock }, deny));
app.use(rateLimit({ windowMs: 1000, max: 5, applies: isMutating, now: () => clock }, deny));
app.all('/{*rest}', (_req, res) => {
  res.json({ ok: true });
});
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err instanceof Denied ? err : new Denied(500, 'INTERNAL', 'internal');
  res.status(e.status).json({ error: { code: e.code } });
});

let port = 0;
let server: Server | undefined;
beforeAll(async () => {
  ({ server, port } = await listen(app, 0));
});
afterAll(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

/** node:http rather than fetch, because fetch will not let a caller choose the Host header. */
function call(method: string, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; code?: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => {
        const parsed = body ? (JSON.parse(body) as { error?: { code: string } }) : {};
        resolve({ status: res.statusCode ?? 0, headers: res.headers, code: parsed.error?.code });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('security headers', () => {
  it('locks down every response: CSP, framing, sniffing, referrer, permissions', async () => {
    const r = await call('GET', '/api/x');
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['permissions-policy']).toContain('camera=()');
  });
});

describe('host guard (DNS rebinding)', () => {
  it('parses host names with ports and IPv6 literals', () => {
    expect(hostName('LocalHost:4000')).toBe('localhost');
    expect(hostName('[::1]:4000')).toBe('[::1]');
    expect(hostName(undefined)).toBe('');
  });

  it('serves loopback and allow-listed hosts', async () => {
    expect((await call('GET', '/api/x', { host: 'localhost:4000' })).status).toBe(200);
    expect((await call('GET', '/api/x', { host: 'demo.example.com' })).status).toBe(200);
  });

  it('refuses a rebound hostile domain with 421', async () => {
    const r = await call('GET', '/api/x', { host: 'attacker.example:4000' });
    expect(r.status).toBe(421);
    expect(r.code).toBe('MISDIRECTED_HOST');
  });
});

describe('origin guard (cross-site writes)', () => {
  it('allows reads from any origin and writes from the Studio or with no Origin', async () => {
    expect((await call('GET', '/api/x', { origin: 'https://evil.example' })).status).toBe(200);
    expect((await call('PUT', '/api/x', { origin: 'http://localhost:5173' })).status).toBe(200);
    expect((await call('PUT', '/api/x')).status).toBe(200);
  });

  it('refuses a state change from a foreign origin with 403', async () => {
    const r = await call('PUT', '/api/x', { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.code).toBe('FORBIDDEN_ORIGIN');
  });
});

describe('rate limiting', () => {
  it('classifies kill, reset and chaos routes as destructive, and nothing else', () => {
    const req = (method: string, path: string) => ({ method, path }) as Request;
    for (const p of ['/api/server/kill', '/api/worker/kill', '/api/worker/stop', '/api/demo/reset', '/api/game/reset',
      '/api/game/restart-app', '/api/game/chaos', '/api/judge', '/api/chaos/flags', '/api/chaos/flags/f1']) {
      expect(isDestructive(req('POST', p)), p).toBe(true);
    }
    expect(isDestructive(req('GET', '/api/judge'))).toBe(false);
    expect(isDestructive(req('POST', '/api/workflows'))).toBe(false);
    expect(isDestructive(req('POST', '/api/worker/start'))).toBe(false);
  });

  it('answers 429 with Retry-After past the limit, then recovers when the window rolls', async () => {
    clock = 10_000;
    for (let i = 0; i < 3; i++) expect((await call('POST', '/api/demo/reset')).status).toBe(200);
    const limited = await call('POST', '/api/demo/reset');
    expect(limited.status).toBe(429);
    expect(limited.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // reads are never limited
    expect((await call('GET', '/api/demo/reset')).status).toBe(200);
    clock = 11_000;
    expect((await call('POST', '/api/demo/reset')).status).toBe(200);
  });

  it('keys rate limits by leftmost X-Forwarded-For when received over loopback', async () => {
    clock = 20_000;
    for (let i = 0; i < 3; i++) {
      expect((await call('POST', '/api/demo/reset', { 'x-forwarded-for': '203.0.113.10, 127.0.0.1' })).status).toBe(200);
    }
    expect((await call('POST', '/api/demo/reset', { 'x-forwarded-for': '203.0.113.10, 127.0.0.1' })).status).toBe(429);
    expect((await call('POST', '/api/demo/reset', { 'x-forwarded-for': '203.0.113.11' })).status).toBe(200);
  });

  it('classifies sandbox/run creation as expensive and /api/stream GET as SSE', () => {
    const req = (method: string, path: string) => ({ method, path }) as Request;
    expect(isExpensive(req('POST', '/api/sandbox/test'))).toBe(true);
    expect(isExpensive(req('POST', '/api/sandbox/redteam/S1'))).toBe(true);
    expect(isExpensive(req('POST', '/api/runs'))).toBe(true);
    expect(isExpensive(req('GET', '/api/runs'))).toBe(false);
    expect(isSseStream(req('GET', '/api/stream'))).toBe(true);
    expect(isSseStream(req('POST', '/api/stream'))).toBe(false);
  });
});

describe('admin token guard', () => {
  it('allows sensitive routes when token is unset, enforces 401/403 when set', async () => {
    clock = 30_000;
    adminToken = undefined;
    expect((await call('POST', '/api/judge')).status).toBe(200);

    adminToken = 'super-secret-token-123';
    try {
      const missing = await call('POST', '/api/judge');
      expect(missing.status).toBe(401);
      expect(missing.code).toBe('UNAUTHORIZED');

      const wrong = await call('POST', '/api/judge', { 'x-admin-token': 'wrong' });
      expect(wrong.status).toBe(403);
      expect(wrong.code).toBe('FORBIDDEN');

      expect((await call('POST', '/api/judge', { 'x-admin-token': 'super-secret-token-123' })).status).toBe(200);
      expect((await call('POST', '/api/judge', { authorization: 'Bearer super-secret-token-123' })).status).toBe(200);
      // non-sensitive routes remain accessible
      expect((await call('GET', '/api/workflows')).status).toBe(200);
    } finally {
      adminToken = undefined;
    }
  });
});

describe('validateMockUrl (SSRF protection)', () => {
  it('accepts loopback http/https URLs and strips trailing slashes', () => {
    expect(validateMockUrl('http://127.0.0.1:4010/')).toBe('http://127.0.0.1:4010');
    expect(validateMockUrl('http://localhost:4010')).toBe('http://localhost:4010');
    expect(validateMockUrl('https://[::1]:4010')).toBe('https://[::1]:4010');
  });

  it('rejects non-http(s), embedded credentials, and non-loopback hosts unless allowRemote=true', () => {
    expect(() => validateMockUrl('file:///etc/passwd')).toThrow();
    expect(() => validateMockUrl('ftp://127.0.0.1:4010')).toThrow();
    expect(() => validateMockUrl('http://user:pass@127.0.0.1:4010')).toThrow();
    expect(() => validateMockUrl('http://169.254.169.254/latest/meta-data')).toThrow();
    expect(validateMockUrl('http://192.168.1.50:4010/', { allowRemote: true })).toBe('http://192.168.1.50:4010');
  });
});
