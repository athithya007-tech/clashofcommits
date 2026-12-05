/**
 * Loop-aware graph walker (PRD.md v1.1 §7.2) with the cursor rules of §7.3 and the step error handling of §7.11.
 *
 * The walker owns the durable cursor (cursor_node_id, raid_index, search_attempt, consecutive_skips, context_json).
 * Every step is: startStep (tx) → handler (async, may touch the game through Exec) → commitStep (ONE tx that
 * checkpoints the step AND advances the cursor). A crash anywhere leaves the cursor on the unfinished step, so the
 * next claim resumes exactly there; a COMPLETED step found at the cursor is reused, never re-executed.
 */
import { nextNode } from '../../../shared/graph';
import { noteExpectedError } from '../../../shared/errors';
import type {
  GuardrailDecision,
  Guardrails,
  NodeKind,
  Observation,
  RaidDelta,
  ReconcileRecord,
  RunContext,
  SandboxResult,
  WorkflowDef,
  WorkflowNode,
} from '../../../shared/types';
import type { DB } from '../db';
import {
  InvalidTransitionOrFenced,
  abortGuardrail,
  appendLeaseEvent,
  commitStep,
  completeRun,
  completedRaids,
  failStep,
  getRun,
  getStep,
  markRunning,
  markStepNeedsAttention,
  markStepReused,
  moveCursor,
  pauseRequested,
  pauseRun,
  scheduleStepRetry,
  startStep,
  type AlertSpec,
  type Claim,
  type RunRow,
  type StepFacts,
  type StepRow,
} from '../repo';
import { GameStateError, GuardrailViolation, NetworkInterrupted, ResearchNeeded, TransientNetworkError, Uncertain } from './errors';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The in-memory cursor (mirrors the durable columns of workflow_runs). */
export interface Cursor {
  nodeId: string | null;
  raid: number;
  search: number;
  skips: number;
  ctx: RunContext;
}

/** §7.2 NodeResult (+ `skipsInc` from click_next and `alerts` for the outbox). */
export interface NodeResult {
  branch: string;
  output: unknown;
  ctxPatch?: Partial<RunContext>;
  obsBefore?: Observation;
  obsAfter?: Observation;
  frameBefore?: string;
  frameAfter?: string;
  sandbox?: SandboxResult;
  guardrails: GuardrailDecision[];
  reconcile?: ReconcileRecord[];
  raidDelta?: RaidDelta;
  wait?: { untilMs: number; reason: 'DELAY' };
  skipsInc?: number;
  alerts?: AlertSpec[];
}

/** Anything a handler's exec gathered while the step ran (guardrail decisions, reconcile records). */
export interface FactSource {
  facts(): StepFacts;
}

export interface HandlerInput<E extends FactSource> {
  exec: E;
  ctx: RunContext;
  node: WorkflowNode;
  step: StepRow;
  cur: Cursor;
  g: Guardrails;
  claim: Claim;
  run: RunRow;
  now: number;
}

export type NodeHandler<E extends FactSource> = (x: HandlerInput<E>) => Promise<NodeResult>;

export interface WalkerDeps<E extends FactSource> {
  db: DB;
  handlers: Partial<Record<NodeKind, NodeHandler<E>>>;
  /** One Exec per step (A-05 ActionExecutor in production). */
  makeExec(x: { claim: Claim; run: RunRow; node: WorkflowNode; step: StepRow; cur: Cursor; g: Guardrails }): E;
  /** Set by the heartbeat when a newer epoch exists (§7.1). */
  isFenced(): boolean;
  now(): number;
  /** [0,1) for retry jitter; defaults to Math.random. */
  random?(): number;
}

export type WalkOutcome =
  | 'COMPLETED'
  | 'FENCED'
  | 'PAUSED'
  | 'WAITING'
  | 'ABORTED_GUARDRAIL'
  | 'RETRY_SCHEDULED'
  | 'NEEDS_ATTENTION'
  | 'FAILED';

// ---------------------------------------------------------------------------
// §7.3 resolveNext
// ---------------------------------------------------------------------------

/** ctx merged with ctxPatch; gemsAtStart is set from the first commit that has a village, then never changes. */
function mergeContext(ctx: RunContext, patch: Partial<RunContext> | undefined): RunContext {
  const merged: RunContext = { ...ctx, ...(patch ?? {}), gemsAtStart: ctx.gemsAtStart };
  if (merged.gemsAtStart === null && merged.village) merged.gemsAtStart = merged.village.gems;
  return merged;
}

export function resolveNext(
  def: WorkflowDef,
  node: WorkflowNode,
  branch: string,
  cur: Cursor,
  r: Pick<NodeResult, 'ctxPatch' | 'skipsInc'>,
): Cursor & { completedRaid?: number } {
  const next: Cursor & { completedRaid?: number } = {
    nodeId: nextNode(def, node.id, branch),
    raid: cur.raid,
    search: cur.search,
    skips: cur.skips,
    ctx: mergeContext(cur.ctx, r.ctxPatch),
  };
  const kind = node.config.kind;
  if (kind === 'click_next') {
    next.search = cur.search + 1;
    next.skips = cur.skips + (r.skipsInc ?? 1);
  } else if (kind === 'loop' && branch === 'loop') {
    next.completedRaid = cur.raid;
    next.raid = cur.raid + 1;
    next.search = 0;
    next.skips = 0;
  } else if (kind === 'loop' && branch === 'done') {
    next.completedRaid = cur.raid;
  }
  return next;
}

/** The search_match node a RECOVERY_RESEARCH jumps back to. */
function researchNodeId(def: WorkflowDef): string {
  const n = def.nodes.find((x) => x.config.kind === 'search_match');
  if (!n) throw new GameStateError('no search_match node to re-search from');
  return n.id;
}

/** §7.11 GAME_STATE backoff: min(1000·2^(attempt−1), 8000) · jitter(0.8–1.2). */
function retryDelayMs(attempt: number, random: () => number): number {
  const base = Math.min(1000 * 2 ** Math.max(0, attempt - 1), 8000);
  return Math.round(base * (0.8 + 0.4 * random()));
}

// ---------------------------------------------------------------------------
// §7.2 processClaimedRun
// ---------------------------------------------------------------------------

export async function processClaimedRun<E extends FactSource>(deps: WalkerDeps<E>, claim: Claim): Promise<WalkOutcome> {
  try {
    return await walk(deps, claim);
  } catch (e) {
    if (e instanceof InvalidTransitionOrFenced) return 'FENCED';
    throw e;
  }
}

async function walk<E extends FactSource>(deps: WalkerDeps<E>, claim: Claim): Promise<WalkOutcome> {
  const { db } = deps;
  const random = deps.random ?? Math.random;
  const first = getRun(db, claim.runId);
  if (!first) throw new Error(`run ${claim.runId} not found`);
  if (deps.isFenced()) return 'FENCED';
  const def = JSON.parse(first.definition_snapshot) as WorkflowDef;
  const g = JSON.parse(first.guardrails_snapshot) as Guardrails;

  if (claim.reclaimed) {
    const done = completedRaids(db, claim.runId);
    if (done.length) {
      appendLeaseEvent(db, claim, {
        type: 'RAIDS_REUSED', raidIndex: first.raid_index,
        payload: { completedRaids: done, resumingRaid: first.raid_index }, now: deps.now(),
      });
    }
  }
  // A run woken from a durable delay re-enters its delay step normally (not a crash recovery).
  const wokeFromDelay = first.status === 'WAITING' && first.wait_reason === 'DELAY';
  const run = markRunning(db, claim, deps.now());

  let cur: Cursor = {
    nodeId: run.cursor_node_id,
    raid: run.raid_index,
    search: run.search_attempt,
    skips: run.consecutive_skips,
    ctx: JSON.parse(run.context_json) as RunContext,
  };
  let firstStep = true;
  let rerun = false;   // the previous pass was interrupted by the network (§7.7): same step, same attempt

  while (cur.nodeId) {
    if (deps.isFenced()) return 'FENCED';
    if (pauseRequested(db, claim.runId)) {
      pauseRun(db, claim, deps.now());
      return 'PAUSED';
    }
    if (deps.now() > run.deadline_at) {
      abortGuardrail(db, claim, { rule: 'MAX_RUN_DURATION', detail: `run passed its ${g.maxRunMinutes} min deadline` }, deps.now());
      return 'ABORTED_GUARDRAIL';
    }
    if (cur.raid > g.maxRaids) {
      abortGuardrail(db, claim, { rule: 'MAX_RAID_COUNT', detail: `raid ${cur.raid} > maxRaids ${g.maxRaids}` }, deps.now());
      return 'ABORTED_GUARDRAIL';
    }

    const nodeId: string = cur.nodeId;
    const node = def.nodes.find((n) => n.id === nodeId);
    if (!node) throw new Error(`run ${claim.runId}: cursor node "${nodeId}" is not in the definition`);

    const existing = getStep(db, claim.runId, cur.raid, cur.search, node.id);
    if (existing?.status === 'COMPLETED') {
      // checkpoint memoization: the context patch was persisted by that step's commit
      markStepReused(db, claim, existing.id, deps.now());
      const reused = resolveNext(def, node, existing.branch_taken ?? 'out', cur, {});
      cur = { nodeId: reused.nodeId, raid: reused.raid, search: reused.search, skips: reused.skips, ctx: cur.ctx };
      firstStep = false;
      continue;
    }

    const recovering = existing !== undefined && !(firstStep && wokeFromDelay) && !rerun;
    firstStep = false;
    const step = startStep(db, claim, {
      node: { id: node.id, kind: node.config.kind, label: node.label },
      raidIndex: cur.raid,
      searchAttempt: cur.search,
      recovering,
      sameAttempt: rerun,
    }, deps.now());
    rerun = false;
    const exec = deps.makeExec({ claim, run, node, step, cur, g });

    try {
      const handler = deps.handlers[node.config.kind];
      if (!handler) throw new Error(`no handler for node kind "${node.config.kind}"`);
      const r = await handler({ exec, ctx: cur.ctx, node, step, cur, g, claim, run, now: deps.now() });
      const facts = exec.facts();
      const result = {
        ...r,
        guardrails: [...(facts.guardrails ?? []), ...r.guardrails],
        reconcile: r.reconcile ?? (facts.reconcile?.length ? facts.reconcile : undefined),
      };
      if (r.wait) {
        commitStep(db, claim, step, result, {
          nodeId: cur.nodeId, raidIndex: cur.raid, searchAttempt: cur.search, consecutiveSkips: cur.skips, context: cur.ctx,
        }, deps.now());
        return 'WAITING';
      }
      const next = resolveNext(def, node, r.branch, cur, r);
      commitStep(db, claim, step, result, {
        nodeId: next.nodeId, raidIndex: next.raid, searchAttempt: next.search, consecutiveSkips: next.skips,
        context: next.ctx, ...(next.completedRaid !== undefined ? { completedRaid: next.completedRaid } : {}),
      }, deps.now());
      cur = { nodeId: next.nodeId, raid: next.raid, search: next.search, skips: next.skips, ctx: next.ctx };
    } catch (e) {
      if (e instanceof InvalidTransitionOrFenced) return 'FENCED';
      const facts = safeFacts(exec);
      if (e instanceof NetworkInterrupted) {
        // the breaker already waited out the outage; the attempt budget is frozen (§7.7)
        rerun = true;
        continue;
      }
      if (e instanceof ResearchNeeded) {
        cur = { ...cur, nodeId: researchNodeId(def), search: cur.search + 1 };
        moveCursor(db, claim, { nodeId: cur.nodeId, raidIndex: cur.raid, searchAttempt: cur.search, consecutiveSkips: cur.skips },
          'RECOVERY_RESEARCH', { fromStepKey: step.step_key, reason: e.message }, deps.now());
        continue;
      }
      return handleStepError(deps, claim, step, e, facts, random);
    }
  }

  completeRun(db, claim, deps.now());
  return 'COMPLETED';
}

function safeFacts(exec: FactSource): StepFacts {
  try {
    return exec.facts();
  } catch (err) {
    noteExpectedError('walker:safe-facts', err);
    return {};
  }
}

/** §7.11 (except ResearchNeeded, which the loop handles). */
function handleStepError<E extends FactSource>(
  deps: WalkerDeps<E>,
  claim: Claim,
  step: StepRow,
  e: unknown,
  facts: StepFacts,
  random: () => number,
): WalkOutcome {
  const { db } = deps;
  const now = deps.now();
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof GuardrailViolation) {
    abortGuardrail(db, claim, { rule: e.rule, detail: e.detail, stepId: step.id, ...facts }, now);
    return 'ABORTED_GUARDRAIL';
  }
  if (e instanceof Uncertain) {
    markStepNeedsAttention(db, claim, step.id, { error: message, errorClass: 'UNCERTAIN', ...facts }, now);
    return 'NEEDS_ATTENTION';
  }
  if (e instanceof GameStateError || e instanceof TransientNetworkError) {
    // With the breaker in place (A-09) a TransientNetworkError only gets here from an unwrapped adapter call.
    const errorClass = e instanceof GameStateError ? 'GAME_STATE' : 'TRANSIENT_NETWORK';
    if (step.attempt < step.max_attempts) {
      scheduleStepRetry(db, claim, step.id, { error: message, errorClass, delayMs: retryDelayMs(step.attempt, random), ...facts }, now);
      return 'RETRY_SCHEDULED';
    }
    markStepNeedsAttention(db, claim, step.id, { error: `${message} (after ${step.attempt} attempts)`, errorClass, ...facts }, now);
    return 'NEEDS_ATTENTION';
  }
  failStep(db, claim, step.id, { error: message, errorClass: 'PERMANENT', ...facts }, now);
  return 'FAILED';
}
