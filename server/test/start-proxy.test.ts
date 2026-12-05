import { describe, expect, it } from 'vitest';
import {
  buildProxyHeaders,
  DESTRUCTIVE_ROUTE,
  refuseApi,
  SECURITY_HEADERS,
} from '../../scripts/start';

describe('scripts/start public proxy guards & security headers', () => {
  it('allows safe GET requests regardless of Origin or DEMO_CONTROLS', () => {
    expect(refuseApi('GET', '/api/runs', 'https://evil.example', 'raidledger.onrender.com', false)).toBeNull();
    expect(refuseApi('GET', '/api/system', undefined, 'raidledger.onrender.com', false)).toBeNull();
  });

  it('rejects cross-origin and malformed-origin mutating requests with FORBIDDEN_ORIGIN', () => {
    expect(
      refuseApi('POST', '/api/workflows', 'https://evil.example', 'raidledger.onrender.com', true),
    ).toBe('FORBIDDEN_ORIGIN');
    expect(
      refuseApi('DELETE', '/api/schedules/sch_1', 'not-a-valid-url', 'raidledger.onrender.com', true),
    ).toBe('FORBIDDEN_ORIGIN');
    expect(
      refuseApi('POST', '/api/workflows', 'https://raidledger.onrender.com', 'raidledger.onrender.com', false),
    ).toBeNull();
  });

  it('blocks destructive routes unless DEMO_CONTROLS is public', () => {
    const blockedRoutes = [
      '/api/server/kill',
      '/api/worker/kill',
      '/api/worker/stop',
      '/api/demo/reset',
      '/api/game/reset',
      '/api/game/restart-app',
      '/api/game/chaos',
      '/api/judge',
      '/api/chaos/flags',
      '/api/settings/alerts',
    ];
    for (const route of blockedRoutes) {
      expect(DESTRUCTIVE_ROUTE.test(route)).toBe(true);
      expect(
        refuseApi('POST', route, 'https://app.example.com', 'app.example.com', false),
      ).toBe('DEMO_CONTROLS_DISABLED');
      expect(
        refuseApi('POST', route, 'https://app.example.com', 'app.example.com', true),
      ).toBeNull();
    }
    expect(
      refuseApi('PUT', '/api/settings/alerts', 'https://app.example.com', 'app.example.com', false),
    ).toBe('DEMO_CONTROLS_DISABLED');
  });

  it('strips Origin, sets loopback Host, and appends x-forwarded-for in buildProxyHeaders', () => {
    const headers = buildProxyHeaders(
      {
        host: 'public.example.com',
        origin: 'https://public.example.com',
        'x-forwarded-for': '203.0.113.5',
        accept: 'application/json',
      },
      '10.0.0.4',
      4000,
    );
    expect(headers.origin).toBeUndefined();
    expect(headers.host).toBe('127.0.0.1:4000');
    expect(headers['x-forwarded-for']).toBe('203.0.113.5, 10.0.0.4');
    expect(headers.accept).toBe('application/json');

    const freshXff = buildProxyHeaders({ host: 'localhost:8080' }, '127.0.0.1', 4000);
    expect(freshXff['x-forwarded-for']).toBe('127.0.0.1');
  });

  it('publishes hardened security headers including CSP, COOP, and CORP', () => {
    expect(SECURITY_HEADERS['x-content-type-options']).toBe('nosniff');
    expect(SECURITY_HEADERS['x-frame-options']).toBe('DENY');
    expect(SECURITY_HEADERS['cross-origin-opener-policy']).toBe('same-origin');
    expect(SECURITY_HEADERS['cross-origin-resource-policy']).toBe('same-origin');
    expect(SECURITY_HEADERS['content-security-policy']).toContain("object-src 'none'");
    expect(SECURITY_HEADERS['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(SECURITY_HEADERS['content-security-policy']).toContain("base-uri 'self'");
  });
});
