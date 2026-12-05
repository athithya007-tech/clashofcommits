/**
 * Server (PRD.md v1.1 §3.2, §7.10, §8): boot recovery → supervisor → SSE hub → listen(BIND_HOST, API_PORT).
 * Commands and read models only: the API never executes steps (the worker does). DB writes go through repo.ts.
 * The API may proxy the game's /admin/ endpoints (SEC-8); it never opens mock.db.
 */
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GameChaosState, type SystemStatus } from '../../shared/types';
import { noteExpectedError } from '../../shared/errors';
import { validateMockUrl } from '../../shared/url';
import { createOutbox } from './alerts/outbox';
import { bootRecovery } from './boot';
import { dataDir, openEngineDb, type DB } from './db';
import {
  InvalidGraph,
  InvalidState,
  InvalidTransitionOrFenced,
  NotPublished,
  RunNotFound,
  WorkflowNotFound,
  listChaosFlags,
} from './repo';
import { registerAlertRoutes } from './routes/alerts';
import { registerChaosRoutes } from './routes/chaos';
import { HttpError, buildLookups, chaosFlag, loadTemplates, type RouteCtx } from './routes/context';
import { registerRunRoutes } from './routes/runs';
import { registerSandboxRoutes } from './routes/sandbox';
import { registerWorkflowRoutes } from './routes/workflows';
import { createScheduler } from './scheduler';
import {
  adminTokenGuard,
  hostGuard,
  isDestructive,
  isExpensive,
  isMutating,
  isSseStream,
  originGuard,
  rateLimit,
  securityHeaders,
} from './security';
import { createSseHub, type SseHub } from './sse';
import { createSupervisor, type Supervisor } from './supervisor';

export { HttpError, loadTemplates };

const ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const envInt = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};
const GAME_TIMEOUT_MS = 2000;

export interface ApiDeps {
  db: DB;
  supervisor: Supervisor;
  mockUrl: string;
  boot: { bootCount: number; bootedAt: number };
  /** Frames directory (default ${DATA_DIR}/frames). */
  framesDir?: string;
  /** guardian.json path (default ${DATA_DIR}/guardian.json). */
  guardianFile?: string;
  /** POST /api/server/kill effect (default: SIGKILL this process). */
  killServer?: () => void;
  sse?: { pollMs?: number; systemMs?: number; pingMs?: number; maxConnections?: number };
}

export interface Api {
  app: express.Express;
  sse: SseHub;
  /** Recompute the cached SystemStatus (called every 1 s while serving). */
  refreshSystem(): Promise<SystemStatus>;
  close(): void;
}

export function createApi(deps: ApiDeps): Api {
  const { db, supervisor } = deps;
  const mockUrl = validateMockUrl(deps.mockUrl);
  const framesDir = deps.framesDir ?? resolve(dataDir(), 'frames');
  const guardianFile = deps.guardianFile ?? resolve(dataDir(), 'guardian.json');
  const killServer = deps.killServer ?? (() => process.kill(process.pid, 'SIGKILL'));

  async function game(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<globalThis.Response> {
    try {
      return await fetch(`${mockUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
        body: init.body === undefined ? null : JSON.stringify(init.body),
        signal: AbortSignal.timeout(GAME_TIMEOUT_MS),
      });
    } catch (err) {
      noteExpectedError('api:game-proxy', err);
      throw new HttpError(502, 'GAME_UNREACHABLE', 'game service is unreachable');
    }
  }

  async function relay(res: Response, path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<void> {
    const r = await game(path, init);
    res.status(r.status).type('application/json').send(await r.text());
  }

  function guardianStatus(): SystemStatus['guardian'] {
    try {
      if (!existsSync(guardianFile)) return null;
      const g = JSON.parse(readFileSync(guardianFile, 'utf8')) as { guardianPid: number; server: { starts: number }; game: { starts: number } };
      process.kill(g.guardianPid, 0);
      return { pid: g.guardianPid, serverStarts: g.server.starts, gameStarts: g.game.starts };
    } catch (err) {
      noteExpectedError('api:guardian-status', err);
      return null;
    }
  }

  function breakerStatus(): SystemStatus['breaker'] {
    const e = db.prepare(
      `SELECT event_type, created_at FROM execution_events
        WHERE event_type IN ('BREAKER_OPENED','BREAKER_HALF_OPEN','BREAKER_CLOSED') ORDER BY id DESC LIMIT 1`,
    ).get() as { event_type: string; created_at: number } | undefined;
    if (!e) return null;
    const state = e.event_type === 'BREAKER_OPENED' ? 'OPEN' : e.event_type === 'BREAKER_HALF_OPEN' ? 'HALF_OPEN' : 'CLOSED';
    return { state, since: e.created_at };
  }

  let system: SystemStatus | null = null;
  async function refreshSystem(): Promise<SystemStatus> {
    const reachable = await fetch(`${mockUrl}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false);
    let gameChaos: SystemStatus['gameChaos'] = null;
    try {
      const r = await fetch(`${mockUrl}/admin/chaos`, { signal: AbortSignal.timeout(800) });
      const p = GameChaosState.safeParse(await r.json());
      if (p.success) gameChaos = p.data;
    } catch (err) {
      noteExpectedError('api:refresh-game-chaos', err);
    }
    system = {
      server: { pid: process.pid, bootCount: deps.boot.bootCount, bootedAt: deps.boot.bootedAt },
      guardian: guardianStatus(),
      worker: supervisor.status(),
      breaker: breakerStatus(),
      game: { reachable },
      engineChaos: listChaosFlags(db).map(chaosFlag),
      gameChaos,
    };
    return system;
  }

  const sse = createSseHub(db, () => system, deps.sse);
  const app = express();
  app.disable('x-powered-by');
  const deny = (status: number, code: string, message: string) => new HttpError(status, code, message);
  app.use(securityHeaders());
  app.use(hostGuard(deny));
  app.use(cors({ origin: ALLOWED_ORIGINS }));
  app.use(originGuard(ALLOWED_ORIGINS, deny));
  app.use(adminTokenGuard(deny));
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_WRITES', 600), applies: isMutating }, deny));
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_DESTRUCTIVE', 60), applies: isDestructive }, deny));
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_EXPENSIVE', 60), applies: isExpensive }, deny));
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_SSE', 60), applies: isSseStream }, deny));
  // SEC-2: mutating requests must be JSON (forces a CORS preflight for cross-site callers)
  app.use((req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
      return next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json'));
    }
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  const ctx: RouteCtx = {
    db, supervisor, mockUrl, framesDir, guardianFile, killServer, refreshSystem, game, relay, ...buildLookups(db),
  };
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, pid: process.pid });
  });
  registerWorkflowRoutes(app, ctx);
  registerRunRoutes(app, ctx);
  registerChaosRoutes(app, ctx);
  registerSandboxRoutes(app, ctx);
  registerAlertRoutes(app, ctx);
  app.get('/api/stream', (req, res) => sse.handler(req, res));

  app.use((_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'not found')));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const send = (status: number, code: string, message: string, details?: unknown) =>
      void res.status(status).json({ error: { code, message, ...(details !== undefined ? { details } : {}) } });
    if (err instanceof HttpError) return send(err.status, err.code, err.message, err.details);
    if (err instanceof InvalidGraph) return send(400, 'INVALID_GRAPH', 'the draft is not a valid graph', err.details);
    if (err instanceof NotPublished) return send(409, 'NOT_PUBLISHED', err.message);
    if (err instanceof WorkflowNotFound || err instanceof RunNotFound) return send(404, 'NOT_FOUND', err.message);
    if (err instanceof InvalidState) return send(409, err.code, err.message);
    if (err instanceof InvalidTransitionOrFenced) return send(409, 'CONFLICT', err.message);
    const e = err as { type?: string };
    if (e?.type === 'entity.parse.failed') return send(400, 'INVALID_REQUEST', 'body is not valid JSON');
    if (e?.type === 'entity.too.large') return send(413, 'PAYLOAD_TOO_LARGE', 'body exceeds 256kb');
    console.error('[api] unhandled error', err);
    send(500, 'INTERNAL', 'internal error');
  });

  return { app, sse, refreshSystem, close: () => sse.close() };
}

export function listen(app: express.Express, port: number, host = '127.0.0.1'): Promise<{ server: Server; port: number }> {
  return new Promise((ok, fail) => {
    const s = app.listen(port, host, (err?: Error) => {
      if (err) return fail(err);
      const a = s.address();
      ok({ server: s, port: typeof a === 'object' && a ? a.port : port });
    });
    s.on('error', fail);
  });
}

export async function main(): Promise<void> {
  const db = openEngineDb();
  const boot = bootRecovery(db);
  const mockUrl = validateMockUrl(process.env.MOCK_URL ?? 'http://127.0.0.1:4010');
  const supervisor = createSupervisor({ db });
  supervisor.start();
  const api = createApi({ db, supervisor, mockUrl, boot });
  await api.refreshSystem().catch((err) => noteExpectedError('api:boot-refresh', err));
  setInterval(() => void api.refreshSystem().catch((err) => noteExpectedError('api:poll-refresh', err)), 1000);
  createOutbox({ db }).start();
  createScheduler({ db }).start();
  const port = Number(process.env.API_PORT ?? 4000);
  const host = process.env.BIND_HOST ?? '127.0.0.1';
  await listen(api.app, port, host);
  console.log(JSON.stringify({ svc: 'api', pid: process.pid, host, port, bootCount: boot.bootCount, recovered: boot.recoveredRuns.length, msg: 'api listening' }));
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error(`api: failed to start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
