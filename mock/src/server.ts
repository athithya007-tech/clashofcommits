/**
 * RaidLedger game testbed HTTP server on :4010 (PRD §6.8, §11 SEC-1/SEC-3/SEC-10).
 * Worker-facing endpoints: GET /health, GET /screen.png, POST /input/tap, POST /input/taps,
 *                          GET /ledger/:key, POST /device/restart-app.
 * Admin endpoints:         GET /admin/evidence, GET/POST /admin/chaos, POST /admin/reset.
 */
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { noteExpectedError } from '../../shared/errors';
import { applyChaosFault, getChaosState } from './chaos';
import { hitTestSingleTap, isPointInField } from './hit';
import { getEvidence, logTap, lookupLedger, recordTapRejectedWhileDown, tryReplayIntent } from './ledger';
import { renderScreenPng } from './render';
import { applyAction, tick } from './rules';
import {
  DEFAULT_SEED,
  FRAME_H,
  FRAME_W,
  applyRestartOverlay,
  defaultMockDbPath,
  getGameState,
  getVillage,
  openMockDb,
  resetMockDb,
  resolvePace,
  withImmediateTx,
  type GameState,
  type MockDB,
  type PaceConfig,
  type TapResponse,
  type VillageState,
} from './state';

const TapBodySchema = z.object({
  x: z.number().int().min(0).max(FRAME_W - 1),
  y: z.number().int().min(0).max(FRAME_H - 1),
});

const TapsBodySchema = z.object({
  points: z
    .array(
      z.object({
        x: z.number().int().min(0).max(FRAME_W - 1),
        y: z.number().int().min(0).max(FRAME_H - 1),
      }),
    )
    .min(1)
    .max(40),
});

const ChaosBodySchema = z.object({
  fault: z.enum([
    'NETWORK_DOWN',
    'CONNECTION_LOST',
    'RELOAD_POPUP',
    'EMULATOR_FREEZE',
    'LOW_LOOT_STREAK',
    'GEM_POPUP_TRAP',
    'BATTLE_DISCONNECT',
    'CLEAR_ALL',
  ]),
  durationMs: z.number().int().min(1).max(120_000).optional(),
  count: z.number().int().min(1).max(200).optional(),
});

const ResetBodySchema = z
  .object({
    seed: z.number().int().optional(),
  })
  .optional();

export interface MockServerOptions {
  dbPath?: string;
  seed?: number;
  pace?: PaceConfig;
  nowFn?: () => number;
  renderFrame?: (state: GameState, village: VillageState) => Buffer;
  adminRateLimitMax?: number;
}

export interface MockServerHandle {
  app: Express;
  db: MockDB;
  start: (port?: number, host?: string) => Promise<{ port: number; host: string }>;
  close: () => Promise<void>;
}

const MAX_IDEMPOTENCY_KEY_LEN = 256;

function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.header('Idempotency-Key');
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_IDEMPOTENCY_KEY_LEN) return undefined;
  return trimmed;
}

export function createMockServer(opts: MockServerOptions = {}): MockServerHandle {
  const dbPath = opts.dbPath ?? defaultMockDbPath();
  const initialSeed = opts.seed ?? DEFAULT_SEED;
  const pace = opts.pace ?? resolvePace();
  const nowFn = opts.nowFn ?? (() => Date.now());
  const renderFrame = opts.renderFrame ?? renderScreenPng;

  const db = openMockDb(dbPath, initialSeed);
  applyRestartOverlay(db);

  let cachedVersion = -1;
  let cachedPng: Buffer | null = null;
  let frozenPng: Buffer | null = null;

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  });
  // Reject non-JSON mutating requests so cross-site form/text posts cannot trigger state changes.
  app.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
      res.status(415).json({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' } });
      return;
    }
    next();
  });
  // Lightweight fixed-window rate limiter on /admin/* endpoints
  const envAdminMax = Number(process.env.RATE_LIMIT_MOCK_ADMIN);
  const adminMax = opts.adminRateLimitMax ?? (Number.isInteger(envAdminMax) && envAdminMax > 0 ? envAdminMax : 600);
  const adminHits = new Map<string, { start: number; count: number }>();
  app.use('/admin', (req, res, next) => {
    const t = Date.now();
    const key = req.socket?.remoteAddress ?? 'unknown';
    const w = adminHits.get(key);
    if (!w || t - w.start >= 60_000) {
      if (adminHits.size > 128) {
        for (const [k, entry] of adminHits) if (t - entry.start >= 60_000) adminHits.delete(k);
      }
      adminHits.set(key, { start: t, count: 1 });
      next();
      return;
    }
    w.count += 1;
    if (w.count > adminMax) {
      res.setHeader('Retry-After', String(Math.ceil((w.start + 60_000 - t) / 1000)));
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'too many admin requests' } });
      return;
    }
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  // Advance timers on every HTTP request (PRD §6.7)
  app.use((_req, _res, next) => {
    tick(db, nowFn(), pace);
    next();
  });

  const isNetworkDown = (now: number): boolean => getGameState(db).networkDownUntil > now;
  const isFrozen = (now: number): boolean => getGameState(db).frozenUntil > now;

  // -------------------------------------------------------------------------
  // Worker-facing endpoints (PRD §6.8)
  // -------------------------------------------------------------------------

  app.get('/health', (_req: Request, res: Response) => {
    if (isNetworkDown(nowFn())) {
      res.status(503).json({ ok: false, error: 'NETWORK_DOWN' });
      return;
    }
    res.json({ ok: true, pid: process.pid });
  });

  app.get('/screen.png', (_req: Request, res: Response) => {
    const now = nowFn();
    if (isNetworkDown(now)) {
      res.status(503).json({ ok: false, error: 'NETWORK_DOWN' });
      return;
    }
    const state = getGameState(db);
    if (state.frozenUntil > now) {
      if (frozenPng === null) {
        frozenPng = cachedPng ?? renderFrame(state, getVillage(db));
      }
      res.setHeader('Content-Type', 'image/png');
      res.send(frozenPng);
      return;
    }
    frozenPng = null;
    if (cachedPng === null || cachedVersion !== state.version) {
      cachedPng = renderFrame(state, getVillage(db));
      cachedVersion = state.version;
    }
    res.setHeader('Content-Type', 'image/png');
    res.send(cachedPng);
  });

  app.post('/input/tap', (req: Request, res: Response) => {
    const parsed = TapBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'INVALID_BODY', message: 'Invalid tap coordinates', details: parsed.error.issues } });
      return;
    }

    const now = nowFn();
    if (isNetworkDown(now)) {
      recordTapRejectedWhileDown(db);
      res.status(503).json({ ok: false, error: 'NETWORK_DOWN' });
      return;
    }

    const { x, y } = parsed.data;
    const key = readIdempotencyKey(req);

    if (isFrozen(now)) {
      const resp: TapResponse = { accepted: false, applied: false, replayed: false, action: null, target: null };
      logTap(db, { at: now, x, y, target: null, accepted: false, applied: false, replayed: false, key: key ?? null });
      res.json(resp);
      return;
    }

    if (key) {
      const replayed = tryReplayIntent(db, key);
      if (replayed) {
        logTap(db, {
          at: now,
          x,
          y,
          target: replayed.target,
          accepted: true,
          applied: false,
          replayed: true,
          key,
        });
        res.json(replayed);
        return;
      }
    }

    const state = getGameState(db);
    const target = hitTestSingleTap(state.screen, state.overlay, x, y);
    if (!target) {
      const resp: TapResponse = { accepted: false, applied: false, replayed: false, action: null, target: null };
      logTap(db, { at: now, x, y, target: null, accepted: false, applied: false, replayed: false, key: key ?? null });
      res.json(resp);
      return;
    }

    const resp = applyAction(db, target, { now, pace, intentKey: key });
    logTap(db, {
      at: now,
      x,
      y,
      target: resp.target,
      accepted: resp.accepted,
      applied: resp.applied,
      replayed: resp.replayed,
      key: key ?? null,
    });
    res.json(resp);
  });

  app.post('/input/taps', (req: Request, res: Response) => {
    const key = readIdempotencyKey(req);
    if (!key) {
      res.status(400).json({ error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'Idempotency-Key header is required' } });
      return;
    }

    const parsed = TapsBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'INVALID_BODY', message: 'Invalid deploy points', details: parsed.error.issues } });
      return;
    }

    const now = nowFn();
    if (isNetworkDown(now)) {
      recordTapRejectedWhileDown(db);
      res.status(503).json({ ok: false, error: 'NETWORK_DOWN' });
      return;
    }

    const points = parsed.data.points;
    const first = points[0]!;

    if (isFrozen(now)) {
      const resp: TapResponse = { accepted: false, applied: false, replayed: false, action: null, target: null };
      logTap(db, { at: now, x: first.x, y: first.y, target: null, accepted: false, applied: false, replayed: false, key });
      res.json(resp);
      return;
    }

    const replayed = tryReplayIntent(db, key);
    if (replayed) {
      logTap(db, {
        at: now,
        x: first.x,
        y: first.y,
        target: replayed.target,
        accepted: true,
        applied: false,
        replayed: true,
        key,
      });
      res.json(replayed);
      return;
    }

    const state = getGameState(db);
    const allInField = points.every((pt) => isPointInField(pt.x, pt.y));
    if (state.overlay !== null || state.screen !== 'MATCH_FOUND' || !allInField) {
      const resp: TapResponse = { accepted: false, applied: false, replayed: false, action: null, target: null };
      logTap(db, { at: now, x: first.x, y: first.y, target: null, accepted: false, applied: false, replayed: false, key });
      res.json(resp);
      return;
    }

    const resp = applyAction(db, 'FIELD', { now, pace, intentKey: key, points });
    logTap(db, {
      at: now,
      x: first.x,
      y: first.y,
      target: resp.target,
      accepted: resp.accepted,
      applied: resp.applied,
      replayed: resp.replayed,
      key,
    });
    res.json(resp);
  });

  app.get('/ledger/:key', (req: Request, res: Response) => {
    if (isNetworkDown(nowFn())) {
      res.status(503).json({ ok: false, error: 'NETWORK_DOWN' });
      return;
    }
    const key = String(req.params.key ?? '');
    if (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LEN) {
      res.status(400).json({ error: { code: 'INVALID_KEY', message: 'Ledger key length must be 1..256 chars' } });
      return;
    }
    res.json(lookupLedger(db, key));
  });

  // Works even during NETWORK_DOWN (ADB is local; PRD §6.8)
  app.post('/device/restart-app', (_req: Request, res: Response) => {
    const now = nowFn();
    withImmediateTx(db, () => {
      db.prepare(
        `UPDATE game
         SET frozen_until = 0, overlay = NULL, reload_done_at = ?, version = version + 1
         WHERE id = 1`,
      ).run(now + pace.reloadMs);
    });
    frozenPng = null;
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Admin endpoints (PRD §6.8; never blocked by NETWORK_DOWN)
  // -------------------------------------------------------------------------

  app.get('/admin/evidence', (_req: Request, res: Response) => {
    res.json(getEvidence(db));
  });

  app.get('/admin/chaos', (_req: Request, res: Response) => {
    res.json(getChaosState(db));
  });

  app.post('/admin/chaos', (req: Request, res: Response) => {
    const parsed = ChaosBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'INVALID_CHAOS', message: 'Invalid chaos fault payload', details: parsed.error.issues } });
      return;
    }
    const now = nowFn();
    if (parsed.data.fault === 'EMULATOR_FREEZE') {
      const state = getGameState(db);
      if (cachedPng === null || cachedVersion !== state.version) {
        cachedPng = renderFrame(state, getVillage(db));
        cachedVersion = state.version;
      }
      frozenPng = cachedPng;
    } else if (parsed.data.fault === 'CLEAR_ALL') {
      frozenPng = null;
    }
    res.json(applyChaosFault(db, parsed.data, now));
  });

  app.post('/admin/reset', (req: Request, res: Response) => {
    const parsed = ResetBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'INVALID_RESET', message: 'Invalid reset payload', details: parsed.error.issues } });
      return;
    }
    resetMockDb(db, parsed.data?.seed ?? DEFAULT_SEED);
    cachedVersion = -1;
    cachedPng = null;
    frozenPng = null;
    res.json({ ok: true });
  });

  // JSON-only error handler: never leak HTML stack traces on malformed JSON or oversized bodies
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
      return;
    }
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds 256kb limit' } });
      return;
    }
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal mock server error' } });
  });

  // 100 ms timer tick (PRD §6.7)
  const interval = setInterval(() => {
    try {
      tick(db, nowFn(), pace);
    } catch (err) {
      // ignore if DB is closing
      noteExpectedError('mock:tick', err);
    }
  }, 100);
  interval.unref();

  let server: Server | null = null;

  return {
    app,
    db,
    start(port = Number(process.env.MOCK_PORT ?? 4010), host = process.env.BIND_HOST ?? '127.0.0.1') {
      return new Promise((resolveStart, rejectStart) => {
        server = app.listen(port, host, () => {
          const addr = server?.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolveStart({ port: boundPort, host });
        });
        server.on('error', rejectStart);
      });
    },
    async close() {
      clearInterval(interval);
      if (server) {
        await new Promise<void>((resolveClose) => server?.close(() => resolveClose()));
        server = null;
      }
      if (db.open) db.close();
    },
  };
}

// Run directly when invoked as `tsx mock/src/server.ts`
const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  const port = Number(process.env.MOCK_PORT ?? 4010);
  const host = process.env.BIND_HOST ?? '127.0.0.1';
  const handle = createMockServer();
  handle.start(port, host).then(
    ({ port: p, host: h }) => {
      console.log(`[mock] game testbed listening on http://${h}:${p} (pid ${process.pid})`);
    },
    (err: unknown) => {
      console.error(`[mock] failed to start: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
  const shutdown = () => {
    void handle.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
