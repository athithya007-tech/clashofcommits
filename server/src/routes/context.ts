/**
 * Shared route context, validation helpers, and read-model mappers for Express routes.
 */
import { Cron } from 'croner';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import {
  WorkflowTemplate,
  type ChaosFlag,
  type Guardrails,
  type IntentView,
  type RaidRow,
  type RunDetail,
  type RunSummary,
  type Schedule,
  type StepView,
  type SystemStatus,
  type WorkflowDef,
  type WorkflowDetail,
  type WorkflowSummary,
} from '../../../shared/types';
import type { DB } from '../db';
import {
  getRaids,
  getRun,
  getRunIntents,
  getRunSteps,
  getWorkflow,
  listWorkflowVersions,
  parseJson,
  type ChaosFlagRow,
  type RunRow,
  type ScheduleRow,
  type WorkflowRow,
} from '../repo';
import type { Supervisor } from '../supervisor';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TEMPLATES_DIR = resolve(REPO_ROOT, 'shared', 'templates');
const WORKFLOW_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

export interface RouteCtx {
  db: DB;
  supervisor: Supervisor;
  mockUrl: string;
  framesDir: string;
  guardianFile: string;
  killServer: () => void;
  refreshSystem: () => Promise<SystemStatus>;
  game: (path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }) => Promise<globalThis.Response>;
  relay: (res: Response, path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }) => Promise<void>;
  run: (id: string) => RunRow;
  workflow: (id: string) => WorkflowRow;
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    throw new HttpError(400, 'INVALID_REQUEST', 'request body failed validation',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

export const param = (req: Request, k: string): string => String(req.params[k]);

export function parseWorkflowIdQuery(raw: unknown): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !WORKFLOW_ID_RE.test(raw)) {
    throw new HttpError(400, 'INVALID_REQUEST', 'workflowId must be 1..128 characters [A-Za-z0-9_-]');
  }
  return raw;
}

export function parsePositiveIntId(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, 'INVALID_REQUEST', `${label} must be a positive integer`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new HttpError(400, 'INVALID_REQUEST', `${label} must be a positive integer`);
  }
  return n;
}

export function parseEventsQuery(afterRaw: unknown, limitRaw: unknown): { after: number; limit: number } {
  let after = 0;
  if (afterRaw !== undefined && afterRaw !== '') {
    if (typeof afterRaw !== 'string' || !/^\d+$/.test(afterRaw)) {
      throw new HttpError(400, 'INVALID_REQUEST', 'after must be a non-negative integer');
    }
    const n = Number(afterRaw);
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new HttpError(400, 'INVALID_REQUEST', 'after must be a non-negative integer');
    }
    after = n;
  }

  let limit = 500;
  if (limitRaw !== undefined && limitRaw !== '') {
    if (typeof limitRaw !== 'string' || !/^\d+$/.test(limitRaw)) {
      throw new HttpError(400, 'INVALID_REQUEST', 'limit must be a positive integer');
    }
    const n = Number(limitRaw);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new HttpError(400, 'INVALID_REQUEST', 'limit must be a positive integer');
    }
    limit = Math.min(100_000, n);
  }

  return { after, limit };
}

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

export function workflowSummary(w: WorkflowRow): WorkflowSummary {
  return { id: w.id, name: w.name, latestVersion: w.latest_version, updatedAt: w.updated_at };
}

export function workflowDetail(db: DB, w: WorkflowRow): WorkflowDetail {
  return {
    id: w.id,
    name: w.name,
    draft: JSON.parse(w.draft_json) as WorkflowDef,
    guardrails: JSON.parse(w.guardrails_json) as Guardrails,
    latestVersion: w.latest_version,
    versions: listWorkflowVersions(db, w.id).map((v) => ({
      version: v.version,
      contentHash: v.content_hash,
      createdAt: v.created_at,
    })),
  };
}

function maxRaidsOf(run: RunRow): number {
  const def = JSON.parse(run.definition_snapshot) as WorkflowDef;
  const g = JSON.parse(run.guardrails_snapshot) as Guardrails;
  const loop = def.nodes.find((n) => n.config.kind === 'loop')?.config as { count?: number } | undefined;
  return Math.min(loop?.count ?? g.maxRaids, g.maxRaids);
}

export function runSummary(db: DB, run: RunRow): RunSummary {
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
    id: run.id,
    workflowId: run.workflow_id,
    workflowName: (getWorkflow(db, run.workflow_id)?.name) ?? run.workflow_id,
    version: run.workflow_version,
    contentHash: run.content_hash,
    triggerKind: run.trigger_kind,
    status: run.status,
    waitReason: run.wait_reason,
    raidIndex: run.raid_index,
    maxRaids: maxRaidsOf(run),
    raidsCompleted: agg.done,
    recoveries,
    duplicates,
    gemsSpent: agg.gems,
    createdAt: run.created_at,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    queuePosition,
  };
}

export function runDetail(db: DB, run: RunRow): RunDetail {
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
      ...runSummary(db, run),
      cursorNodeId: run.cursor_node_id,
      searchAttempt: run.search_attempt,
      consecutiveSkips: run.consecutive_skips,
      context: JSON.parse(run.context_json) as RunDetail['run']['context'],
      leaseEpoch: run.lease_epoch,
      leaseOwner: run.lease_owner,
      deadlineAt: run.deadline_at,
      errorMessage: run.error_message,
    },
    definition: JSON.parse(run.definition_snapshot) as WorkflowDef,
    guardrails: JSON.parse(run.guardrails_snapshot) as Guardrails,
    steps,
    raids,
    intents,
    lastEventId,
  };
}

export const chaosFlag = (f: ChaosFlagRow): ChaosFlag => ({
  id: f.id, point: f.point, raidIndex: f.raid_index, nodeKind: f.node_kind, effect: f.effect, createdAt: f.created_at,
});

export const scheduleView = (s: ScheduleRow): Schedule => ({
  id: s.id, workflowId: s.workflow_id, cronExpr: s.cron_expr, enabled: s.enabled === 1, nextRunAt: s.next_run_at, lastFiredAt: s.last_fired_at,
});

export function cronOrThrow(expr: string): Cron {
  try {
    return new Cron(expr, { paused: true });
  } catch {
    throw new HttpError(400, 'INVALID_CRON', 'invalid cron expression');
  }
}

export function nextRunAt(expr: string): number {
  const next = cronOrThrow(expr).nextRun();
  if (!next) throw new HttpError(400, 'INVALID_CRON', 'cron expression never fires');
  return next.getTime();
}

export function maskUrl(url: string): string {
  return url.length > 40 ? `${url.slice(0, 40)}…` : url;
}

export function buildLookups(db: DB) {
  return {
    run: (id: string): RunRow => {
      const r = getRun(db, id);
      if (!r) throw new HttpError(404, 'NOT_FOUND', `run "${id}" not found`);
      return r;
    },
    workflow: (id: string): WorkflowRow => {
      const w = getWorkflow(db, id);
      if (!w) throw new HttpError(404, 'NOT_FOUND', `workflow "${id}" not found`);
      return w;
    },
  };
}
