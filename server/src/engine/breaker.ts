/**
 * Per-run circuit breaker (PRD.md v1.1 §7.7). Held in worker memory; its transitions are published as events.
 *
 * CLOSED     count consecutive TRANSIENT_NETWORK failures. Idempotent reads (capture, ledger lookup) are retried in
 *            place; a tap is never re-sent blindly (the step re-runs from ensure() instead).
 * OPEN       at 3: BREAKER_OPENED, run WAITING / NETWORK (lease + heartbeat kept), RUN_WAITING. Probe GET /health with
 *            full-jitter backoff random(0, min(5000, 500·2^k)). No captures and no taps.
 * HALF_OPEN  a probe succeeded: BREAKER_HALF_OPEN, then one capture. Success → CLOSED (BREAKER_CLOSED, RUNNING,
 *            RUN_RESUMED) and the step re-runs without spending an attempt (NetworkInterrupted); failure → OPEN.
 */
import type { DB } from '../db';
import { InvalidTransitionOrFenced, appendLeaseEvent, breakerClosed, breakerOpened, type LeaseCtx } from '../repo';
import { GuardrailViolation, NetworkInterrupted, TransientNetworkError } from './errors';
import type { ExecAdapter } from './executor';

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerDeps {
  db: DB;
  claim: LeaseCtx;
  /** GET /health; throws TransientNetworkError when the game is unreachable. */
  probe(): Promise<void>;
  /** The HALF_OPEN check: one capture (GET /screen.png). */
  check(): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  random?(): number;
  /** Heartbeat saw a newer epoch: stop probing. */
  isFenced?(): boolean;
  /** The run's deadline_at (MAX_RUN_DURATION still applies while OPEN). */
  deadlineAt?: number;
  threshold?: number;
}

/** Full-jitter backoff for the k-th /health probe. */
export function probeDelayMs(k: number, random: () => number): number {
  return Math.floor(random() * Math.min(5000, 500 * 2 ** k));
}

const READ_RETRY_MS = 200;

export class CircuitBreaker {
  state: BreakerState = 'CLOSED';
  failures = 0;
  private readonly random: () => number;
  private readonly threshold: number;

  constructor(private readonly d: BreakerDeps) {
    this.random = d.random ?? Math.random;
    this.threshold = d.threshold ?? 3;
  }

  /** Run one adapter call under the breaker. `retry` = the call is idempotent and may be repeated in place. */
  async call<T>(fn: () => Promise<T>, opts: { retry: boolean }): Promise<T> {
    for (;;) {
      try {
        const r = await fn();
        this.failures = 0;
        return r;
      } catch (e) {
        if (!(e instanceof TransientNetworkError)) throw e;
        this.failures++;
        if (this.failures >= this.threshold) {
          await this.openUntilRecovered(e.message);
          throw new NetworkInterrupted(`network recovered after ${e.message}; re-running the step`);
        }
        if (!opts.retry) throw new NetworkInterrupted(`tap failed on the network (${e.message}); re-running the step`);
        await this.d.sleep(READ_RETRY_MS * this.failures);
      }
    }
  }

  /** The adapter as the executor should see it. restartApp is local (ADB) and bypasses the breaker. */
  wrap(a: ExecAdapter): ExecAdapter {
    return {
      capture: () => this.call(() => a.capture(), { retry: true }),
      lookupIntent: (key) => this.call(() => a.lookupIntent(key), { retry: true }),
      tap: (p, opts) => this.call(() => a.tap(p, opts), { retry: false }),
      tapSequence: (points, opts) => this.call(() => a.tapSequence(points, opts), { retry: false }),
      restartApp: () => a.restartApp(),
    };
  }

  private async openUntilRecovered(lastError: string): Promise<void> {
    this.state = 'OPEN';
    breakerOpened(this.d.db, this.d.claim, { failures: this.failures, lastError }, this.d.now());
    let k = 0;
    for (;;) {
      await this.d.sleep(probeDelayMs(k++, this.random));
      if (this.d.isFenced?.()) throw new InvalidTransitionOrFenced(`run ${this.d.claim.runId}: fenced while the breaker was open`);
      if (this.d.deadlineAt !== undefined && this.d.now() > this.d.deadlineAt) {
        throw new GuardrailViolation('MAX_RUN_DURATION', 'run passed its deadline while the network was down');
      }
      try {
        await this.d.probe();
      } catch (e) {
        if (e instanceof TransientNetworkError) continue;
        throw e;
      }
      this.state = 'HALF_OPEN';
      appendLeaseEvent(this.d.db, this.d.claim, { type: 'BREAKER_HALF_OPEN', payload: {}, now: this.d.now() });
      try {
        await this.d.check();
      } catch (e) {
        if (!(e instanceof TransientNetworkError)) throw e;
        this.state = 'OPEN';
        breakerOpened(this.d.db, this.d.claim, { failures: this.failures, lastError: e.message }, this.d.now());
        continue;
      }
      this.state = 'CLOSED';
      this.failures = 0;
      breakerClosed(this.d.db, this.d.claim, this.d.now());
      return;
    }
  }
}
