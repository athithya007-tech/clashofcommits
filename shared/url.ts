/**
 * Shared MOCK_URL validation (SSRF defence).
 * Allows only http/https loopback URLs unless ALLOW_REMOTE_MOCK=1 or allowRemote: true.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function validateMockUrl(raw: string, opts?: { allowRemote?: boolean }): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid MOCK_URL "${raw}": must be a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid MOCK_URL protocol "${parsed.protocol}": only http: and https: are allowed`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid MOCK_URL: embedded credentials are not allowed');
  }
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const allowRemote = opts?.allowRemote ?? env?.ALLOW_REMOTE_MOCK === '1';
  const host = parsed.hostname.toLowerCase();
  if (!allowRemote && !LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Unsafe MOCK_URL host "${parsed.hostname}": must be loopback unless ALLOW_REMOTE_MOCK=1`);
  }
  return trimmed.replace(/\/+$/, '');
}
