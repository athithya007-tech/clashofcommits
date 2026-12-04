/**
 * Control and pure nodes (PRD.md v1.1 §7.9): trigger, condition, script_condition, delay, loop, notify.
 */
import { createHash } from 'node:crypto';
import type { Metric, NodeConfigOf, Rule, RunContext, SandboxResult, ScriptInput } from '../../../../shared/types';
import type { KindHandler } from './common';

export const trigger: KindHandler<'trigger'> = async () => ({ branch: 'out', output: null, guardrails: [] });

// ---------------------------------------------------------------------------
// condition
// ---------------------------------------------------------------------------

export interface Evaluation { metric: Metric; op: Rule['op']; value: number; actual: number | null; pass: boolean }

export function metricValue(m: Metric, ctx: RunContext, cur: { raid: number; search: number }): number | null {
  const b = ctx.base, v = ctx.village;
  switch (m) {
    case 'base.gold': return b?.gold ?? null;
    case 'base.elixir': return b?.elixir ?? null;
    case 'base.dark': return b?.dark ?? null;
    case 'base.goldPlusElixir': return b ? b.gold + b.elixir : null;
    case 'base.collectorsFull': return b?.collectorsFull ?? null;
    case 'village.gold': return v?.gold ?? null;
    case 'village.elixir': return v?.elixir ?? null;
    case 'village.dark': return v?.dark ?? null;
    case 'village.trophies': return v?.trophies ?? null;
    case 'village.goldStoragePct': return v?.goldStoragePct ?? null;
    case 'village.elixirStoragePct': return v?.elixirStoragePct ?? null;
    case 'army.percent': return ctx.army?.percent ?? null;
    case 'raidIndex': return cur.raid;
    case 'searchAttempt': return cur.search;
  }
}

function compare(a: number, op: Rule['op'], b: number): boolean {
  switch (op) {
    case '>': return a > b;
    case '>=': return a >= b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '==': return a === b;
  }
}

function evaluate(r: Rule, ctx: RunContext, cur: { raid: number; search: number }): Evaluation {
  const actual = metricValue(r.metric, ctx, cur);
  return { metric: r.metric, op: r.op, value: r.value, actual, pass: actual !== null && compare(actual, r.op, r.value) };
}

/** Pure (§7.9): rules with `mode`, plus requireDeadBase (= collectorsFull ≥ 2); a missing value is false. */
export function evaluateCondition(
  cfg: NodeConfigOf<'condition'>,
  ctx: RunContext,
  cur: { raid: number; search: number },
): { branch: 'yes' | 'no'; evaluations: Evaluation[] } {
  const evaluations = cfg.rules.map((r) => evaluate(r, ctx, cur));
  const rulesPass = evaluations.length === 0 || (cfg.mode === 'any' ? evaluations.some((e) => e.pass) : evaluations.every((e) => e.pass));
  let deadPass = true;
  if (cfg.requireDeadBase) {
    const dead = evaluate({ metric: 'base.collectorsFull', op: '>=', value: 2 }, ctx, cur);
    evaluations.push(dead);
    deadPass = dead.pass;
  }
  return { branch: rulesPass && deadPass ? 'yes' : 'no', evaluations };
}

export const condition: KindHandler<'condition'> = async (x) => {
  const r = evaluateCondition(x.node.config, x.ctx, x.cur);
  return { branch: r.branch, output: { evaluations: r.evaluations }, guardrails: [] };
};

// ---------------------------------------------------------------------------
// script_condition (fail-closed, §7.8)
// ---------------------------------------------------------------------------

function closed(message: string, durationMs = 0): SandboxResult {
  return { ok: false, verdict: 'no', reason: message, logs: [], durationMs, error: { class: 'SANDBOX_CRASH', message } };
}

export const scriptCondition: KindHandler<'script_condition'> = async (x, deps) => {
  // §7.8: now = the step's started_at, seed = hash(stepKey), so a re-run sees the same input
  const input: ScriptInput = {
    base: x.ctx.base, village: x.ctx.village, army: x.ctx.army, raidIndex: x.cur.raid, searchAttempt: x.cur.search,
    now: x.step.started_at, seed: stepSeed(x.step.step_key),
  };
  let sandbox: SandboxResult;
  if (!deps.runScript) {
    sandbox = closed('no sandbox is available');
  } else {
    const t = Date.now();
    try {
      sandbox = await deps.runScript(x.node.config.code, input);
    } catch (e) {
      sandbox = closed(e instanceof Error ? e.message : String(e), Date.now() - t);
    }
  }
  const verdict = sandbox.ok ? sandbox.verdict : 'no';
  return { branch: verdict, output: { verdict, reason: sandbox.reason }, sandbox, guardrails: [] };
};

// ---------------------------------------------------------------------------
// delay (durable timer)
// ---------------------------------------------------------------------------

/** 32-bit unsigned hash of a step key (script seed, delay jitter). */
export function stepSeed(stepKey: string): number {
  return createHash('sha256').update(stepKey).digest().readUInt32BE(0);
}

/** Deterministic jitter in [0, jitterMs] from the step key, so a re-run computes the same wakeAt. */
export function seededJitter(stepKey: string, jitterMs: number): number {
  return jitterMs <= 0 ? 0 : stepSeed(stepKey) % (jitterMs + 1);
}

export const delay: KindHandler<'delay'> = async (x) => {
  const stored = x.step.output_json ? (JSON.parse(x.step.output_json) as { wakeAt?: unknown }) : null;
  const wakeAt = typeof stored?.wakeAt === 'number'
    ? stored.wakeAt
    : x.step.started_at + x.node.config.ms + seededJitter(x.step.step_key, x.node.config.jitterMs);
  if (x.now >= wakeAt) return { branch: 'out', output: { wakeAt }, guardrails: [] };
  return { branch: 'out', output: { wakeAt }, wait: { untilMs: wakeAt, reason: 'DELAY' }, guardrails: [] };
};

export const loop: KindHandler<'loop'> = async (x) => ({
  branch: x.cur.raid < x.node.config.count ? 'loop' : 'done',
  output: { raid: x.cur.raid, count: x.node.config.count },
  guardrails: [],
});

export const notify: KindHandler<'notify'> = async (x) => {
  const { title, message } = x.node.config;
  return { branch: 'out', output: { title, message }, alerts: [{ kind: 'CUSTOM', title, description: message, fields: [] }], guardrails: [] };
};
