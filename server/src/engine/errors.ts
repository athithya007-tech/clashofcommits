/**
 * Engine error taxonomy (PRD.md v1.1 §7.11). Handlers and the ActionExecutor throw these; the walker maps
 * each to its step/run outcome. Anything else is treated as PERMANENT (a bug).
 */
import type { GuardrailRule } from '../../../shared/types';

/** A guardrail check failed (§7.4): step BLOCKED, run ABORTED_GUARDRAIL, alert. */
export class GuardrailViolation extends Error {
  override readonly name = 'GuardrailViolation';
  constructor(readonly rule: GuardrailRule, readonly detail: string) {
    super(`${rule}: ${detail}`);
  }
}

/** FSM exhausted, waitFor timeout, unexpected screen (§7.11 GAME_STATE): retry with backoff, then NEEDS_ATTENTION. */
export class GameStateError extends Error {
  override readonly name = 'GameStateError';
}

/** ECONNREFUSED / ECONNRESET / fetch failure / timeout / HTTP 503 (§7.7). */
export class TransientNetworkError extends Error {
  override readonly name = 'TransientNetworkError';
}

/**
 * The circuit breaker (§7.7) interrupted the step: a tap failed on the network, or the breaker opened and has
 * closed again. The walker re-runs the step from the top (its ensure() handles the reconnect popup) without
 * spending an attempt.
 */
export class NetworkInterrupted extends Error {
  override readonly name = 'NetworkInterrupted';
}

/** Reconcile verdict AMBIGUOUS (§7.5): step + run NEEDS_ATTENTION, a human decides. */
export class Uncertain extends Error {
  override readonly name = 'Uncertain';
}

/** BATTLE_START not applied and the base is lost (§7.5): the walker jumps back to search_match with search+1. */
export class ResearchNeeded extends Error {
  override readonly name = 'ResearchNeeded';
}

/** A non-retryable error (bug, 4xx). */
export class PermanentError extends Error {
  override readonly name = 'PermanentError';
}
