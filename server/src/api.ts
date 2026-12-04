/**
 * Server entry (PRD.md v1.1 §3.2, §7.10): boot recovery → supervisor → listen(BIND_HOST, API_PORT).
 * The API never executes steps (the worker does). §8 routes land in A-13.
 */
import express from 'express';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { bootRecovery } from './boot';
import { openEngineDb, type DB } from './db';
import { createSupervisor, type Supervisor } from './supervisor';

export interface ApiDeps {
  db: DB;
  supervisor: Supervisor;
  mockUrl: string;
  boot: { bootCount: number; bootedAt: number };
}

export function createApi(_deps: ApiDeps): express.Express {
  const app = express();
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'not found' } });
  });
  return app;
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
  const app = createApi({ db, supervisor, mockUrl, boot });
  const port = Number(process.env.API_PORT ?? 4000);
  const host = process.env.BIND_HOST ?? '127.0.0.1';
  await listen(app, port, host);
  console.log(JSON.stringify({ svc: 'api', pid: process.pid, port, bootCount: boot.bootCount, recovered: boot.recoveredRuns.length, msg: 'api listening' }));
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error(`api: failed to start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
