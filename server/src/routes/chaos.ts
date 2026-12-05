/**
 * Frames, game proxy, system status, worker/server controls, chaos flags, judge, and demo reset (§8.3).
 */
import type express from 'express';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { CreateChaosFlagRequest, DemoResetRequest, JudgeRequest } from '../../../shared/types';
import {
  activeRunCount,
  addChaosFlag,
  deleteChaosFlag,
  listChaosFlags,
  resetDemo,
} from '../repo';
import {
  HttpError,
  chaosFlag,
  loadTemplates,
  param,
  parse,
  parsePositiveIntId,
  type RouteCtx,
} from './context';

const SHA_RE = /^[a-f0-9]{64}$/;

const GameChaosRequest = z.object({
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

const GameResetRequest = z.object({
  seed: z.number().int().optional(),
});

export function registerChaosRoutes(app: express.Express, ctx: RouteCtx): void {
  const { db, supervisor, framesDir, killServer, refreshSystem, game, relay } = ctx;

  app.get('/api/frames/:sha', (req, res) => {
    const sha = param(req, 'sha');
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
  app.post('/api/game/chaos', async (req, res) => {
    const body = parse(GameChaosRequest, req.body);
    await relay(res, '/admin/chaos', { method: 'POST', body });
  });
  app.post('/api/game/restart-app', async (_req, res) => relay(res, '/device/restart-app', { method: 'POST', body: {} }));
  app.post('/api/game/reset', async (req, res) => {
    const body = parse(GameResetRequest, req.body);
    if (activeRunCount(db) > 0) throw new HttpError(409, 'RUN_ACTIVE', 'a run is RUNNING/WAITING; reset refused');
    await relay(res, '/admin/reset', { method: 'POST', body });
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
    const id = parsePositiveIntId(param(req, 'id'), 'chaos flag id');
    if (!deleteChaosFlag(db, id)) throw new HttpError(404, 'NOT_FOUND', 'chaos flag not found');
    res.status(204).end();
  });

  app.post('/api/judge', (req, res) => {
    const body = parse(JudgeRequest, req.body);
    const flagId = addChaosFlag(db, {
      point: 'AFTER_ACTION_BEFORE_CHECKPOINT',
      raidIndex: body.raidIndex ?? 4,
      nodeKind: 'deploy_pattern',
      effect: 'JUDGE_FULL',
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
}
