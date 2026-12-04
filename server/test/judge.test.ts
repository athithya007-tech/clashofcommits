/**
 * T-E2E-13 (PRD.md v1.1 §9.9, §13.1): `npm run judge` against a real guardian-run stack → exit code 0
 * (run COMPLETED after network-down + server kill, every survival check and I1–I8 green).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runJudge } from '../../scripts/judge';
import { startStack, type Stack } from './helpers';

let stack: Stack | null = null;
afterEach(async () => {
  await stack?.close();
  stack = null;
});

describe('Judge Mode', () => {
  it('T-E2E-13: runJudge → exit 0; every L1–L5 survival check passes', async () => {
    stack = await startStack();
    const lines: string[] = [];
    const r = await runJudge({ apiUrl: stack.apiUrl, mockUrl: stack.mockUrl, dataDir: stack.dir, timeoutMs: 200_000, log: (l) => lines.push(l) });
    expect(r.code, `${r.error ?? ''}\n${lines.join('\n')}`).toBe(0);
    expect(r.status).toBe('COMPLETED');
    expect(r.checks.filter((c) => !c.pass), lines.join('\n')).toEqual([]);
    // ≥ 2: under heavy parallel load the guardian has (rarely) restarted the server once more; recovery still holds
    expect(stack.guardianState()!.server.starts).toBeGreaterThanOrEqual(2);
  }, 240_000);
});
