import { describe, expect, it } from 'vitest';
import { classifyError, describeError, HttpError } from '../src/classify';
import { OrderInput } from '../../shared/types';

const http = (status: number) => new HttpError(status, { error: 'X' }, 'email');
const sysErr = (code: string) => Object.assign(new Error(code), { code });
const fetchFailed = (code: string) => new TypeError('fetch failed', { cause: sysErr(code) });
const named = (name: string) => Object.assign(new Error(name), { name });

describe('classifyError (§6.5)', () => {
  it.each([502, 503, 504, 429, 408])('HTTP %i → RETRYABLE (even for keyless providers)', (s) => {
    expect(classifyError(http(s), true)).toBe('RETRYABLE');
    expect(classifyError(http(s), false)).toBe('RETRYABLE');
  });

  it.each([400, 401, 403, 404, 409, 422])('HTTP %i → PERMANENT', (s) => {
    expect(classifyError(http(s), true)).toBe('PERMANENT');
    expect(classifyError(http(s), false)).toBe('PERMANENT');
  });

  it.each(['ECONNREFUSED', 'ECONNRESET'])('%s (direct or wrapped by fetch) → RETRYABLE', (code) => {
    expect(classifyError(sysErr(code), false)).toBe('RETRYABLE');
    expect(classifyError(fetchFailed(code), false)).toBe('RETRYABLE');
  });

  it.each(['AbortError', 'TimeoutError'])('%s → RETRYABLE if provider is idempotent, else UNCERTAIN', (name) => {
    expect(classifyError(named(name), true)).toBe('RETRYABLE');
    expect(classifyError(named(name), false)).toBe('UNCERTAIN');
  });

  it('a real AbortSignal.timeout() fetch error is UNCERTAIN for keyless providers', async () => {
    let caught: unknown;
    try {
      // Unroutable address + tiny timeout: the signal fires first.
      await fetch('http://10.255.255.1:9/', { signal: AbortSignal.timeout(1) });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(classifyError(caught, false)).toBe('UNCERTAIN');
    expect(classifyError(caught, true)).toBe('RETRYABLE');
  });

  it('zod validation error (receive_order) → PERMANENT', () => {
    const r = OrderInput.safeParse({ orderId: 'ORD-1', buyerEmail: 'nope', eventName: 'x' });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(classifyError(r.error, true)).toBe('PERMANENT');
      expect(describeError(r.error)).toMatch(/buyerEmail/);
    }
  });

  it('unknown errors and HTTP 500 are treated like an uncertain outcome', () => {
    expect(classifyError(new Error('???'), true)).toBe('RETRYABLE');
    expect(classifyError(new Error('???'), false)).toBe('UNCERTAIN');
    expect(classifyError(http(500), false)).toBe('UNCERTAIN');
  });

  it('describeError gives a short message', () => {
    expect(describeError(new HttpError(503, { error: 'SERVICE_UNAVAILABLE' }, 'email'))).toBe('HTTP 503 from email: SERVICE_UNAVAILABLE');
    expect(describeError(fetchFailed('ECONNREFUSED'))).toBe('ECONNREFUSED');
    expect(describeError(named('TimeoutError'))).toMatch(/Timeout/);
  });
});
