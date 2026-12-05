/**
 * Run lifecycle, inspection, invariants, reports, export, and operator controls (§8.2).
 */
import type express from 'express';
import { nanoid } from 'nanoid';
import { CreateRunRequest, ResolveStepRequest, type RecoveryReport } from '../../../shared/types';
import { computeInvariants, fetchEvidence } from '../invariants';
import {
  cancelRun,
  createRun,
  getEvents,
  getRaids,
  getRunIntents,
  getRunSteps,
  requestPause,
  resolveStep,
  resumeRun,
  type RunRow,
} from '../repo';
import {
  HttpError,
  param,
  parse,
  parseEventsQuery,
  parseWorkflowIdQuery,
  runDetail,
  runSummary,
  type RouteCtx,
} from './context';

export function registerRunRoutes(app: express.Express, ctx: RouteCtx): void {
  const { db, mockUrl, run, workflow } = ctx;

  app.post('/api/runs', (req, res) => {
    const body = parse(CreateRunRequest, req.body);
    workflow(body.workflowId);
    const r = createRun(db, {
      workflowId: body.workflowId,
      ...(body.version !== undefined ? { version: body.version } : {}),
      triggerKind: body.triggerKind ?? 'MANUAL',
      triggerKey: body.triggerKey ?? `manual:${nanoid(10)}`,
    });
    res.status(r.deduplicated ? 200 : 201).json(r);
  });

  app.get('/api/runs', (req, res) => {
    const wf = parseWorkflowIdQuery(req.query.workflowId);
    const rows = (wf
      ? db.prepare(`SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY created_at DESC, id DESC`).all(wf)
      : db.prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC, id DESC`).all()) as RunRow[];
    res.json(rows.map((r) => runSummary(db, r)));
  });

  app.get('/api/runs/:id', (req, res) => {
    res.json(runDetail(db, run(param(req, 'id'))));
  });

  app.get('/api/runs/:id/events', (req, res) => {
    const id = param(req, 'id');
    run(id);
    const { after, limit } = parseEventsQuery(req.query.after, req.query.limit);
    res.json(getEvents(db, { runId: id, after, limit }));
  });

  app.get('/api/runs/:id/invariants', async (req, res) => {
    const r = run(param(req, 'id'));
    let ev: Awaited<ReturnType<typeof fetchEvidence>>;
    try {
      ev = await fetchEvidence(mockUrl);
    } catch {
      throw new HttpError(502, 'GAME_UNREACHABLE', 'unable to fetch game evidence');
    }
    res.json(computeInvariants(db, r.id, ev));
  });

  app.get('/api/runs/:id/reports', (req, res) => {
    const r = run(param(req, 'id'));
    const reports = getEvents(db, { runId: r.id, limit: 1_000_000 })
      .filter((e) => e.type === 'RECOVERY_SUMMARY')
      .map((e) => e.payload as RecoveryReport);
    res.json(reports);
  });

  app.get('/api/runs/:id/export', (req, res) => {
    const r = run(param(req, 'id'));
    const body = {
      exportedAt: Date.now(),
      run: r,
      steps: getRunSteps(db, r.id),
      intents: getRunIntents(db, r.id),
      raids: getRaids(db, r.id),
      events: getEvents(db, { runId: r.id, limit: 1_000_000 }),
    };
    res.setHeader('Content-Disposition', `attachment; filename="${r.id}.json"`);
    res.json(body);
  });

  app.post('/api/runs/:id/pause', (req, res) => {
    const id = param(req, 'id');
    run(id);
    res.json(runSummary(db, requestPause(db, id)));
  });

  app.post('/api/runs/:id/resume', (req, res) => {
    const id = param(req, 'id');
    run(id);
    res.json(runSummary(db, resumeRun(db, id)));
  });

  app.post('/api/runs/:id/cancel', (req, res) => {
    const id = param(req, 'id');
    run(id);
    res.json(runSummary(db, cancelRun(db, id)));
  });

  app.post('/api/runs/:id/steps/:stepId/resolve', (req, res) => {
    const body = parse(ResolveStepRequest, req.body);
    const id = param(req, 'id');
    run(id);
    res.json(runSummary(db, resolveStep(db, id, param(req, 'stepId'), body.decision)));
  });
}
