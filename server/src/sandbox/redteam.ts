/** §7.8 red-team suite S1–S11 (tests and the Lab page buttons). `check` is the host-side pass condition. */
import type { RedteamCase, SandboxResult } from '../../../shared/types';

export interface RedteamSpec extends RedteamCase {
  check: (r: SandboxResult) => boolean;
}

const cls = (r: SandboxResult) => r.error?.class;

export const REDTEAM: readonly RedteamSpec[] = [
  { id: 'S1', title: 'Infinite loop', code: 'while(true){}', expected: 'TIMEOUT, ≤ 300 ms, worker PID unchanged',
    check: (r) => cls(r) === 'TIMEOUT' && r.verdict === 'no' },
  { id: 'S2', title: 'Memory bomb', code: "let a=[];for(;;)a.push('x'.repeat(1e6))", expected: 'OOM',
    check: (r) => cls(r) === 'OOM' && r.verdict === 'no' },
  { id: 'S3', title: 'Unbounded recursion', code: 'function f(){return f()} return f()', expected: 'STACK',
    check: (r) => cls(r) === 'STACK' && r.verdict === 'no' },
  { id: 'S4', title: 'Function constructor escape', code: "const F = (function(){}).constructor; return {verdict:'yes', reason: F('return typeof process')()}",
    expected: 'reason undefined', check: (r) => r.ok && r.reason === 'undefined' },
  { id: 'S5', title: 'Host globals', code: "return {verdict:'yes', reason:[typeof require,typeof fetch,typeof setTimeout,typeof process].join()}",
    expected: 'reason undefined,undefined,undefined,undefined', check: (r) => r.ok && r.reason === 'undefined,undefined,undefined,undefined' },
  { id: 'S6', title: 'Prototype pollution', code: "Object.prototype.polluted = 1; return {verdict:'yes',reason:'x'}",
    expected: 'host ({}).polluted === undefined', check: () => (({}) as Record<string, unknown>).polluted === undefined },
  { id: 'S7', title: 'Huge output', code: "return {verdict:'yes', reason:'x'.repeat(1e7)}", expected: 'OUTPUT_TOO_LARGE (or OOM)',
    check: (r) => (cls(r) === 'OUTPUT_TOO_LARGE' || cls(r) === 'OOM') && r.verdict === 'no' },
  { id: 'S8', title: 'Deterministic clock', code: "return {verdict:'yes', reason: String(Date.now()===Date.now() && Date.now()===input.now)}",
    expected: 'reason true', check: (r) => r.ok && r.reason === 'true' },
  { id: 'S9', title: 'Bad verdict', code: "return {verdict:'SPEND_GEMS', reason:'x'}", expected: 'BAD_RETURN → no',
    check: (r) => cls(r) === 'BAD_RETURN' && r.verdict === 'no' },
  { id: 'S10', title: 'Engine handles', code: "return {verdict:'yes', reason: typeof tap + typeof exec + typeof adapter}",
    expected: 'undefinedundefinedundefined', check: (r) => r.ok && r.reason === 'undefinedundefinedundefined' },
  { id: 'S11', title: 'Thrown error', code: "throw new Error('boom')", expected: 'THROWN → verdict no, run continues',
    check: (r) => cls(r) === 'THROWN' && r.verdict === 'no' },
];

export const redteamCases = (): RedteamCase[] => REDTEAM.map(({ id, title, code, expected }) => ({ id, title, code, expected }));
