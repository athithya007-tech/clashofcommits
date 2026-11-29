/**
 * classifyError (SPEC.md §6.5).
 *
 * | ECONNREFUSED, ECONNRESET, HTTP 502/503/504/429/408         | RETRYABLE                                    |
 * | AbortError / TimeoutError (request may have been processed) | RETRYABLE if providerIdempotent, else UNCERTAIN |
 * | HTTP 400/401/403/404/409/422, zod validation error          | PERMANENT                                    |
 *
 * Anything else (HTTP 500, unknown errors) might have had an effect, so it is treated like a timeout:
 * retry only when the provider dedupes by key; otherwise the outcome is UNCERTAIN.
 */
import { ZodError } from 'zod';
import type { ErrorClass } from '../../shared/types';

/** Thrown by step handlers for a non-2xx provider response. */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly service: string,
  ) {
    super(`HTTP ${status} from ${service}${describeBody(body)}`);
  }
}

function describeBody(body: unknown): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    const msg = typeof b.message === 'string' ? b.message : typeof b.error === 'string' ? b.error : null;
    if (msg) return `: ${msg}`;
  }
  return '';
}

const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 409, 422]);
const RETRYABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET']);

/** Walks err.cause (undici wraps socket errors as TypeError('fetch failed', {cause})). */
function errorChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 6 && cur != null; i++) {
    chain.push(cur);
    cur = typeof cur === 'object' ? (cur as { cause?: unknown }).cause : undefined;
  }
  return chain;
}

function errCode(e: unknown): string | undefined {
  if (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string') return (e as { code: string }).code;
  return undefined;
}

function errName(e: unknown): string | undefined {
  if (e && typeof e === 'object' && typeof (e as { name?: unknown }).name === 'string') return (e as { name: string }).name;
  return undefined;
}

export function classifyError(err: unknown, providerIdempotent: boolean): ErrorClass {
  const uncertain: ErrorClass = providerIdempotent ? 'RETRYABLE' : 'UNCERTAIN';
  const chain = errorChain(err);

  for (const e of chain) {
    if (e instanceof ZodError) return 'PERMANENT';
    if (e instanceof HttpError) {
      if (RETRYABLE_STATUS.has(e.status)) return 'RETRYABLE';
      if (PERMANENT_STATUS.has(e.status)) return 'PERMANENT';
      return uncertain;
    }
  }
  for (const e of chain) {
    const code = errCode(e);
    if (code && RETRYABLE_CODES.has(code)) return 'RETRYABLE';
  }
  for (const e of chain) {
    const name = errName(e);
    if (name === 'AbortError' || name === 'TimeoutError') return uncertain;
  }
  return uncertain;
}

/** Short human-readable error for last_error / events. */
export function describeError(err: unknown): string {
  if (err instanceof ZodError) {
    return `validation failed: ${err.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`;
  }
  const chain = errorChain(err);
  for (const e of chain) {
    const code = errCode(e);
    if (code && RETRYABLE_CODES.has(code)) return code;
  }
  for (const e of chain) {
    const name = errName(e);
    if (name === 'TimeoutError' || name === 'AbortError') return 'Timeout: no response from provider';
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
