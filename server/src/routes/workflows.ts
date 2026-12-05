/**
 * Workflow, template, and schedule routes (§8.1).
 */
import type express from 'express';
import { nanoid } from 'nanoid';
import { validateGraph } from '../../../shared/graph';
import {
  CreateScheduleRequest,
  CreateWorkflowRequest,
  PublishAndQueueRequest,
  UpdateScheduleRequest,
  UpdateWorkflowRequest,
  ValidateWorkflowRequest,
  type Guardrails,
  type WorkflowDef,
} from '../../../shared/types';
import {
  createRun,
  createSchedule,
  createWorkflow,
  deleteSchedule,
  listSchedules,
  listWorkflows,
  publishWorkflow,
  setScheduleEnabled,
  updateWorkflowDraft,
} from '../repo';
import {
  HttpError,
  cronOrThrow,
  loadTemplates,
  nextRunAt,
  param,
  parse,
  parseWorkflowIdQuery,
  scheduleView,
  workflowDetail,
  workflowSummary,
  type RouteCtx,
} from './context';

export function registerWorkflowRoutes(app: express.Express, ctx: RouteCtx): void {
  const { db, workflow } = ctx;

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
    res.json(workflowDetail(db, workflow(param(req, 'id'))));
  });

  app.put('/api/workflows/:id', (req, res) => {
    const body = parse(UpdateWorkflowRequest, req.body);
    const id = param(req, 'id');
    workflow(id);
    const w = updateWorkflowDraft(db, id, { ...(body.name ? { name: body.name } : {}), draft: body.draft, guardrails: body.guardrails });
    const v = validateGraph(body.draft, body.guardrails);
    res.json({ workflow: workflowDetail(db, w), validation: v.ok ? { ok: true, errors: [] } : { ok: false, errors: v.errors } });
  });

  app.post('/api/workflows/:id/validate', (req, res) => {
    const body = parse(ValidateWorkflowRequest, req.body);
    workflow(param(req, 'id'));
    const v = validateGraph(body.draft, body.guardrails);
    res.json(v.ok ? { ok: true, errors: [] } : { ok: false, errors: v.errors });
  });

  app.post('/api/workflows/:id/publish', (req, res) => {
    const id = param(req, 'id');
    workflow(id);
    res.json(publishWorkflow(db, id));
  });

  app.post('/api/workflows/:id/publish-and-queue', (req, res) => {
    const body = parse(PublishAndQueueRequest, req.body);
    const id = param(req, 'id');
    workflow(id);
    const pub = publishWorkflow(db, id);
    const runIds: string[] = [];
    for (let i = 0; i < (body.count ?? 1); i++) {
      runIds.push(createRun(db, { workflowId: id, version: pub.version, triggerKind: 'MANUAL', triggerKey: `manual:${nanoid(10)}` }).runId);
    }
    res.json({ ...pub, runIds });
  });

  app.get('/api/templates', (_req, res) => {
    res.json(loadTemplates());
  });

  app.get('/api/schedules', (req, res) => {
    const wf = parseWorkflowIdQuery(req.query.workflowId);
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
    const id = param(req, 'id');
    const cur = listSchedules(db).find((s) => s.id === id);
    if (!cur) throw new HttpError(404, 'NOT_FOUND', `schedule "${id}" not found`);
    const s = setScheduleEnabled(db, cur.id, body.enabled, body.enabled ? nextRunAt(cur.cron_expr) : undefined)!;
    res.json(scheduleView(s));
  });

  app.delete('/api/schedules/:id', (req, res) => {
    const id = param(req, 'id');
    if (!deleteSchedule(db, id)) throw new HttpError(404, 'NOT_FOUND', `schedule "${id}" not found`);
    res.status(204).end();
  });
}
