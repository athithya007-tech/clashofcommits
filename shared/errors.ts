/**
 * Explicit handler for expected, non-fatal catch branches (cleanup, probe timeouts, closing DBs).
 * Silent in normal execution and tests; logs structured details when RAIDLEDGER_DEBUG=1.
 */
export function noteExpectedError(scope: string, err: unknown): void {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (env?.RAIDLEDGER_DEBUG !== '1') return;
  const msg = err instanceof Error ? err.message : String(err);
  console.debug(`[${scope}] ${msg}`);
}
