/**
 * QuickJS-in-WASM sandbox (PRD.md v1.1 §7.8, SEC-5).
 *
 * - A fresh WASM module per evaluation (64 MiB WebAssembly ceiling), 16 MiB runtime limit, 256 KiB stack,
 *   200 ms interrupt deadline.
 * - No host functions are injected: the guest sees only the QuickJS intrinsics plus the PRELUDE below.
 * - Fail-closed: every error yields verdict 'no' with `error.class` set; this function never throws.
 */
import { newQuickJSWASMModuleFromVariant, newVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import releaseSync from '@jitl/quickjs-wasmfile-release-sync';
import { z } from 'zod';
import type { SandboxErrorClass, SandboxResult, ScriptInput } from '../../../shared/types';
import { noteExpectedError } from '../../../shared/errors';

// lib is ES2023 without DOM, so the WebAssembly global is untyped here; declare the one constructor we use.
declare const WebAssembly: { Memory: new (d: { initial: number; maximum: number }) => object };

const SANDBOX_TIMEOUT_MS = 200;
const MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const MAX_STACK_BYTES = 256 * 1024; // 512 KiB aborts the host (§7.8): never raise this
const MAX_OUTPUT_CHARS = 4096;

const ScriptReturn = z.object({ verdict: z.enum(['yes', 'no']), reason: z.string().max(200) });

/** The guest program. `input` is embedded as a JSON string literal; no host value crosses the boundary. */
function guestProgram(code: string, input: ScriptInput): string {
  return `"use strict";
const __freeze = (v) => { if (v && typeof v === 'object') { Object.freeze(v); for (const k of Object.keys(v)) __freeze(v[k]); } return v; };
const __stringify = JSON.stringify;
const __String = String;
const input = __freeze(JSON.parse(${JSON.stringify(JSON.stringify(input))}));
const __logs = [];
const console = Object.freeze({ log: (...a) => { if (__logs.length < 20) __logs.push(a.map(__String).join(' ').slice(0, 200)); } });
Date.now = () => input.now;
Math.random = (() => { let s = input.seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
const __user = (function (input, console) {
${code}
});
const __r = __user(input, console);
__stringify({ result: __r, logs: __logs });`;
}

/** Map a QuickJS error dump to a §7.8 error class. */
export function classifyGuestError(err: unknown): { class: SandboxErrorClass; message: string } {
  const e = (err ?? {}) as { name?: unknown; message?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : typeof err === 'string' ? err : JSON.stringify(err) ?? 'unknown';
  if (name === 'InternalError' || /^InternalError/.test(message)) {
    if (/interrupted/.test(message)) return { class: 'TIMEOUT', message };
    if (/out of memory/.test(message)) return { class: 'OOM', message };
    if (/stack overflow/.test(message)) return { class: 'STACK', message };
  }
  if (/out of memory/.test(message)) return { class: 'OOM', message };
  return { class: 'THROWN', message: `${name ? `${name}: ` : ''}${message}`.slice(0, 500) };
}

const fail = (cls: SandboxErrorClass, message: string, logs: string[], startedAt: number): SandboxResult => ({
  ok: false, verdict: 'no', reason: `${cls}: ${message}`.slice(0, 200), logs, durationMs: Date.now() - startedAt,
  error: { class: cls, message: message.slice(0, 500) },
});

export async function runScript(code: string, input: ScriptInput, timeoutMs = SANDBOX_TIMEOUT_MS): Promise<SandboxResult> {
  const startedAt = Date.now();
  let rt: { dispose(): void } | null = null;
  let ctx: { dispose(): void } | null = null;
  try {
    // fresh WASM instance per evaluation, with a hard memory ceiling (1024 pages = 64 MiB)
    const variant = newVariant(releaseSync, { wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 1024 }) });
    const QJS = await newQuickJSWASMModuleFromVariant(variant);
    const runtime = QJS.newRuntime();
    rt = runtime;
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(MAX_STACK_BYTES);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));
    const context = runtime.newContext();
    ctx = context;

    const r = context.evalCode(guestProgram(code, input), 'script.js');
    if (r.error) {
      const dumped: unknown = context.dump(r.error);
      r.error.dispose();
      const c = classifyGuestError(dumped);
      return fail(c.class, c.message, [], startedAt);
    }
    const out: unknown = context.dump(r.value);
    r.value.dispose();
    if (typeof out !== 'string') return fail('BAD_RETURN', 'script produced no result', [], startedAt);
    if (out.length > MAX_OUTPUT_CHARS) return fail('OUTPUT_TOO_LARGE', `output is ${out.length} chars (max ${MAX_OUTPUT_CHARS})`, [], startedAt);

    const parsed = JSON.parse(out) as { result?: unknown; logs?: unknown };
    const logs = Array.isArray(parsed.logs) ? parsed.logs.filter((l): l is string => typeof l === 'string') : [];
    const ret = ScriptReturn.safeParse(parsed.result);
    if (!ret.success) {
      return fail('BAD_RETURN', `expected { verdict: 'yes'|'no', reason: string ≤ 200 }, got ${JSON.stringify(parsed.result ?? null).slice(0, 120)}`, logs, startedAt);
    }
    return { ok: true, verdict: ret.data.verdict, reason: ret.data.reason, logs, durationMs: Date.now() - startedAt };
  } catch (e) {
    // host-side throw (WASM abort, library bug): never crash the caller
    const message = e instanceof Error ? e.message : String(e);
    const c = /out of memory/i.test(message) ? 'OOM' : 'SANDBOX_CRASH';
    return fail(c, message, [], startedAt);
  } finally {
    try {
      ctx?.dispose();
    } catch (err) {
      noteExpectedError('quickjs:dispose-ctx', err);
    }
    try {
      rt?.dispose();
    } catch (err) {
      noteExpectedError('quickjs:dispose-rt', err);
    }
  }
}

/** A sample MATCH_FOUND input (default for POST /api/sandbox/test and the red team). */
export function sampleInput(now: number = Date.now()): ScriptInput {
  return {
    base: { gold: 412_000, elixir: 388_000, dark: 2_100, collectorsFull: 3, deadBase: true },
    village: { gold: 1_200_000, elixir: 950_000, dark: 14_000, gems: 500, trophies: 1_480, goldStoragePct: 60, elixirStoragePct: 48 },
    army: { percent: 100, spellsReady: true },
    raidIndex: 1, searchAttempt: 1, now, seed: 42,
  };
}
