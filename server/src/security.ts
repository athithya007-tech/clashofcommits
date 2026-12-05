/**
 * HTTP hardening for the API (PRD.md v1.1 §11). Dependency-free Express middleware:
 *
 * - `securityHeaders`: nosniff, frame denial, no referrer, a locked-down CSP and permissions policy.
 * - `hostGuard`: DNS-rebinding defence. The API binds to loopback, but a hostile page can re-point its own
 *   domain at 127.0.0.1 and become "same-origin". Only loopback Host names (plus ALLOWED_HOSTS) are served.
 * - `originGuard`: a state-changing request that carries an Origin must come from the Studio allowlist.
 * - `adminTokenGuard`: optional bearer / X-Admin-Token protection for sensitive admin/chaos/settings routes.
 * - `rateLimit`: fixed-window limiter keyed by client address, so destructive chaos/reset/expensive routes cannot be spammed.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Routes that kill processes, wipe data or inject faults. */
const DESTRUCTIVE_ROUTE = /^\/api\/(server\/kill|worker\/(kill|stop)|demo\/reset|game\/(reset|restart-app|chaos)|judge|chaos\/)/;
/** Sensitive admin/chaos/alert-config routes guarded when RAIDLEDGER_ADMIN_TOKEN is configured. */
const SENSITIVE_ADMIN_ROUTE = /^\/api\/(server\/kill|worker\/(kill|stop)|demo\/reset|game\/(reset|restart-app|chaos)|judge|chaos\/|settings\/alerts)/;
/** Expensive routes (child-process WASM sandbox and queueing runs). */
const EXPENSIVE_ROUTE = /^\/api\/(sandbox\/|runs$)/;

type Deny = (status: number, code: string, message: string) => Error;

export function securityHeaders(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // The API serves JSON, PNG frames and SSE only: nothing it returns may run script or be framed.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  };
}

/** Host name without port, lower-cased; IPv6 literals keep their brackets. */
export function hostName(hostHeader: string | undefined): string {
  const h = (hostHeader ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0] ?? '';
}

export function hostGuard(deny: Deny, extraHosts: readonly string[] = envList('ALLOWED_HOSTS')): RequestHandler {
  const allowed = new Set([...LOOPBACK_HOSTS, ...extraHosts.map((h) => h.toLowerCase())]);
  return (req, _res, next) => {
    if (allowed.has(hostName(req.headers.host))) return next();
    next(deny(421, 'MISDIRECTED_HOST', 'unexpected Host header'));
  };
}

export function originGuard(allowedOrigins: readonly string[], deny: Deny): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    const origin = req.headers.origin;
    if (!MUTATING.has(req.method) || origin === undefined || allowed.has(origin)) return next();
    next(deny(403, 'FORBIDDEN_ORIGIN', 'cross-origin state change refused'));
  };
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function extractAdminToken(req: Request): string | null {
  const xToken = req.header('x-admin-token');
  if (typeof xToken === 'string' && xToken.trim().length > 0) return xToken.trim();
  const auth = req.header('authorization');
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return null;
}

/** Require `RAIDLEDGER_ADMIN_TOKEN` on sensitive admin routes when the env var is non-empty. */
export function adminTokenGuard(
  deny: Deny,
  getToken: () => string | undefined = () => process.env.RAIDLEDGER_ADMIN_TOKEN,
): RequestHandler {
  return (req, _res, next) => {
    const expected = getToken()?.trim();
    if (!expected || !SENSITIVE_ADMIN_ROUTE.test(req.path)) return next();
    const candidate = extractAdminToken(req);
    if (!candidate) return next(deny(401, 'UNAUTHORIZED', 'admin token required'));
    if (!timingSafeEqual(sha256(candidate), sha256(expected))) {
      return next(deny(403, 'FORBIDDEN', 'invalid admin token'));
    }
    next();
  };
}

function clientKey(req: Request): string {
  const remote = req.socket?.remoteAddress;
  if (remote && LOOPBACK_ADDRS.has(remote)) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : xff;
    if (typeof raw === 'string') {
      const leftmost = raw.split(',')[0]?.trim();
      if (leftmost) return leftmost;
    }
  }
  return remote ?? 'unknown';
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Which requests count against this limiter. */
  applies: (req: Request) => boolean;
  now?: () => number;
}

/** Fixed-window limiter; memory is bounded because stale windows are pruned whenever a window rolls over. */
export function rateLimit(opts: RateLimitOptions, deny: Deny): RequestHandler {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, { start: number; count: number }>();
  let lastPrune = now();
  return (req: Request, res: Response, next: NextFunction) => {
    if (!opts.applies(req)) return next();
    const t = now();
    if (t - lastPrune >= opts.windowMs) {
      for (const [k, w] of hits) if (t - w.start >= opts.windowMs) hits.delete(k);
      lastPrune = t;
    }
    const key = clientKey(req);
    const w = hits.get(key);
    if (!w || t - w.start >= opts.windowMs) {
      hits.set(key, { start: t, count: 1 });
      return next();
    }
    w.count += 1;
    if (w.count <= opts.max) return next();
    res.setHeader('Retry-After', String(Math.ceil((w.start + opts.windowMs - t) / 1000)));
    next(deny(429, 'RATE_LIMITED', 'too many requests; slow down'));
  };
}

export const isMutating = (req: Request): boolean => MUTATING.has(req.method);
export const isDestructive = (req: Request): boolean => MUTATING.has(req.method) && DESTRUCTIVE_ROUTE.test(req.path);
export const isExpensive = (req: Request): boolean => req.method === 'POST' && EXPENSIVE_ROUTE.test(req.path);
export const isSseStream = (req: Request): boolean => req.method === 'GET' && req.path === '/api/stream';

function envList(name: string): string[] {
  return (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}
