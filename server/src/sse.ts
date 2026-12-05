/**
 * SSE stream (PRD.md v1.1 §8.5): GET /api/stream?runId=<id>|all
 *
 * - Headers: text/event-stream, no-cache/no-transform, keep-alive, X-Accel-Buffering: no; flushHeaders; `retry: 1000`.
 * - Cursor: Last-Event-ID header, else ?after=, else 0. Every 250 ms: execution_events WHERE id > cursor
 *   [AND run_id = ?] ORDER BY id LIMIT 500 → `id: <id>\nevent: <type>\ndata: <EngineEvent JSON>\n\n`.
 * - Every 1000 ms `event: system` (no id) with SystemStatus; every 15 s `: ping`.
 * - Timers are cleared on req 'close'.
 */
import type { Request, Response } from 'express';
import type { SystemStatus } from '../../shared/types';
import { noteExpectedError } from '../../shared/errors';
import type { DB } from './db';
import { getEvents } from './repo';

export interface SseOptions {
  pollMs?: number;
  systemMs?: number;
  pingMs?: number;
  batch?: number;
  maxConnections?: number;
}

const DEFAULT_MAX_SSE_CLIENTS = 50;

export interface SseHub {
  handler(req: Request, res: Response): void;
  /** Open connections (for tests and /api/system diagnostics). */
  readonly connections: number;
  /** End every open stream (server shutdown, tests). */
  close(): void;
}

const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Last-Event-ID header, else ?after=, else 0; anything non-numeric counts as 0. */
function parseCursor(header: string | undefined, after: unknown): number {
  for (const raw of [header, typeof after === 'string' ? after : undefined]) {
    if (raw === undefined || raw === '') continue;
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n >= 0) return n;
  }
  return 0;
}

export function createSseHub(db: DB, system: () => SystemStatus | null, opts: SseOptions = {}): SseHub {
  const pollMs = opts.pollMs ?? 250;
  const systemMs = opts.systemMs ?? 1000;
  const pingMs = opts.pingMs ?? 15_000;
  const batch = opts.batch ?? 500;
  const envMax = Number(process.env.MAX_SSE_CLIENTS);
  const maxConnections = opts.maxConnections ?? (Number.isInteger(envMax) && envMax > 0 ? envMax : DEFAULT_MAX_SSE_CLIENTS);
  const open = new Set<() => void>();

  return {
    get connections() {
      return open.size;
    },
    close() {
      for (const end of [...open]) end();
    },
    handler(req, res) {
      if (open.size >= maxConnections) {
        res.status(429).json({ error: { code: 'TOO_MANY_STREAMS', message: 'too many concurrent SSE connections' } });
        return;
      }
      const runParam = typeof req.query.runId === 'string' ? req.query.runId : 'all';
      if (runParam !== 'all' && !RUN_ID.test(runParam)) {
        res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'runId must be a run id or "all"' } });
        return;
      }
      const runId = runParam === 'all' ? undefined : runParam;
      let cursor = parseCursor(req.header('Last-Event-ID'), req.query.after);

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write('retry: 1000\n\n');

      let closed = false;
      const write = (chunk: string): void => {
        if (!closed && !res.writableEnded) res.write(chunk);
      };
      const pump = (): void => {
        try {
          for (;;) {
            const events = getEvents(db, { ...(runId ? { runId } : {}), after: cursor, limit: batch });
            for (const e of events) {
              write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
              cursor = e.id;
            }
            if (events.length < batch || closed) break;
          }
        } catch (err) {
          /* a busy DB skips one poll */
          noteExpectedError('sse:pump', err);
        }
      };
      const sendSystem = (): void => {
        const s = system();
        if (s) write(`event: system\ndata: ${JSON.stringify(s)}\n\n`);
      };

      pump();
      sendSystem();
      const timers = [
        setInterval(pump, pollMs),
        setInterval(sendSystem, systemMs),
        setInterval(() => write(': ping\n\n'), pingMs),
      ];
      const end = (): void => {
        if (closed) return;
        closed = true;
        for (const t of timers) clearInterval(t);
        open.delete(end);
        if (!res.writableEnded) res.end();
      };
      open.add(end);
      req.on('close', end);
      res.on('close', end);
    },
  };
}
