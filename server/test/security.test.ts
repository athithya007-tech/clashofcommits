/** A-18: §11 static + contract checks — A-T-NOEVAL (SEC-6), A-T-ISO (SEC-8), SEC-1 bind host, SEC-7 frozen guardrails. */
import express from 'express';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Guardrails } from '../../shared/types';
import { listen } from '../src/api';
import { REPO_ROOT, T1 } from './helpers';

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist' || e === 'fixtures') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e)) out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(REPO_ROOT, p).replaceAll('\\', '/');
/** Strip comments so prose like "never use eval" does not trip the scan. */
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('A-T-NOEVAL (SEC-6)', () => {
  it('no eval / new Function / node:vm / vm2 in server, mock or shared sources', () => {
    const files = ['server/src', 'mock/src', 'shared'].flatMap((d) => {
      try { return sources(join(REPO_ROOT, d)); } catch { return []; }
    });
    expect(files.length).toBeGreaterThan(20);
    const bad = /\beval\s*\(|\bnew\s+Function\s*\(|['"](node:)?vm['"]|['"]vm2['"]/;
    const hits = files.filter((f) => bad.test(code(f))).map(rel);
    expect(hits).toEqual([]);
  });
});

describe('A-T-ISO (SEC-8)', () => {
  it("worker-side code never names '/admin/' except engine/chaos.ts", () => {
    const src = join(REPO_ROOT, 'server', 'src');
    const workerSide = [join(src, 'worker.ts'), ...['engine', 'adapters', 'vision', 'sandbox'].flatMap((d) => sources(join(src, d)))];
    const hits = workerSide.filter((f) => !f.endsWith(join('engine', 'chaos.ts')) && readFileSync(f, 'utf8').includes('/admin/')).map(rel);
    expect(hits).toEqual([]);
    expect(workerSide.some((f) => f.endsWith(join('sandbox', 'quickjs.ts')))).toBe(true);
  });

  it('the sandbox injects no host functions (no newFunction / setProp on the guest global)', () => {
    const qjs = code(join(REPO_ROOT, 'server', 'src', 'sandbox', 'quickjs.ts'));
    expect(qjs).not.toMatch(/newFunction|\.setProp\(|\.global\b/);
  });
});

describe('SEC-1 / SEC-7', () => {
  it('SEC-1: listen() binds 127.0.0.1 by default', async () => {
    const { server } = await listen(express(), 0);
    try {
      expect((server.address() as { address: string }).address).toBe('127.0.0.1');
    } finally {
      server.close();
    }
  });

  it('SEC-7: gem lock and screen assertion are locked to true', () => {
    expect(Guardrails.safeParse({ ...T1.guardrails, zeroGemSpend: false }).success).toBe(false);
    expect(Guardrails.safeParse({ ...T1.guardrails, requireScreenAssertion: false }).success).toBe(false);
    expect(Guardrails.safeParse(T1.guardrails).success).toBe(true);
  });
});

describe('SEC-9 outbox', () => {
  it('only HTTPS Discord webhook URLs are dispatchable (no loopback/private SSRF via env)', async () => {
    const { isDiscordWebhook } = await import('../src/alerts/outbox');
    expect(isDiscordWebhook('https://discord.com/api/webhooks/1/x')).toBe(true);
    for (const u of ['http://discord.com/api/webhooks/1/x', 'http://127.0.0.1:4000/api/server/kill', 'https://discord.com.evil.io/api/webhooks/1'])
      expect(isDiscordWebhook(u), u).toBe(false);
  });
});
