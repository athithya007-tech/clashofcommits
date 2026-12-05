/**
 * QuickJS / WASM sandbox testing and red-team routes (§8.4).
 */
import type express from 'express';
import { SandboxTestRequest, type RedteamRunResponse } from '../../../shared/types';
import { sampleInput } from '../sandbox/quickjs';
import { REDTEAM, redteamCases } from '../sandbox/redteam';
import { runScriptIsolated } from '../sandbox/runner';
import { HttpError, param, parse, type RouteCtx } from './context';

export function registerSandboxRoutes(app: express.Express, ctx: RouteCtx): void {
  const { supervisor } = ctx;

  app.post('/api/sandbox/test', async (req, res) => {
    const body = parse(SandboxTestRequest, req.body);
    res.json(await runScriptIsolated(body.code, body.input ?? sampleInput()));
  });

  app.get('/api/sandbox/redteam', (_req, res) => {
    res.json(redteamCases());
  });

  app.post('/api/sandbox/redteam/:id', async (req, res) => {
    const id = param(req, 'id');
    const spec = REDTEAM.find((c) => c.id === id);
    if (!spec) throw new HttpError(404, 'NOT_FOUND', `red-team case "${id}" not found`);
    const workerPidBefore = supervisor.status().pid;
    const result = await runScriptIsolated(spec.code, sampleInput());
    const workerPidAfter = supervisor.status().pid;
    const pass = spec.check(result) && workerPidBefore === workerPidAfter;
    const out: RedteamRunResponse = { id: spec.id, expected: spec.expected, result, pass, workerPidBefore, workerPidAfter };
    res.json(out);
  });
}
