/**
 * API + Supervisor (SPEC.md §7, §6.8) on :4000.
 * Commands and read models only: the API never executes steps (the worker does).
 * Chaos fault modes and evidence are proxied to the mock; the API never opens mock.db.
 */
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  CreateRunRequest,
  ExternalWorldQuery,
  FaultModes,
  GetRunQuery,
  ListRunsQuery,
  PutWorkflowRequest,
  SetCrashFlagRequest,
  SetServiceFaultRequest,
} from '../../shared/types';
import { clearCrashFlag, listCrashFlags, setCrashFlag } from './chaos';
import { openEngineDb, resetEngine, seedDefaultWorkflow, type DB } from './db';
import { defaultMockBaseUrl } from './handlers';
import {
  createRun,
  getRunView,
  getWorkflow,
  InvalidDefinition,
  InvalidTransitionOrFenced,
  listRuns,
  listWorkflows,
  operatorMarkDone,
  operatorResume,
  RunNotFound,
  updateWorkflow,
  WorkflowNotFound,
} from './repo';
import { createSupervisor, type Supervisor } from './supervisor';

export interface ApiOptions {
  db: DB;
  supervisor: Supervisor;
  mockBaseUrl?: string;
}

class MockUnavailable extends Error {
  override readonly name = 'MockUnavailable';
}

class BadRequest extends Error {
  override readonly name = 'BadRequest';
  constructor(readonly details: unknown) {
    super('INVALID_REQUEST');
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequest(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`));
  return r.data;
}

export function createApi(opts: ApiOptions): express.Express {
  const { db, supervisor } = opts;
  const mockBaseUrl = opts.mockBaseUrl ?? defaultMockBaseUrl();

  async function mock<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
    let res: globalThis.Response;
    try {
      res = await fetch(`${mockBaseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
        body: init.body === undefined ? null : JSON.stringify(init.body),
        signal: AbortSignal.timeout(2000),
      });
    } catch (err) {
      throw new MockUnavailable(`mock services at ${mockBaseUrl} are unreachable (${(err as Error).message})`);
    }
    const json = (await res.json().catch(() => null)) as T;
    if (!res.ok) throw new MockUnavailable(`mock ${path} returned HTTP ${res.status}`);
    return json;
  }

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '256kb' }));

  // --- Workflows -----------------------------------------------------------

  app.get('/api/workflows', (_req, res) => {
    if (listWorkflows(db).length === 0) seedDefaultWorkflow(db); // cold boot
    res.json({ workflows: listWorkflows(db) });
  });

  app.get('/api/workflows/:id', (req, res) => {
    const workflow = getWorkflow(db, req.params.id);
    if (!workflow) return void res.status(404).json({ error: 'NOT_FOUND' });
    res.json({ workflow });
  });

  app.put('/api/workflows/:id', (req, res) => {
    const body = req.body as { name?: unknown; definition?: unknown } | undefined;
    if (!body || typeof body !== 'object' || !('definition' in body)) {
      return void res.status(400).json({ error: 'INVALID_DEFINITION', details: ['body.definition is required'] });
    }
    const name = body.name === undefined ? undefined : PutWorkflowRequest.shape.name.safeParse(body.name);
    if (name && !name.success) return void res.status(400).json({ error: 'INVALID_DEFINITION', details: ['name must be a non-empty string'] });
    const workflow = updateWorkflow(db, req.params.id, { name: name?.data, definition: body.definition });
    res.json({ workflow });
  });

  // --- Runs ----------------------------------------------------------------

  app.post('/api/runs', (req, res) => {
    const body = parse(CreateRunRequest, req.body);
    const r = createRun(db, body);
    res.status(r.deduplicated ? 200 : 201).json(r);
  });

  app.get('/api/runs', (req, res) => {
    const q = parse(ListRunsQuery, req.query);
    res.json({ runs: listRuns(db, q.workflowId) });
  });

  app.get('/api/runs/:id', (req, res) => {
    const q = parse(GetRunQuery, req.query);
    const view = getRunView(db, req.params.id, q.afterEventId ?? 0);
    if (!view) return void res.status(404).json({ error: 'NOT_FOUND' });
    res.json(view);
  });

  app.post('/api/runs/:id/resume', (req, res) => {
    operatorResume(db, req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/runs/:id/steps/:nodeId/mark-done', (req, res) => {
    operatorMarkDone(db, req.params.id, req.params.nodeId);
    res.json({ ok: true });
  });

  // --- Worker --------------------------------------------------------------

  app.get('/api/worker/status', (_req, res) => {
    res.json(supervisor.getWorkerStatus());
  });

  app.post('/api/worker/kill', (_req, res) => {
    const r = supervisor.killWorker();
    if (!r) return void res.status(409).json({ error: 'NOT_RUNNING' });
    res.status(202).json(r);
  });

  app.post('/api/worker/start', (_req, res) => {
    const pid = supervisor.startWorker();
    if (pid === null) return void res.status(409).json({ error: 'ALREADY_RUNNING' });
    res.json({ pid });
  });

  // --- Chaos ---------------------------------------------------------------

  app.get('/api/chaos', async (_req, res) => {
    const m = await mock<{ faultModes: unknown }>('/chaos');
    res.json({ faultModes: FaultModes.parse(m.faultModes), crashFlags: listCrashFlags(db) });
  });

  app.post('/api/chaos/service', async (req, res) => {
    const body = parse(SetServiceFaultRequest, req.body);
    const m = await mock<{ faultModes: unknown }>('/chaos', { method: 'POST', body });
    res.json({ faultModes: FaultModes.parse(m.faultModes) });
  });

  app.post('/api/chaos/crash', (req, res) => {
    const { nodeId } = parse(SetCrashFlagRequest, req.body);
    res.json({ crashFlags: setCrashFlag(db, nodeId) });
  });

  // Additive: clear a crash flag (the UI's "none" option).
  app.delete('/api/chaos/crash/:nodeId', (req, res) => {
    res.json({ crashFlags: clearCrashFlag(db, req.params.nodeId) });
  });

  // --- External world (proxy to mock /evidence) ----------------------------

  app.get('/api/external-world', async (req, res) => {
    const q = parse(ExternalWorldQuery, req.query);
    res.json(await mock(`/evidence${q.orderId ? `?orderId=${encodeURIComponent(q.orderId)}` : ''}`));
  });

  // --- Demo reset ----------------------------------------------------------

  app.post('/api/demo/reset', async (_req, res) => {
    resetEngine(db); // runs/steps/events/chaos wiped, workflow reseeded
    await mock('/reset', { method: 'POST' }); // mock rows wiped, all services HEALTHY
    res.json({ ok: true });
  });

  // --- Errors --------------------------------------------------------------

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof InvalidDefinition) return void res.status(400).json({ error: 'INVALID_DEFINITION', details: err.details });
    if (err instanceof BadRequest) return void res.status(400).json({ error: 'INVALID_REQUEST', details: err.details });
    if (err instanceof WorkflowNotFound || err instanceof RunNotFound) return void res.status(404).json({ error: 'NOT_FOUND', message: err.message });
    if (err instanceof InvalidTransitionOrFenced) return void res.status(409).json({ error: 'CONFLICT', message: err.message });
    if (err instanceof MockUnavailable) return void res.status(502).json({ error: 'MOCK_UNAVAILABLE', message: err.message });
    if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.parse.failed') {
      return void res.status(400).json({ error: 'INVALID_REQUEST', details: ['body is not valid JSON'] });
    }
    console.error('[api] unhandled error', err);
    res.status(500).json({ error: 'INTERNAL', message: err instanceof Error ? err.message : String(err) });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Entry point: `tsx server/src/api.ts` — boots the supervisor and auto-starts the worker.
// ---------------------------------------------------------------------------

export function listen(app: express.Express, port: number): Promise<{ server: Server; port: number }> {
  return new Promise((ok, fail) => {
    const s = app.listen(port, (err?: Error) => {
      if (err) return fail(err);
      const a = s.address();
      ok({ server: s, port: typeof a === 'object' && a ? a.port : port });
    });
    s.on('error', fail);
  });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const db = openEngineDb();
  seedDefaultWorkflow(db);
  const supervisor = createSupervisor({ db });
  const app = createApi({ db, supervisor });
  const port = Number(process.env.API_PORT ?? 4000);
  listen(app, port)
    .then(() => {
      console.log(JSON.stringify({ svc: 'api', pid: process.pid, port, db: db.name, mock: defaultMockBaseUrl(), msg: 'api listening' }));
      supervisor.startWorker(); // a full restart of `npm run dev` is also a valid "server restarted" demo
    })
    .catch((err: Error) => {
      console.error(`api: failed to start: ${err.message}`);
      process.exit(1);
    });
}
