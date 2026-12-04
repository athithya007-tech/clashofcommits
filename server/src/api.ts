/**
 * Server (PRD.md v1.1 §3.2, §7.10, §8): boot recovery → supervisor → SSE hub → listen(BIND_HOST, API_PORT).
 * Commands and read models only: the API never executes steps (the worker does). DB writes go through repo.ts.
 * The API may proxy the game's /admin/ endpoints (SEC-8); it never opens mock.db.
 */
import { Cron } from 'croner';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nanoid } from 'nanoid';
import type { z } from 'zod';
import { validateGraph } from '../../shared/graph';
import {
  CreateChaosFlagRequest, CreateRunRequest, CreateScheduleRequest, CreateWorkflowRequest, DemoResetRequest, GameChaosState,
  JudgeRequest, PublishAndQueueRequest, ResolveStepRequest, SandboxTestRequest, UpdateAlertSettingsRequest, UpdateScheduleRequest,
  UpdateWorkflowRequest, ValidateWorkflowRequest, WorkflowTemplate,
  type ChaosFlag, type Guardrails, type RedteamRunResponse, type IntentView, type RaidRow, type RecoveryReport, type RunDetail, type RunSummary,
  type Schedule, type StepView, type SystemStatus, type WebhookDelivery, type WorkflowDef, type WorkflowDetail,
  type WorkflowSummary,
} from '../../shared/types';
import { createOutbox, WEBHOOK_SETTING } from './alerts/outbox';
import { bootRecovery } from './boot';
import { computeInvariants, fetchEvidence } from './invariants';
import { dataDir, openEngineDb, type DB } from './db';
import {
  activeRunCount, addChaosFlag, cancelRun, createRun, createSchedule, createWorkflow, deleteChaosFlag, deleteSchedule,
  enqueueTestAlert, getEvents, getRaids, getRun, getRunIntents, getRunSteps, getSetting, getWorkflow, InvalidGraph,
  InvalidState, InvalidTransitionOrFenced, listChaosFlags, listDeliveries, listSchedules, listWorkflowVersions,
  listWorkflows, NotPublished, parseJson, publishWorkflow, putSetting, requeueLocalOnly, requestPause, resetDemo,
  resolveStep, resumeRun, RunNotFound, setScheduleEnabled, updateWorkflowDraft, WorkflowNotFound,
  type ChaosFlagRow, type RunRow, type ScheduleRow, type WorkflowRow,
} from './repo';
import { sampleInput } from './sandbox/quickjs';
import { REDTEAM, redteamCases } from './sandbox/redteam';
import { runScriptIsolated } from './sandbox/runner';
import { createScheduler } from './scheduler';
import { hostGuard, isDestructive, isMutating, originGuard, rateLimit, securityHeaders } from './security';
import { createSseHub, type SseHub } from './sse';
import { createSupervisor, type Supervisor } from './supervisor';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATES_DIR = resolve(REPO_ROOT, 'shared', 'templates');
const ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const envInt = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};
const SHA_RE = /^[a-f0-9]{64}$/;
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
  sse?: { pollMs?: number; systemMs?: number; pingMs?: number };
}

export interface Api {
  app: express.Express;
  sse: SseHub;
  /** Recompute the cached SystemStatus (called every 1 s while serving). */
  refreshSystem(): Promise<SystemStatus>;
  close(): void;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw new HttpError(400, 'INVALID_REQUEST', 'request body failed validation',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export function loadTemplates(dir: string = TEMPLATES_DIR): WorkflowTemplate[] {
  if (!existsSync(dir)) return [];
  const out: WorkflowTemplate[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const r = WorkflowTemplate.safeParse(JSON.parse(readFileSync(resolve(dir, f), 'utf8')));
    if (r.success) out.push(r.data);
    else console.warn(JSON.stringify({ svc: 'api', msg: `template ${f} is invalid; skipped` }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Read models (§8.1, §8.2)
// ---------------------------------------------------------------------------

function workflowSummary(w: WorkflowRow): WorkflowSummary {
  return { id: w.id, name: w.name, latestVersion: w.latest_version, updatedAt: w.updated_at };
}

function workflowDetail(db: DB, w: WorkflowRow): WorkflowDetail {
  return {
    id: w.id, name: w.name, draft: JSON.parse(w.draft_json) as WorkflowDef, guardrails: JSON.parse(w.guardrails_json) as Guardrails,
    latestVersion: w.latest_version,
    versions: listWorkflowVersions(db, w.id).map((v) => ({ version: v.version, contentHash: v.content_hash, createdAt: v.created_at })),
  };
}

function maxRaidsOf(run: RunRow): number {
  const def = JSON.parse(run.definition_snapshot) as WorkflowDef;
  const g = JSON.parse(run.guardrails_snapshot) as Guardrails;
  const loop = def.nodes.find((n) => n.config.kind === 'loop')?.config as { count?: number } | undefined;
  return Math.min(loop?.count ?? g.maxRaids, g.maxRaids);
}

function runSummary(db: DB, run: RunRow): RunSummary {
  const agg = db.prepare(
    `SELECT COUNT(*) FILTER (WHERE status = 'COMPLETED') AS done, COALESCE(SUM(gems_spent), 0) AS gems
       FROM raid_iterations WHERE run_id = ?`,
  ).get(run.id) as { done: number; gems: number };
  const recoveries = db.prepare(`SELECT COUNT(*) FROM execution_events WHERE run_id = ? AND event_type = 'LEASE_RECLAIMED'`).pluck().get(run.id) as number;
  const duplicates = db.prepare(`SELECT COUNT(*) FROM action_intents WHERE run_id = ? AND replayed = 1`).pluck().get(run.id) as number;
  const queuePosition = run.status === 'PENDING'
    ? (db.prepare(`SELECT COUNT(*) FROM workflow_runs WHERE status = 'PENDING' AND (created_at < ? OR (created_at = ? AND id <= ?))`)
        .pluck().get(run.created_at, run.created_at, run.id) as number)
    : null;
  return {
    id: run.id, workflowId: run.workflow_id,
    workflowName: (getWorkflow(db, run.workflow_id)?.name) ?? run.workflow_id,
    version: run.workflow_version, contentHash: run.content_hash, triggerKind: run.trigger_kind, status: run.status,
    waitReason: run.wait_reason, raidIndex: run.raid_index, maxRaids: maxRaidsOf(run), raidsCompleted: agg.done,
    recoveries, duplicates, gemsSpent: agg.gems, createdAt: run.created_at, startedAt: run.started_at,
    completedAt: run.completed_at, queuePosition,
  };
}

function runDetail(db: DB, run: RunRow): RunDetail {
  const steps: StepView[] = getRunSteps(db, run.id).map((s) => ({
    id: s.id, raidIndex: s.raid_index, searchAttempt: s.search_attempt, nodeId: s.node_id, nodeKind: s.node_kind,
    label: s.label, stepKey: s.step_key, status: s.status, attempt: s.attempt, maxAttempts: s.max_attempts,
    branchTaken: s.branch_taken, output: parseJson(s.output_json), obsBefore: parseJson(s.obs_before_json),
    obsAfter: parseJson(s.obs_after_json), frameBefore: s.frame_before, frameAfter: s.frame_after,
    sandbox: parseJson(s.sandbox_json), guardrails: parseJson(s.guardrail_json) ?? [], reconcile: parseJson(s.reconcile_json) ?? [],
    lastError: s.last_error, errorClass: s.error_class, reusedCount: s.reused_count, workerPid: s.worker_pid,
    leaseEpoch: s.lease_epoch, startedAt: s.started_at, completedAt: s.completed_at,
  }));
  const raids: RaidRow[] = getRaids(db, run.id).map((r) => ({
    raidIndex: r.raid_index, status: r.status, searches: r.searches, skips: r.skips, lootGold: r.loot_gold,
    lootElixir: r.loot_elixir, lootDark: r.loot_dark, trophiesDelta: r.trophies_delta, stars: r.stars,
    wallsUpgraded: r.walls_upgraded, gemsSpent: r.gems_spent, recovered: r.recovered === 1,
    startedAt: r.started_at, completedAt: r.completed_at,
  }));
  const intents: IntentView[] = getRunIntents(db, run.id).map((i) => ({
    intentKey: i.intent_key, stepId: i.step_id, raidIndex: i.raid_index, action: i.action, target: i.target,
    status: i.status, verdictSource: i.verdict_source, replayed: i.replayed === 1, result: parseJson(i.result_json),
    createdAt: i.created_at, resolvedAt: i.resolved_at,
  }));
  const lastEventId = (db.prepare(`SELECT MAX(id) FROM execution_events WHERE run_id = ?`).pluck().get(run.id) as number | null) ?? 0;
  return {
    run: {
      ...runSummary(db, run), cursorNodeId: run.cursor_node_id, searchAttempt: run.search_attempt,
      consecutiveSkips: run.consecutive_skips, context: JSON.parse(run.context_json) as RunDetail['run']['context'],
      leaseEpoch: run.lease_epoch, leaseOwner: run.lease_owner, deadlineAt: run.deadline_at, errorMessage: run.error_message,
    },
    definition: JSON.parse(run.definition_snapshot) as WorkflowDef,
    guardrails: JSON.parse(run.guardrails_snapshot) as Guardrails,
    steps, raids, intents, lastEventId,
  };
}

const chaosFlag = (f: ChaosFlagRow): ChaosFlag => ({
  id: f.id, point: f.point, raidIndex: f.raid_index, nodeKind: f.node_kind, effect: f.effect, createdAt: f.created_at,
});

const scheduleView = (s: ScheduleRow): Schedule => ({
  id: s.id, workflowId: s.workflow_id, cronExpr: s.cron_expr, enabled: s.enabled === 1, nextRunAt: s.next_run_at, lastFiredAt: s.last_fired_at,
});

function cronOrThrow(expr: string): Cron {
  try {
    return new Cron(expr, { paused: true });
  } catch (e) {
    throw new HttpError(400, 'INVALID_CRON', `invalid cron expression: ${(e as Error).message}`);
  }
}

function nextRunAt(expr: string): number {
  const next = cronOrThrow(expr).nextRun();
  if (!next) throw new HttpError(400, 'INVALID_CRON', 'cron expression never fires');
  return next.getTime();
}

function maskUrl(url: string): string {
  return url.length > 40 ? `${url.slice(0, 40)}…` : url;
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export function createApi(deps: ApiDeps): Api {
  const { db, supervisor, mockUrl } = deps;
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
    } catch (e) {
      throw new HttpError(502, 'GAME_UNREACHABLE', `game at ${mockUrl} is unreachable (${(e as Error).message})`);
    }
  }

  /** Relay a game JSON response as is (status + body). */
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
    } catch {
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
    } catch {
      /* game down */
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
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_WRITES', 600), applies: isMutating }, deny));
  app.use(rateLimit({ windowMs: 60_000, max: envInt('RATE_LIMIT_DESTRUCTIVE', 60), applies: isDestructive }, deny));
  // SEC-2: mutating requests must be JSON (forces a CORS preflight for cross-site callers)
  app.use((req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
      return next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json'));
    }
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  const run = (id: string): RunRow => {
    const r = getRun(db, id);
    if (!r) throw new HttpError(404, 'NOT_FOUND', `run "${id}" not found`);
    return r;
  };
  const workflow = (id: string): WorkflowRow => {
    const w = getWorkflow(db, id);
    if (!w) throw new HttpError(404, 'NOT_FOUND', `workflow "${id}" not found`);
    return w;
  };
  const p = (req: Request, k: string): string => String(req.params[k]);

  // --- §8.1 Workflows, templates, schedules ------------------------------------

  app.get('/api/workflows', (_req, res) => {
    res.json(listWorkflows(db).map(workflowSummary));
  });

  app.post('/api/workflows', (req, res) => {
    const body = parse(CreateWorkflowRequest, req.body);
    let draft: WorkflowDef = { nodes: [{ id: 'trigger', label: 'Start', position: { x: 0, y: 0 }, config: { kind: 'trigger' } }], edges: [] };
    let guardrails: Guardrails | undefined;
    if (body.templateId) {
      const t = loadTemplates().find((x) => x.id === body.templateId);
      if (!t) throw new HttpError(404, 'NOT_FOUND', `template "${body.templateId}" not found`);
      draft = t.definition;
      guardrails = t.guardrails;
    }
    const g = guardrails ?? (loadTemplates()[0]?.guardrails as Guardrails);
    const w = createWorkflow(db, { name: body.name, draft, guardrails: g });
    res.status(201).json(workflowDetail(db, w));
  });

  app.get('/api/workflows/:id', (req, res) => {
    res.json(workflowDetail(db, workflow(p(req, 'id'))));
  });

  app.put('/api/workflows/:id', (req, res) => {
    const body = parse(UpdateWorkflowRequest, req.body);
    workflow(p(req, 'id'));
    const w = updateWorkflowDraft(db, p(req, 'id'), { ...(body.name ? { name: body.name } : {}), draft: body.draft, guardrails: body.guardrails });
    const v = validateGraph(body.draft, body.guardrails);
    res.json({ workflow: workflowDetail(db, w), validation: v.ok ? { ok: true, errors: [] } : { ok: false, errors: v.errors } });
  });

  app.post('/api/workflows/:id/validate', (req, res) => {
    const body = parse(ValidateWorkflowRequest, req.body);
    workflow(p(req, 'id'));
    const v = validateGraph(body.draft, body.guardrails);
    res.json(v.ok ? { ok: true, errors: [] } : { ok: false, errors: v.errors });
  });

  app.post('/api/workflows/:id/publish', (req, res) => {
    workflow(p(req, 'id'));
    res.json(publishWorkflow(db, p(req, 'id')));
  });

  app.post('/api/workflows/:id/publish-and-queue', (req, res) => {
    const body = parse(PublishAndQueueRequest, req.body);
    workflow(p(req, 'id'));
    const pub = publishWorkflow(db, p(req, 'id'));
    const runIds: string[] = [];
    for (let i = 0; i < (body.count ?? 1); i++) {
      runIds.push(createRun(db, { workflowId: p(req, 'id'), version: pub.version, triggerKind: 'MANUAL', triggerKey: `manual:${nanoid(10)}` }).runId);
    }
    res.json({ ...pub, runIds });
  });

  app.get('/api/templates', (_req, res) => {
    res.json(loadTemplates());
  });

  app.get('/api/schedules', (req, res) => {
    const wf = typeof req.query.workflowId === 'string' && req.query.workflowId ? req.query.workflowId : undefined;
    res.json(listSchedules(db, wf).map(scheduleView));
  });

  app.post('/api/schedules', (req, res) => {
    const body = parse(CreateScheduleRequest, req.body);
    const cron = cronOrThrow(body.cronExpr);
    const preview = cron.nextRuns(3).map((d) => d.getTime());
    if (preview.length === 0) throw new HttpError(400, 'INVALID_CRON', 'cron expression never fires');
    workflow(body.workflowId);
    const s = createSchedule(db, { workflowId: body.workflowId, cronExpr: body.cronExpr, nextRunAt: preview[0]! });
    res.status(201).json({ schedule: scheduleView(s), preview });
  });

  app.patch('/api/schedules/:id', (req, res) => {
    const body = parse(UpdateScheduleRequest, req.body);
    const cur = listSchedules(db).find((s) => s.id === p(req, 'id'));
    if (!cur) throw new HttpError(404, 'NOT_FOUND', `schedule "${p(req, 'id')}" not found`);
    const s = setScheduleEnabled(db, cur.id, body.enabled, body.enabled ? nextRunAt(cur.cron_expr) : undefined)!;
    res.json(scheduleView(s));
  });

  app.delete('/api/schedules/:id', (req, res) => {
    if (!deleteSchedule(db, p(req, 'id'))) throw new HttpError(404, 'NOT_FOUND', `schedule "${p(req, 'id')}" not found`);
    res.status(204).end();
  });

  // --- §8.2 Runs ---------------------------------------------------------------

  app.post('/api/runs', (req, res) => {
    const body = parse(CreateRunRequest, req.body);
    workflow(body.workflowId);
    const r = createRun(db, {
      workflowId: body.workflowId, ...(body.version !== undefined ? { version: body.version } : {}),
      triggerKind: body.triggerKind ?? 'MANUAL', triggerKey: body.triggerKey ?? `manual:${nanoid(10)}`,
    });
    res.status(r.deduplicated ? 200 : 201).json(r);
  });

  app.get('/api/runs', (req, res) => {
    const wf = typeof req.query.workflowId === 'string' && req.query.workflowId ? req.query.workflowId : null;
    const rows = (wf
      ? db.prepare(`SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY created_at DESC, id DESC`).all(wf)
      : db.prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC, id DESC`).all()) as RunRow[];
    res.json(rows.map((r) => runSummary(db, r)));
  });

  app.get('/api/runs/:id', (req, res) => {
    res.json(runDetail(db, run(p(req, 'id'))));
  });

  app.get('/api/runs/:id/events', (req, res) => {
    run(p(req, 'id'));
    const after = Math.max(0, Number(req.query.after ?? 0) || 0);
    const limit = Math.min(100_000, Math.max(1, Number(req.query.limit ?? 500) || 500));
    res.json(getEvents(db, { runId: p(req, 'id'), after, limit }));
  });

  app.get('/api/runs/:id/invariants', async (req, res) => {
    const r = run(p(req, 'id'));
    let ev;
    try {
      ev = await fetchEvidence(mockUrl);
    } catch (e) {
      throw new HttpError(502, 'GAME_UNREACHABLE', (e as Error).message);
    }
    res.json(computeInvariants(db, r.id, ev));
  });

  app.get('/api/runs/:id/reports', (req, res) => {
    const r = run(p(req, 'id'));
    const reports = getEvents(db, { runId: r.id, limit: 1_000_000 })
      .filter((e) => e.type === 'RECOVERY_SUMMARY')
      .map((e) => e.payload as RecoveryReport);
    res.json(reports);
  });

  app.get('/api/runs/:id/export', (req, res) => {
    const r = run(p(req, 'id'));
    const body = {
      exportedAt: Date.now(), run: r, steps: getRunSteps(db, r.id), intents: getRunIntents(db, r.id),
      raids: getRaids(db, r.id), events: getEvents(db, { runId: r.id, limit: 1_000_000 }),
    };
    res.setHeader('Content-Disposition', `attachment; filename="${r.id}.json"`);
    res.json(body);
  });

  app.post('/api/runs/:id/pause', (req, res) => {
    run(p(req, 'id'));
    res.json(runSummary(db, requestPause(db, p(req, 'id'))));
  });
  app.post('/api/runs/:id/resume', (req, res) => {
    run(p(req, 'id'));
    res.json(runSummary(db, resumeRun(db, p(req, 'id'))));
  });
  app.post('/api/runs/:id/cancel', (req, res) => {
    run(p(req, 'id'));
    res.json(runSummary(db, cancelRun(db, p(req, 'id'))));
  });
  app.post('/api/runs/:id/steps/:stepId/resolve', (req, res) => {
    const body = parse(ResolveStepRequest, req.body);
    run(p(req, 'id'));
    res.json(runSummary(db, resolveStep(db, p(req, 'id'), p(req, 'stepId'), body.decision)));
  });

  // --- §8.3 Frames, game proxy, system, chaos ----------------------------------

  app.get('/api/frames/:sha', (req, res) => {
    const sha = p(req, 'sha');
    if (!SHA_RE.test(sha)) throw new HttpError(400, 'INVALID_REQUEST', 'frame id must be 64 lowercase hex chars');
    const file = resolve(framesDir, `${sha}.png`);
    if (!existsSync(file)) throw new HttpError(404, 'NOT_FOUND', 'frame not found');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/png').send(readFileSync(file));
  });

  app.get('/api/game/screen.png', async (_req, res) => {
    const r = await game('/screen.png');
    res.status(r.status).setHeader('Cache-Control', 'no-store');
    res.type(r.headers.get('content-type') ?? 'application/octet-stream').send(Buffer.from(await r.arrayBuffer()));
  });
  app.get('/api/game/evidence', async (_req, res) => relay(res, '/admin/evidence'));
  app.get('/api/game/chaos', async (_req, res) => relay(res, '/admin/chaos'));
  app.post('/api/game/chaos', async (req, res) => relay(res, '/admin/chaos', { method: 'POST', body: req.body ?? {} }));
  app.post('/api/game/restart-app', async (_req, res) => relay(res, '/device/restart-app', { method: 'POST', body: {} }));
  app.post('/api/game/reset', async (req, res) => {
    if (activeRunCount(db) > 0) throw new HttpError(409, 'RUN_ACTIVE', 'a run is RUNNING/WAITING; reset refused');
    await relay(res, '/admin/reset', { method: 'POST', body: req.body ?? {} });
  });

  app.get('/api/system', async (_req, res) => {
    res.json(await refreshSystem());
  });

  app.post('/api/worker/kill', (_req, res) => {
    const r = supervisor.kill();
    if (!r) throw new HttpError(409, 'NOT_RUNNING', 'no worker is running');
    res.status(202).json(r);
  });
  app.post('/api/worker/start', (_req, res) => {
    const pid = supervisor.start();
    res.json({ pid: pid ?? supervisor.status().pid, started: pid !== null });
  });
  app.post('/api/worker/stop', (_req, res) => {
    res.json(supervisor.stop());
  });

  app.post('/api/server/kill', (_req, res) => {
    res.status(202).json({ pid: process.pid });
    setTimeout(killServer, 100);
  });

  app.get('/api/chaos/flags', (_req, res) => {
    res.json(listChaosFlags(db).map(chaosFlag));
  });
  app.post('/api/chaos/flags', (req, res) => {
    const body = parse(CreateChaosFlagRequest, req.body);
    const id = addChaosFlag(db, { point: body.point, raidIndex: body.raidIndex ?? null, nodeKind: body.nodeKind ?? null, effect: body.effect });
    res.status(201).json(chaosFlag(listChaosFlags(db).find((f) => f.id === id)!));
  });
  app.delete('/api/chaos/flags/:id', (req, res) => {
    if (!deleteChaosFlag(db, Number(p(req, 'id')))) throw new HttpError(404, 'NOT_FOUND', 'chaos flag not found');
    res.status(204).end();
  });

  app.post('/api/judge', (req, res) => {
    const body = parse(JudgeRequest, req.body);
    const flagId = addChaosFlag(db, {
      point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: body.raidIndex ?? 4, nodeKind: 'deploy_pattern', effect: 'JUDGE_FULL',
    });
    res.json({ armed: true, flagId });
  });

  app.post('/api/demo/reset', async (req, res) => {
    const body = parse(DemoResetRequest, req.body);
    if (activeRunCount(db) > 0 && !body.force) throw new HttpError(409, 'RUN_ACTIVE', 'a run is RUNNING/WAITING; pass {force:true}');
    if (activeRunCount(db) > 0) supervisor.kill(); // the worker auto-respawns onto an empty queue
    const workflowIds = resetDemo(db, loadTemplates());
    if (existsSync(framesDir)) {
      for (const f of readdirSync(framesDir)) rmSync(resolve(framesDir, f), { force: true });
    }
    const g = await game('/admin/reset', { method: 'POST', body: {} });
    if (!g.ok) throw new HttpError(502, 'GAME_RESET_FAILED', `game reset → HTTP ${g.status}`);
    res.json({ ok: true, workflowIds });
  });

  // --- §8.4 Sandbox, alerts, settings -----------------------------------------

  app.post('/api/sandbox/test', async (req, res) => {
    const body = parse(SandboxTestRequest, req.body);
    res.json(await runScriptIsolated(body.code, body.input ?? sampleInput()));
  });
  app.get('/api/sandbox/redteam', (_req, res) => {
    res.json(redteamCases());
  });
  app.post('/api/sandbox/redteam/:id', async (req, res) => {
    const spec = REDTEAM.find((c) => c.id === p(req, 'id'));
    if (!spec) throw new HttpError(404, 'NOT_FOUND', `red-team case "${p(req, 'id')}" not found`);
    const workerPidBefore = supervisor.status().pid;
    const result = await runScriptIsolated(spec.code, sampleInput());
    const workerPidAfter = supervisor.status().pid;
    const pass = spec.check(result) && workerPidBefore === workerPidAfter;
    const out: RedteamRunResponse = { id: spec.id, expected: spec.expected, result, pass, workerPidBefore, workerPidAfter };
    res.json(out);
  });

  app.get('/api/alerts', (_req, res) => {
    const out: WebhookDelivery[] = listDeliveries(db, 100).map((d) => ({
      id: d.id, eventId: d.event_id, runId: d.run_id, kind: d.kind, payload: JSON.parse(d.payload_json) as unknown,
      status: d.status, attempts: d.attempts, httpStatus: d.http_status, nextRetryAt: d.next_retry_at,
      lastError: d.last_error, createdAt: d.created_at, deliveredAt: d.delivered_at,
    }));
    res.json(out);
  });
  app.post('/api/alerts/test', (_req, res) => {
    res.status(202).json({ id: enqueueTestAlert(db) });
  });
  app.post('/api/alerts/requeue-local', (_req, res) => {
    res.json({ requeued: requeueLocalOnly(db) });
  });
  app.get('/api/settings/alerts', (_req, res) => {
    const url = process.env.DISCORD_WEBHOOK_URL || getSetting<string>(db, WEBHOOK_SETTING);
    res.json({ configured: Boolean(url), maskedUrl: url ? maskUrl(url) : null });
  });
  app.put('/api/settings/alerts', (req, res) => {
    const body = parse(UpdateAlertSettingsRequest, req.body);
    putSetting(db, WEBHOOK_SETTING, body.webhookUrl);
    const url = process.env.DISCORD_WEBHOOK_URL || body.webhookUrl;
    res.json({ configured: Boolean(url), maskedUrl: url ? maskUrl(url) : null });
  });

  // --- §8.5 SSE ------------------------------------------------------------------

  app.get('/api/stream', (req, res) => sse.handler(req, res));

  // --- Errors ------------------------------------------------------------------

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
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return send(400, 'INVALID_REQUEST', 'body is not valid JSON');
    if (e?.type === 'entity.too.large') return send(413, 'PAYLOAD_TOO_LARGE', 'body exceeds 256kb');
    console.error('[api] unhandled error', err);
    send(500, 'INTERNAL', 'internal error');
  });

  return {
    app, sse, refreshSystem,
    close: () => sse.close(),
  };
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
  const mockUrl = (process.env.MOCK_URL ?? 'http://127.0.0.1:4010').replace(/\/+$/, '');
  const supervisor = createSupervisor({ db });
  supervisor.start();
  const api = createApi({ db, supervisor, mockUrl, boot });
  await api.refreshSystem().catch(() => undefined);
  setInterval(() => void api.refreshSystem().catch(() => undefined), 1000);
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
