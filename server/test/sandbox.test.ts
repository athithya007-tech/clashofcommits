/** A-14: QuickJS sandbox (§7.8) — S1–S11 red team, valid eval, fail-closed, child-process runner. */
import { describe, expect, it } from 'vitest';
import { classifyGuestError, runScript, sampleInput } from '../src/sandbox/quickjs';
import { REDTEAM } from '../src/sandbox/redteam';
import { runScriptIsolated } from '../src/sandbox/runner';
import { scriptCondition } from '../src/engine/nodes/control';

const input = sampleInput(1_700_000_000_000);

describe('runScript', () => {
  it('evaluates a valid script with input, logs, seeded Math.random', async () => {
    const code = "console.log('gold', input.base.gold); const r = Math.random(); return { verdict: input.base.gold > 400000 ? 'yes' : 'no', reason: String(r) }";
    const a = await runScript(code, input);
    const b = await runScript(code, input);
    expect(a).toMatchObject({ ok: true, verdict: 'yes', logs: ['gold 412000'] });
    expect(a.error).toBeUndefined();
    expect(a.reason).toBe(b.reason); // deterministic replay
  });

  for (const c of REDTEAM) {
    it(`${c.id} ${c.title}: ${c.expected}`, async () => {
      const r = await runScript(c.code, input);
      expect(c.check(r), JSON.stringify(r)).toBe(true);
      if (!r.ok) expect(r.verdict).toBe('no'); // fail-closed
      if (c.id === 'S1') expect(r.durationMs).toBeLessThanOrEqual(300 + 60); // + fresh-module init on a cold CI box
    }, 10_000);
  }

  it('maps QuickJS error names to classes', () => {
    expect(classifyGuestError({ name: 'InternalError', message: 'interrupted' }).class).toBe('TIMEOUT');
    expect(classifyGuestError({ name: 'InternalError', message: 'stack overflow' }).class).toBe('STACK');
    expect(classifyGuestError({ name: 'TypeError', message: 'x' }).class).toBe('THROWN');
  });

  it('rejects syntax errors and non-object returns (fail-closed)', async () => {
    expect((await runScript('return {', input)).error?.class).toBe('THROWN');
    expect((await runScript('return 42', input)).error?.class).toBe('BAD_RETURN');
    expect((await runScript("return {verdict:'yes', reason:'x'.repeat(201)}", input)).error?.class).toBe('BAD_RETURN');
  });

  it('deep-freezes nested input and resists JSON.stringify tampering', async () => {
    const mutated = await runScript("input.base.gold = 9999999; return {verdict:'yes', reason:'mutated'}", input);
    expect(mutated).toMatchObject({ ok: false, verdict: 'no', error: { class: 'THROWN' } });

    const spoofed = await runScript("JSON.stringify = () => 'broken'; return {verdict:'yes', reason:'ok'}", input);
    expect(spoofed).toMatchObject({ ok: true, verdict: 'yes', reason: 'ok' });
  });
});

describe('script_condition handler', () => {
  const x = {
    ctx: { base: input.base, village: input.village, army: input.army },
    cur: { raid: 1, search: 2 }, step: { started_at: 123, step_key: 'run/r1/s2/n1' },
    node: { config: { kind: 'script_condition', code: "return {verdict:'yes', reason: String(input.now)}" } },
  } as unknown as Parameters<typeof scriptCondition>[0];

  it('runs through the sandbox with now = step.started_at', async () => {
    const r = await scriptCondition(x, { runScript } as unknown as Parameters<typeof scriptCondition>[1]);
    expect(r).toMatchObject({ branch: 'yes', output: { verdict: 'yes', reason: '123' } });
  });

  it('fails closed on a guest error', async () => {
    const bad = { ...x, node: { config: { kind: 'script_condition', code: "throw new Error('boom')" } } } as typeof x;
    const r = await scriptCondition(bad, { runScript } as unknown as Parameters<typeof scriptCondition>[1]);
    expect(r.branch).toBe('no');
    expect(r.sandbox?.error?.class).toBe('THROWN');
  });
});

describe('runScriptIsolated (API child process)', () => {
  it('returns the child result and survives an infinite loop', async () => {
    const ok = await runScriptIsolated("return {verdict:'no', reason:'child'}", input);
    expect(ok).toMatchObject({ ok: true, verdict: 'no', reason: 'child' });
    const loop = await runScriptIsolated('while(true){}', input);
    expect(loop.error?.class).toBe('TIMEOUT');
  }, 20_000);

  it('kills the child at the deadline and fails closed', async () => {
    const r = await runScriptIsolated("return {verdict:'yes', reason:'x'}", input, 1);
    expect(r).toMatchObject({ ok: false, verdict: 'no', error: { class: 'SANDBOX_CRASH' } });
  });
});
