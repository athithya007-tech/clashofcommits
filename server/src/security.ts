/**
 * HTTP hardening for the API (PRD.md v1.1 §11). Dependency-free Express middleware:
 *
 * - `securityHeaders`: nosniff, frame denial, no referrer, a locked-down CSP and permissions policy.
 * - `hostGuard`: DNS-rebinding defence. The API binds to loopback, but a hostile page can re-point its own
 *   domain at 127.0.0.1 and become "same-origin". Only loopback Host names (plus ALLOWED_HOSTS) are served.
 * - `originGuard`: a state-changing request that carries an Origin must come from the Studio allowlist.
 * - `rateLimit`: fixed-window limiter keyed by client address, so destructive chaos/reset routes cannot be spammed.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Routes that kill processes, wipe data or inject faults. */
export const DESTRUCTIVE_ROUTE = /^\/api\/(server\/kill|worker\/(kill|stop)|demo\/reset|game\/(reset|restart-app|chaos)|judge|chaos\/)/;

type Deny = (status: number, code: string, message: string) => Error;

export function securityHeaders(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // The API serves JSON, PNG frames and SSE only: nothing it returns may run script or be framed.
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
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
    const key = req.socket.remoteAddress ?? 'unknown';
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

function envList(name: string): string[] {
  return (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}
