/**
 * GameAdapter (PRD.md v1.1 §6.8): the worker's only view of the game. Worker-facing endpoints only
 * (GET /health, GET /screen.png, POST /input/tap, POST /input/taps, GET /ledger/:key, POST /device/restart-app);
 * never the admin API (A-T-ISO).
 *
 * Errors follow §7.7: ECONNREFUSED / ECONNRESET / fetch failure / timeout (HTTP_TIMEOUT_MS) / HTTP 503 throw
 * TransientNetworkError (the circuit breaker's input); any other non-2xx or a malformed body throws PermanentError.
 */
import { validateMockUrl } from '../../../shared/url';
import type { ExecAdapter } from '../engine/executor';

export type { ExecAdapter, LedgerLookup, TapResponse } from '../engine/executor';

export const HTTP_TIMEOUT_MS = 2000;
const DEFAULT_MOCK_URL = 'http://127.0.0.1:4010';

export interface GameAdapter extends ExecAdapter {
  /** GET /health */
  health(): Promise<{ ok: true; pid: number | null }>;
}

/** MOCK_URL (§3 env; default http://127.0.0.1:4010), validated and without a trailing slash. */
export function defaultMockUrl(env: Record<string, string | undefined> = process.env): string {
  return validateMockUrl(env.MOCK_URL ?? DEFAULT_MOCK_URL, { allowRemote: env.ALLOW_REMOTE_MOCK === '1' });
}
