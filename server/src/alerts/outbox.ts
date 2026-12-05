/**
 * Discord alert outbox dispatcher (PRD.md v1.1 §9.8; API process, 1 s tick, max 5 per tick).
 *
 * - no URL → LOCAL_ONLY; POST with a 5 s timeout; 2xx → DELIVERED;
 * - 429 → RETRYING at now + retry_after·1000 (JSON body), else the Retry-After header, else 5 s;
 * - 5xx / network error → RETRYING with min(1000·2^attempts, 60000);
 * - 400/401/403/404 (and any other 4xx) → FAILED_PERMANENT; attempts > 8 → FAILED_PERMANENT.
 *
 * The body comes from Track 2's `discordFormat` (server/src/alerts/discordFormat.ts) when that file exists;
 * until it merges, `fallbackFormat` below applies the same §9.8 colours and limits.
 * All DB writes go through repo.ts in their own tx; no await happens inside one.
 */
import { noteExpectedError } from '../../../shared/errors';
import { AlertInput, type AlertKind, type DiscordBody } from '../../../shared/types';
import type { DB } from '../db';
import { dueDeliveries, getSetting, recordDeliveryOutcome, type DeliveryOutcome, type WebhookDeliveryRow } from '../repo';

export const WEBHOOK_SETTING = 'alerts.webhookUrl';
const TICK_MS = 1000;
const BATCH = 5;
const POST_TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 8;

export type Formatter = (a: AlertInput) => DiscordBody;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) =>
  Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

const DISCORD_PREFIXES = ['https://discord.com/api/webhooks/', 'https://discordapp.com/api/webhooks/'];
/** SEC-9: only HTTPS Discord webhook URLs are ever POSTed to (no SSRF to loopback/private hosts via the env var). */
export const isDiscordWebhook = (u: string): boolean => DISCORD_PREFIXES.some((p) => u.startsWith(p));

function webhookUrl(db: DB): string | null {
  const url = process.env.DISCORD_WEBHOOK_URL || getSetting<string>(db, WEBHOOK_SETTING) || null;
  return url && isDiscordWebhook(url) ? url : null;
}

// --- fallback formatter (§9.8) --------------------------------------------------------------------

const GREEN = 5763719;
const RED = 15548997;
const BLURPLE = 5793266;
const COLOR: Record<AlertKind, number> = {
  RAID_COMPLETED: GREEN, RUN_COMPLETED: GREEN, RECOVERY_COMPLETED: GREEN,
  RUN_FAILED: RED, RUN_NEEDS_ATTENTION: RED, GUARDRAIL_TRIGGERED: RED,
  CUSTOM: BLURPLE, TEST: BLURPLE,
};
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`);

export function fallbackFormat(a: AlertInput): DiscordBody {
  const title = cut(a.title, 256);
  const footer = cut(`event #${a.eventId} · run ${a.runId ?? '—'}`, 2048);
  let fields = a.fields.slice(0, 25).map((f) => ({
    name: cut(f.name, 256), value: cut(f.value, 1024), ...(f.inline !== undefined ? { inline: f.inline } : {}),
  }));
  const fieldsLen = () => fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  const budget = 6000 - title.length - footer.length;
  // trim the description first, then drop fields from the end
  let description = cut(a.description, Math.min(4096, Math.max(0, budget - fieldsLen())));
  while (fields.length > 0 && description.length + fieldsLen() > budget) {
    fields = fields.slice(0, -1);
    description = cut(a.description, Math.min(4096, Math.max(0, budget - fieldsLen())));
  }
  return {
    username: 'RaidLedger', allowed_mentions: { parse: [] },
    embeds: [{ title, description, color: COLOR[a.kind], fields, footer: { text: footer }, timestamp: new Date(a.at).toISOString() }],
  };
}

/** Track 2's formatter if merged, else the fallback. Resolved once, lazily (a runtime path, so tsc never needs the file). */
let formatterP: Promise<Formatter> | null = null;
function resolveFormatter(): Promise<Formatter> {
  formatterP ??= import(/* @vite-ignore */ new URL('./discordFormat.ts', import.meta.url).href)
    .then((m: { discordFormat?: unknown }) => (typeof m.discordFormat === 'function' ? (m.discordFormat as Formatter) : fallbackFormat))
    .catch(() => fallbackFormat);
  return formatterP;
}

// --- dispatch ---------------------------------------------------------------------------------------

export const backoffMs = (attempts: number) => Math.min(1000 * 2 ** attempts, 60_000);

/** 429 delay: JSON `retry_after` (seconds) → `Retry-After` header (seconds) → 5 s. */
export function retryAfterMs(bodyText: string, header: string | null): number {
  try {
    const v = (JSON.parse(bodyText) as { retry_after?: unknown }).retry_after;
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.ceil(v * 1000);
  } catch (err) {
    noteExpectedError('outbox:retry-after-json', err);
  }
  const h = header === null ? NaN : Number(header);
  return Number.isFinite(h) && h >= 0 ? Math.ceil(h * 1000) : 5000;
}

function classifyResponse(row: WebhookDeliveryRow, status: number, bodyText: string, retryAfter: string | null, now: number): DeliveryOutcome {
  if (status >= 200 && status < 300) return { status: 'DELIVERED', httpStatus: status };
  const attempts = row.attempts + 1;
  if (status === 429) {
    if (attempts > MAX_ATTEMPTS) return { status: 'FAILED_PERMANENT', httpStatus: status, error: `HTTP 429 after ${attempts} attempts` };
    return { status: 'RETRYING', httpStatus: status, nextRetryAt: now + retryAfterMs(bodyText, retryAfter), error: 'HTTP 429 rate limited' };
  }
  if (status >= 500) return transientFailure(row, status, `HTTP ${status}`, now);
  return { status: 'FAILED_PERMANENT', httpStatus: status, error: `HTTP ${status}: ${bodyText.slice(0, 200)}` };
}

function transientFailure(row: WebhookDeliveryRow, httpStatus: number | null, error: string, now: number): DeliveryOutcome {
  const attempts = row.attempts + 1;
  if (attempts > MAX_ATTEMPTS) return { status: 'FAILED_PERMANENT', httpStatus, error: `${error} (after ${attempts} attempts)` };
  return { status: 'RETRYING', httpStatus, nextRetryAt: now + backoffMs(attempts), error };
}

export interface OutboxDeps {
  db: DB;
  fetch?: FetchLike;
  now?: () => number;
  format?: Formatter;
  getUrl?: (db: DB) => string | null;
  log?: (m: string) => void;
}

export interface Outbox {
  /** One dispatch pass (≤ BATCH deliveries). Resolves to the number of rows processed. */
  tick(): Promise<number>;
  start(): void;
  stop(): void;
}

export function createOutbox(deps: OutboxDeps): Outbox {
  const { db } = deps;
  const doFetch: FetchLike = deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const now = deps.now ?? Date.now;
  const getUrl = deps.getUrl ?? webhookUrl;
  const log = deps.log ?? ((m: string) => console.log(JSON.stringify({ svc: 'outbox', pid: process.pid, msg: m })));
  let timer: NodeJS.Timeout | null = null;
  let busy = false;

  async function send(row: WebhookDeliveryRow, url: string, format: Formatter): Promise<DeliveryOutcome> {
    let body: string;
    try {
      body = JSON.stringify(format(AlertInput.parse(JSON.parse(row.payload_json))));
    } catch (e) {
      return { status: 'FAILED_PERMANENT', httpStatus: null, error: `bad payload: ${e instanceof Error ? e.message : String(e)}` };
    }
    try {
      const res = await doFetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      const text = await res.text().catch((err) => {
        noteExpectedError('outbox:read-body', err);
        return '';
      });
      return classifyResponse(row, res.status, text, res.headers.get('retry-after'), now());
    } catch (e) {
      return transientFailure(row, null, `network: ${e instanceof Error ? e.message : String(e)}`, now());
    }
  }

  async function tick(): Promise<number> {
    if (busy) return 0;
    busy = true;
    try {
      const rows = dueDeliveries(db, now(), BATCH);
      if (rows.length === 0) return 0;
      const url = getUrl(db);
      if (!url) {
        for (const r of rows) recordDeliveryOutcome(db, r.id, { status: 'LOCAL_ONLY' }, now());
        return rows.length;
      }
      const format = deps.format ?? (await resolveFormatter());
      for (const r of rows) {
        const o = await send(r, url, format); // network I/O outside any tx
        recordDeliveryOutcome(db, r.id, o, now());
        if (o.status !== 'DELIVERED') log(`delivery ${r.id} → ${o.status}${'error' in o ? `: ${o.error}` : ''}`);
      }
      return rows.length;
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick().catch((e: unknown) => log(`tick failed: ${e instanceof Error ? e.message : String(e)}`)), TICK_MS);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
