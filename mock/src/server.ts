/**
 * Mock external services (SPEC.md §4.2, §6.7) — the "external world".
 * Runs as its own process on :4010 with its own mock.db. It never opens engine.db,
 * so an engine crash can never roll back an external side effect.
 *
 * Env: MOCK_DB (default <repo>/mock.db), MOCK_PORT (default 4010), MOCK_SLOW_MS (default 5000).
 */
import Database from 'better-sqlite3';
import express, { type Request, type Response } from 'express';
import { createHash, randomInt } from 'node:crypto';
import type { Server } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type DB = Database.Database;

export const SERVICES = ['tickets', 'email', 'sheet'] as const;
export type Service = (typeof SERVICES)[number];
export const FAULT_MODES = ['HEALTHY', 'OUTAGE_503', 'PERMANENT_400', 'SLOW_TIMEOUT'] as const;
export type FaultMode = (typeof FAULT_MODES)[number];
type Outcome = 'CREATED' | 'REPLAYED' | 'REJECTED_503' | 'REJECTED_400' | 'CONFLICT_409' | 'SLOW_TIMEOUT';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function defaultMockDbPath(): string {
  return process.env.MOCK_DB ? resolve(process.env.MOCK_DB) : resolve(REPO_ROOT, 'mock.db');
}

// §4.2 verbatim.
const MOCK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, to_addr TEXT NOT NULL,
  idempotency_key TEXT UNIQUE, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sheet_rows (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, ticket_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  service TEXT NOT NULL,
  order_id TEXT, idempotency_key TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('CREATED','REPLAYED','REJECTED_503','REJECTED_400','CONFLICT_409','SLOW_TIMEOUT')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fault_modes (
  service TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('HEALTHY','OUTAGE_503','PERMANENT_400','SLOW_TIMEOUT'))
);
`;

export function openMockDb(path: string = defaultMockDbPath()): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('busy_timeout = 5000');
  db.exec(MOCK_SCHEMA_SQL);
  const seed = db.prepare(`INSERT OR IGNORE INTO fault_modes (service, mode) VALUES (?, 'HEALTHY')`);
  for (const s of SERVICES) seed.run(s);
  return db;
}

// ---------------------------------------------------------------------------
// Per-service definitions
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;

interface ServiceDef {
  table: 'tickets' | 'emails' | 'sheet_rows';
  /** Returns an error string if the body is invalid. */
  validate(body: Body): string | null;
  /** Build the new row id + stored response. */
  build(body: Body, orderNum: string): { id: string; response: Record<string, unknown> };
  /** Insert the row (extra columns differ per table). */
  insert(db: DB, row: { id: string; body: Body; key: string | null; hash: string; responseJson: string; now: number }): void;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SERVICE_DEFS: Record<Service, ServiceDef> = {
  tickets: {
    table: 'tickets',
    validate: (b) => (isStr(b.orderId) ? null : 'orderId is required'),
    build: (_b, n) => {
      const id = `QR-${n}-${suffix()}`;
      return { id, response: { ticketId: id, qrCode: `stepledger://ticket/${id}` } };
    },
    insert: (db, r) =>
      db
        .prepare(`INSERT INTO tickets (id, order_id, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(r.id, r.body.orderId, r.key, r.hash, r.responseJson, r.now),
  },
  email: {
    table: 'emails',
    validate: (b) => {
      if (!isStr(b.orderId)) return 'orderId is required';
      if (!isStr(b.to) || !EMAIL_RE.test(b.to)) return 'to must be a valid email address';
      if (!isStr(b.ticketId)) return 'ticketId is required';
      return null;
    },
    build: (b, n) => {
      const id = `EM-${n}-${suffix()}`;
      return { id, response: { emailId: id, to: b.to } };
    },
    insert: (db, r) =>
      db
        .prepare(`INSERT INTO emails (id, order_id, to_addr, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(r.id, r.body.orderId, r.body.to, r.key, r.hash, r.responseJson, r.now),
  },
  sheet: {
    table: 'sheet_rows',
    validate: (b) => {
      if (!isStr(b.orderId)) return 'orderId is required';
      if (!isStr(b.ticketId)) return 'ticketId is required';
      if (!isStr(b.email)) return 'email is required';
      return null;
    },
    build: (_b, n) => {
      const id = `ROW-${n}-${suffix()}`;
      return { id, response: { rowId: id } };
    },
    insert: (db, r) =>
      db
        .prepare(`INSERT INTO sheet_rows (id, order_id, ticket_id, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(r.id, r.body.orderId, r.body.ticketId, r.key, r.hash, r.responseJson, r.now),
  },
};

const SUFFIX_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function suffix(): string {
  let s = '';
  for (let i = 0; i < 3; i++) s += SUFFIX_CHARS[randomInt(SUFFIX_CHARS.length)];
  return s;
}

/** 'ORD-901' → '901'. Falls back to a sanitized order id if it has no digits. */
function orderNumber(orderId: string): string {
  const digits = orderId.match(/\d+/g)?.join('');
  return digits && digits.length > 0 ? digits : orderId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'X';
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export interface MockServerOptions {
  dbPath?: string;
  /** Delay before responding in SLOW_TIMEOUT mode (§6.7: 5 s). */
  slowMs?: number;
}

export interface MockServer {
  app: express.Express;
  db: DB;
  listen(port?: number): Promise<{ server: Server; port: number }>;
  close(): Promise<void>;
}

export function createMockServer(opts: MockServerOptions = {}): MockServer {
  const db = openMockDb(opts.dbPath ?? defaultMockDbPath());
  const slowMs = opts.slowMs ?? Number(process.env.MOCK_SLOW_MS ?? 5000);
  let server: Server | null = null;

  const logRequest = db.prepare(
    `INSERT INTO requests (service, order_id, idempotency_key, outcome, created_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const getMode = db.prepare(`SELECT mode FROM fault_modes WHERE service = ?`).pluck();
  const log = (service: Service, orderId: string | null, key: string | null, outcome: Outcome) =>
    logRequest.run(service, orderId, key, outcome, Date.now());

  function faultModes(): Record<Service, FaultMode> {
    const rows = db.prepare(`SELECT service, mode FROM fault_modes`).all() as { service: Service; mode: FaultMode }[];
    const out = { tickets: 'HEALTHY', email: 'HEALTHY', sheet: 'HEALTHY' } as Record<Service, FaultMode>;
    for (const r of rows) out[r.service] = r.mode;
    return out;
  }

  /**
   * §6.7 steps 2–4 in one IMMEDIATE tx, so the lookup and the insert can't interleave.
   * The effect is committed when this returns.
   */
  const applyEffect = db.transaction(
    (service: Service, body: Body, key: string | null): { status: 200 | 201 | 409; payload: Record<string, unknown> } => {
      const def = SERVICE_DEFS[service];
      const orderId = body.orderId as string;
      const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');

      if (key !== null) {
        const existing = db
          .prepare(`SELECT request_hash, response_json FROM ${def.table} WHERE idempotency_key = ?`)
          .get(key) as { request_hash: string; response_json: string } | undefined;
        if (existing) {
          if (existing.request_hash === hash) {
            log(service, orderId, key, 'REPLAYED');
            return { status: 200, payload: { ...JSON.parse(existing.response_json), replayed: true } };
          }
          log(service, orderId, key, 'CONFLICT_409');
          return { status: 409, payload: { error: 'IDEMPOTENCY_KEY_CONFLICT', message: 'Idempotency-Key reused with a different request body' } };
        }
      }

      const { id, response } = def.build(body, orderNumber(orderId));
      const stored = { ...response, orderId };
      def.insert(db, { id, body, key, hash, responseJson: JSON.stringify(stored), now: Date.now() });
      log(service, orderId, key, 'CREATED');
      return { status: 201, payload: { ...stored, replayed: false } };
    },
  );

  const app = express();
  app.use(express.json({ limit: '64kb' }));

  for (const service of SERVICES) {
    app.post(`/${service}`, async (req: Request, res: Response) => {
      const body: Body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Body) : {};
      const rawKey = req.get('Idempotency-Key');
      const key = rawKey && rawKey.trim().length > 0 ? rawKey.trim() : null;
      const orderId = isStr(body.orderId) ? body.orderId : null;
      const mode = (getMode.get(service) as FaultMode | undefined) ?? 'HEALTHY';

      // §6.7 step 1: fault modes that reject before any effect.
      if (mode === 'OUTAGE_503') {
        log(service, orderId, key, 'REJECTED_503');
        res.status(503).json({ error: 'SERVICE_UNAVAILABLE', service });
        return;
      }
      if (mode === 'PERMANENT_400') {
        log(service, orderId, key, 'REJECTED_400');
        res.status(400).json({ error: 'BAD_REQUEST', message: `${service} rejected the request (PERMANENT_400 fault mode)` });
        return;
      }

      const invalid = SERVICE_DEFS[service].validate(body);
      if (invalid) {
        log(service, orderId, key, 'REJECTED_400');
        res.status(400).json({ error: 'BAD_REQUEST', message: invalid });
        return;
      }

      // Steps 2–4: commit the effect (or replay / conflict).
      const result = applyEffect.immediate(service, body, key);

      // Step 5: SLOW_TIMEOUT — effect is already committed; delay the response past the caller's timeout.
      if (mode === 'SLOW_TIMEOUT') {
        log(service, orderId, key, 'SLOW_TIMEOUT');
        await new Promise((r) => setTimeout(r, slowMs));
        if (res.destroyed || res.writableEnded) return; // caller gave up; the effect still happened
      }
      res.status(result.status).json(result.payload);
    });
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, pid: process.pid });
  });

  app.get('/chaos', (_req, res) => {
    res.json({ faultModes: faultModes() });
  });

  app.post('/chaos', (req, res) => {
    const { service, mode } = (req.body ?? {}) as { service?: unknown; mode?: unknown };
    if (!SERVICES.includes(service as Service) || !FAULT_MODES.includes(mode as FaultMode)) {
      res.status(400).json({ error: 'INVALID_FAULT_MODE', details: { services: SERVICES, modes: FAULT_MODES } });
      return;
    }
    db.prepare(`INSERT INTO fault_modes (service, mode) VALUES (?, ?) ON CONFLICT(service) DO UPDATE SET mode = excluded.mode`).run(
      service,
      mode,
    );
    res.json({ faultModes: faultModes() });
  });

  app.get('/evidence', (req, res) => {
    const orderId = typeof req.query.orderId === 'string' && req.query.orderId.length > 0 ? req.query.orderId : null;
    const where = orderId === null ? '' : 'WHERE order_id = ?';
    const args = orderId === null ? [] : [orderId];
    const count = (table: 'tickets' | 'emails' | 'sheet_rows') =>
      db.prepare(`SELECT COUNT(*) FROM ${table} ${where}`).pluck().get(...args) as number;
    const outcomeCount = (outcomes: Outcome[]) =>
      db
        .prepare(`SELECT COUNT(*) FROM requests ${where}${where ? ' AND' : ' WHERE'} outcome IN (${outcomes.map(() => '?').join(',')})`)
        .pluck()
        .get(...args, ...outcomes) as number;

    const replayed = outcomeCount(['REPLAYED']);
    const ticketIds = db.prepare(`SELECT id FROM tickets ${where} ORDER BY created_at`).pluck().all(...args) as string[];
    const recent = (
      db
        .prepare(
          `SELECT seq, service, order_id, idempotency_key, outcome, created_at FROM requests ${where} ORDER BY seq DESC LIMIT 10`,
        )
        .all(...args) as { seq: number; service: Service; order_id: string | null; idempotency_key: string | null; outcome: Outcome; created_at: number }[]
    ).map((r) => ({
      seq: r.seq,
      service: r.service,
      orderId: r.order_id,
      idempotencyKey: r.idempotency_key,
      outcome: r.outcome,
      createdAt: r.created_at,
    }));

    res.json({
      tickets: count('tickets'),
      emails: count('emails'),
      sheetRows: count('sheet_rows'),
      requests: {
        created: outcomeCount(['CREATED']),
        replayed,
        rejected: outcomeCount(['REJECTED_503', 'REJECTED_400', 'CONFLICT_409']),
      },
      duplicatesBlocked: replayed,
      ticketIds,
      recent,
    });
  });

  app.post('/reset', (_req, res) => {
    db.transaction(() => {
      db.exec(`DELETE FROM tickets; DELETE FROM emails; DELETE FROM sheet_rows; DELETE FROM requests; DELETE FROM sqlite_sequence WHERE name = 'requests';`);
      db.exec(`UPDATE fault_modes SET mode = 'HEALTHY'`);
    }).immediate();
    res.json({ ok: true });
  });

  return {
    app,
    db,
    listen(port = Number(process.env.MOCK_PORT ?? 4010)) {
      return new Promise((resolveListen, reject) => {
        const s = app.listen(port, (err?: Error) => {
          if (err) return reject(err);
          server = s;
          const addr = s.address();
          resolveListen({ server: s, port: typeof addr === 'object' && addr ? addr.port : port });
        });
        s.on('error', reject);
      });
    },
    close() {
      return new Promise((resolveClose) => {
        const done = () => {
          if (db.open) db.close();
          resolveClose();
        };
        if (!server) return done();
        server.closeAllConnections();
        server.close(() => done());
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Entry point: `tsx mock/src/server.ts`
// ---------------------------------------------------------------------------

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mock = createMockServer();
  mock
    .listen()
    .then(({ port }) => {
      console.log(JSON.stringify({ svc: 'mock', pid: process.pid, port, db: mock.db.name, msg: 'mock external services listening' }));
    })
    .catch((err: Error) => {
      console.error(`mock: failed to start: ${err.message}`);
      process.exit(1);
    });
}
