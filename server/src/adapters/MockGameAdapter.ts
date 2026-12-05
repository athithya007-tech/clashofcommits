/**
 * HTTP adapter for the game testbed (PRD.md v1.1 §6.8), default http://127.0.0.1:4010 (MOCK_URL).
 */
import type { Pt } from '../../../shared/game-contract';
import { noteExpectedError } from '../../../shared/errors';
import { TapTarget } from '../../../shared/types';
import { PermanentError, TransientNetworkError } from '../engine/errors';
import { HTTP_TIMEOUT_MS, defaultMockUrl, type GameAdapter, type LedgerLookup, type TapResponse } from './GameAdapter';

const NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);

/** §7.7: is this thrown fetch error a network failure (as opposed to a bug)? */
function isNetworkFailure(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return true;
  const code = (e as { cause?: { code?: string } }).cause?.code;
  if (code && NETWORK_CODES.has(code)) return true;
  return e.name === 'TypeError' && /fetch failed|terminated/i.test(e.message);
}

const ACTIONS = new Set(['BATTLE_START', 'TRAIN', 'WALL_UPGRADE', 'NAVIGATE']);
const MAX_FRAME_BYTES = 10 * 1024 * 1024;

function parseTapResponse(body: unknown, path: string): TapResponse {
  const b = body as Record<string, unknown> | null;
  const ok = b !== null && typeof b === 'object'
    && typeof b.accepted === 'boolean' && typeof b.applied === 'boolean' && typeof b.replayed === 'boolean'
    && (b.action === null || (typeof b.action === 'string' && ACTIONS.has(b.action)))
    && (b.target === null || TapTarget.safeParse(b.target).success);
  if (!ok) throw new PermanentError(`${path}: malformed TapResponse ${JSON.stringify(body).slice(0, 200)}`);
  return {
    accepted: b.accepted as boolean, applied: b.applied as boolean, replayed: b.replayed as boolean,
    action: b.action as TapResponse['action'], target: b.target as TapResponse['target'],
    ...('result' in b ? { result: b.result } : {}),
  };
}

function parseLedger(body: unknown, key: string): LedgerLookup {
  const b = body as { found?: unknown; entry?: Record<string, unknown> } | null;
  if (b?.found === false) return { supported: true, found: false };
  const e = b?.entry;
  if (b?.found === true && e && typeof e.key === 'string' && typeof e.action === 'string' && typeof e.appliedAt === 'number') {
    return { supported: true, found: true, entry: { key: e.key, action: e.action, appliedAt: e.appliedAt, result: e.result ?? null } };
  }
  throw new PermanentError(`/ledger/${key}: malformed body ${JSON.stringify(body).slice(0, 200)}`);
}

function describe(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const code = (e as { cause?: { code?: string } }).cause?.code;
  return code ? `${e.name}: ${code}` : `${e.name}: ${e.message}`;
}

export interface MockGameAdapterOptions {
  baseUrl?: string;
  timeoutMs?: number;
}

export class MockGameAdapter implements GameAdapter {
  readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(opts: MockGameAdapterOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? defaultMockUrl()).replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? HTTP_TIMEOUT_MS;
  }

  async health(): Promise<{ ok: true; pid: number | null }> {
    const b = (await this.json('GET', '/health')) as { ok?: unknown; pid?: unknown };
    if (b.ok !== true) throw new TransientNetworkError('/health: game not ok');
    return { ok: true, pid: typeof b.pid === 'number' ? b.pid : null };
  }

  async capture(): Promise<Buffer> {
    const res = await this.request('GET', '/screen.png');
    const contentLen = Number(res.headers.get('content-length') ?? 0);
    if (Number.isFinite(contentLen) && contentLen > MAX_FRAME_BYTES) {
      await res.body?.cancel();
      throw new PermanentError(`/screen.png: frame exceeds ${MAX_FRAME_BYTES} byte limit`);
    }
    const buf = Buffer.from(await this.read(res, '/screen.png', (r) => r.arrayBuffer()));
    if (buf.length > MAX_FRAME_BYTES) throw new PermanentError(`/screen.png: frame exceeds ${MAX_FRAME_BYTES} byte limit`);
    if (buf.length < 8 || buf.subarray(1, 4).toString('latin1') !== 'PNG') throw new PermanentError('/screen.png: not a PNG');
    return buf;
  }

  async tap(p: Pt, opts: { intentKey?: string } = {}): Promise<TapResponse> {
    const body = await this.json('POST', '/input/tap', { x: Math.round(p.x), y: Math.round(p.y) }, opts.intentKey);
    return parseTapResponse(body, '/input/tap');
  }

  /** One atomic deploy action (§6.8): all points are one keyed action. */
  async tapSequence(points: Pt[], opts: { intentKey: string }): Promise<TapResponse> {
    const body = await this.json('POST', '/input/taps', { points: points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) }, opts.intentKey);
    return parseTapResponse(body, '/input/taps');
  }

  async lookupIntent(key: string): Promise<LedgerLookup> {
    return parseLedger(await this.json('GET', `/ledger/${encodeURIComponent(key)}`), key);
  }

  async restartApp(): Promise<void> {
    await this.json('POST', '/device/restart-app', {});
  }

  // -------------------------------------------------------------------------

  private async request(method: 'GET' | 'POST', path: string, body?: unknown, intentKey?: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (intentKey) headers['Idempotency-Key'] = intentKey;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      if (isNetworkFailure(e)) throw new TransientNetworkError(`${method} ${path}: ${describe(e)}`);
      throw e;
    }
    if (res.status === 503) {
      await res.body?.cancel();
      throw new TransientNetworkError(`HTTP 503 from game (${method} ${path})`);
    }
    if (!res.ok) {
      const text = await res.text().catch((err) => {
        noteExpectedError('adapter:read-error-body', err);
        return '';
      });
      throw new PermanentError(`HTTP ${res.status} from game (${method} ${path}) ${text.slice(0, 200)}`);
    }
    return res;
  }

  /** Read a body; a connection dropped mid-body is a network failure too. */
  private async read<T>(res: Response, path: string, fn: (r: Response) => Promise<T>): Promise<T> {
    try {
      return await fn(res);
    } catch (e) {
      if (isNetworkFailure(e)) throw new TransientNetworkError(`${path}: ${describe(e)}`);
      throw new PermanentError(`${path}: unreadable body (${describe(e)})`);
    }
  }

  private async json(method: 'GET' | 'POST', path: string, body?: unknown, intentKey?: string): Promise<unknown> {
    const res = await this.request(method, path, body, intentKey);
    return this.read(res, path, (r) => r.json() as Promise<unknown>);
  }
}
