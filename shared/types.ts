/**
 * RaidLedger shared contracts: zod schemas + inferred TS types.
 * Source of truth: PRD.md v1.1 §5 (engine contracts) and §8 (HTTP DTOs).
 * Names, enum members and fields are contracts — never rename them.
 * Owner: Track 1. Track 2 imports (type-only from web/).
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// §5.3 Workflow definition and node kinds
// ---------------------------------------------------------------------------

export const NodeKind = z.enum([
  'trigger', 'read_village', 'verify_army', 'train_army', 'search_match', 'condition',
  'script_condition', 'click_next', 'deploy_pattern', 'return_home', 'wall_dump',
  'delay', 'loop', 'notify',
]);
export type NodeKind = z.infer<typeof NodeKind>;

export const Point01 = z.object({ u: z.number().min(0).max(1), v: z.number().min(0).max(1) });
export type Point01 = z.infer<typeof Point01>;

export const Metric = z.enum([
  'base.gold', 'base.elixir', 'base.dark', 'base.goldPlusElixir', 'base.collectorsFull',
  'village.gold', 'village.elixir', 'village.dark', 'village.trophies',
  'village.goldStoragePct', 'village.elixirStoragePct',
  'army.percent', 'raidIndex', 'searchAttempt',
]);
export type Metric = z.infer<typeof Metric>;

export const Rule = z.object({
  metric: Metric,
  op: z.enum(['>', '>=', '<', '<=', '==']),
  value: z.number(),
});
export type Rule = z.infer<typeof Rule>;

// per-kind config (discriminated by `kind`)
export const NodeConfig = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trigger') }),
  z.object({ kind: z.literal('read_village') }),
  z.object({ kind: z.literal('verify_army'), requireSpells: z.boolean().default(true),
             waitForReadyMs: z.number().int().min(0).max(120_000).default(15_000) }),
  z.object({ kind: z.literal('train_army'), waitUntilReady: z.boolean().default(true),
             timeoutMs: z.number().int().min(1_000).max(120_000).default(15_000) }),
  z.object({ kind: z.literal('search_match') }),
  z.object({ kind: z.literal('condition'), mode: z.enum(['all', 'any']).default('all'),
             rules: z.array(Rule).max(8), requireDeadBase: z.boolean().default(false) }),
  z.object({ kind: z.literal('script_condition'), code: z.string().min(1).max(4000) }),
  z.object({ kind: z.literal('click_next') }),
  z.object({ kind: z.literal('deploy_pattern'), patternName: z.string().max(40),
             points: z.array(Point01).min(1).max(40) }),
  z.object({ kind: z.literal('return_home'), retrain: z.boolean().default(true) }),
  z.object({ kind: z.literal('wall_dump'), keepGoldAbove: z.number().int().min(0).default(1_000_000),
             maxWalls: z.number().int().min(1).max(20).default(5) }),
  z.object({ kind: z.literal('delay'), ms: z.number().int().min(0).max(3_600_000),
             jitterMs: z.number().int().min(0).max(60_000).default(0) }),
  z.object({ kind: z.literal('loop'), count: z.number().int().min(1).max(25) }),
  z.object({ kind: z.literal('notify'), title: z.string().min(1).max(120),
             message: z.string().max(500).default('') }),
]);
export type NodeConfig = z.infer<typeof NodeConfig>;
/** Config of one node kind, e.g. `NodeConfigOf<'loop'>`. */
export type NodeConfigOf<K extends NodeKind> = Extract<NodeConfig, { kind: K }>;

export const WorkflowNode = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,40}$/),
  label: z.string().min(1).max(60),
  position: z.object({ x: z.number(), y: z.number() }),   // canvas only, engine ignores
  config: NodeConfig,                                     // config.kind IS the node kind
});
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export const WorkflowEdge = z.object({
  id: z.string().min(1),
  source: z.string(), sourceHandle: z.string(),           // must be one of the kind's output handles
  target: z.string(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdge>;

export const WorkflowDef = z.object({
  nodes: z.array(WorkflowNode).min(1).max(40),
  edges: z.array(WorkflowEdge).max(80),
});
export type WorkflowDef = z.infer<typeof WorkflowDef>;

// ---------------------------------------------------------------------------
// §5.4 Guardrails
// ---------------------------------------------------------------------------

export const Guardrails = z.object({
  zeroGemSpend: z.literal(true),                  // locked ON; UI shows a lock, never a toggle
  maxRaids: z.number().int().min(1).max(25).default(10),
  minTrophyFloor: z.number().int().min(0).max(6000).default(1800),
  maxConsecutiveSkips: z.number().int().min(1).max(50).default(15),
  maxRunMinutes: z.number().int().min(1).max(240).default(60),
  requireScreenAssertion: z.literal(true),        // locked ON
  maxTapsPerSecond: z.number().int().min(1).max(10).default(5),
});
export type Guardrails = z.infer<typeof Guardrails>;

export const GuardrailRule = z.enum([
  'ZERO_GEM_SPEND_LOCK', 'MIN_TROPHY_FLOOR', 'MAX_RAID_COUNT', 'MAX_CONSECUTIVE_SKIPS',
  'MAX_RUN_DURATION', 'PRE_ACTION_SCREEN_ASSERTION', 'NAMED_TARGET_ONLY', 'TAP_RATE_LIMIT', 'FORBIDDEN_TARGET',
]);
export type GuardrailRule = z.infer<typeof GuardrailRule>;

export const GuardrailDecision = z.object({
  rule: GuardrailRule, passed: z.boolean(), detail: z.string().max(200), at: z.number().int(),
});
export type GuardrailDecision = z.infer<typeof GuardrailDecision>;

// ---------------------------------------------------------------------------
// §5.5 Graph validation result types (logic lives in shared/graph.ts)
// ---------------------------------------------------------------------------

export const GraphErrorCode = z.enum([
  'SCHEMA', 'NO_TRIGGER', 'MULTIPLE_TRIGGERS', 'TRIGGER_HAS_INPUT', 'DUPLICATE_ID', 'UNKNOWN_HANDLE',
  'HANDLE_FANOUT', 'MISSING_BRANCH', 'DANGLING_EDGE', 'UNREACHABLE', 'INVALID_CYCLE', 'LOOP_OVER_LIMIT',
  'NEXT_NOT_TO_SEARCH', 'SELF_LOOP',
]);
export type GraphErrorCode = z.infer<typeof GraphErrorCode>;

export const GraphError = z.object({
  code: GraphErrorCode,
  message: z.string(),
  nodeId: z.string().optional(),
  edgeId: z.string().optional(),
});
export type GraphError = z.infer<typeof GraphError>;

export type GraphValidation = { ok: true; def: WorkflowDef } | { ok: false; errors: GraphError[] };

// ---------------------------------------------------------------------------
// §5.6 Run context
// ---------------------------------------------------------------------------

export const RunContext = z.object({
  gemsAtStart: z.number().nullable(),           // set from the first HOME read of the run; gem-lock baseline
  village: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(), gems: z.number(),
                      trophies: z.number(), goldStoragePct: z.number(), elixirStoragePct: z.number() }).nullable(),
  army: z.object({ percent: z.number(), spellsReady: z.boolean() }).nullable(),
  base: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(),
                   collectorsFull: z.number().int().min(0).max(3), deadBase: z.boolean() }).nullable(),
  lastBattle: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(),
                         trophiesDelta: z.number(), stars: z.number().int().min(0).max(3) }).nullable(),
});
export type RunContext = z.infer<typeof RunContext>;

export const EMPTY_RUN_CONTEXT: RunContext = {
  gemsAtStart: null, village: null, army: null, base: null, lastBattle: null,
};

// ---------------------------------------------------------------------------
// §5.7 Observation (+ §6.2/§6.4/§6.5 identifiers used by the game contract)
// ---------------------------------------------------------------------------

export const ScreenId = z.enum(['HOME','ARMY','SEARCHING','MATCH_FOUND','IN_BATTLE','BATTLE_END',
  'CONNECTION_LOST','RELOAD_POPUP','GEM_CONFIRM','UNKNOWN']);
export type ScreenId = z.infer<typeof ScreenId>;

/** §6.5 ButtonId (tap targets other than the deploy FIELD). */
export const ButtonId = z.enum([
  'HOME_ATTACK', 'HOME_ARMY', 'HOME_WALL', 'ARMY_TRAIN', 'ARMY_CLOSE', 'MATCH_NEXT', 'MATCH_END',
  'BATTLE_SURRENDER', 'END_RETURN_HOME', 'POPUP_RELOAD', 'GEM_CONFIRM', 'GEM_CANCEL',
]);
export type ButtonId = z.infer<typeof ButtonId>;

/** A tap target: a named button or the deploy field. */
export const TapTarget = z.union([ButtonId, z.literal('FIELD')]);
export type TapTarget = z.infer<typeof TapTarget>;

/** §6.4 OCR RegionId. */
export const RegionId = z.enum([
  'home.gold', 'home.elixir', 'home.dark', 'home.gems', 'home.trophies',
  'army.percent',
  'match.gold', 'match.elixir', 'match.dark',
  'end.stars', 'end.gold', 'end.elixir', 'end.dark', 'end.trophies',
]);
export type RegionId = z.infer<typeof RegionId>;

export const Observation = z.object({
  screen: ScreenId,
  confidence: z.number().min(0).max(1),        // matched anchors / total anchors of the winning screen
  frameSha: z.string(),                        // sha256 of the PNG bytes
  dhash: z.string(),                           // 16 hex chars
  values: z.record(z.string(), z.number()),    // OCR results by RegionId (§6.4); only regions of that screen
  collectorsFull: z.number().int().nullable(), // MATCH_FOUND only
  spellsReady: z.boolean().nullable(),         // ARMY only
  trophySign: z.enum(['+','-']).nullable(),    // BATTLE_END only
  at: z.number().int(),
});
export type Observation = z.infer<typeof Observation>;

// ---------------------------------------------------------------------------
// §5.1 column enums
// ---------------------------------------------------------------------------

export const TriggerKind = z.enum(['MANUAL', 'SCHEDULE', 'JUDGE']);
export type TriggerKind = z.infer<typeof TriggerKind>;

export const RunStatus = z.enum(['PENDING', 'RUNNING', 'WAITING', 'PAUSED', 'COMPLETED', 'FAILED',
  'NEEDS_ATTENTION', 'ABORTED_GUARDRAIL', 'CANCELLED']);
export type RunStatus = z.infer<typeof RunStatus>;

export const WaitReason = z.enum(['DELAY', 'NETWORK']);
export type WaitReason = z.infer<typeof WaitReason>;

export const RaidStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'ABORTED']);
export type RaidStatus = z.infer<typeof RaidStatus>;

export const StepStatus = z.enum(['RUNNING', 'RETRYING', 'COMPLETED', 'FAILED', 'NEEDS_ATTENTION', 'BLOCKED']);
export type StepStatus = z.infer<typeof StepStatus>;

export const ErrorClass = z.enum(['TRANSIENT_NETWORK', 'GAME_STATE', 'GUARDRAIL', 'SANDBOX', 'UNCERTAIN', 'PERMANENT']);
export type ErrorClass = z.infer<typeof ErrorClass>;

export const IntentAction = z.enum(['BATTLE_START', 'TRAIN', 'WALL_UPGRADE']);
export type IntentAction = z.infer<typeof IntentAction>;

export const IntentStatus = z.enum(['INTENT', 'APPLIED', 'NOT_APPLIED', 'AMBIGUOUS']);
export type IntentStatus = z.infer<typeof IntentStatus>;

export const VerdictSource = z.enum(['RESPONSE', 'LEDGER', 'SCREEN']);
export type VerdictSource = z.infer<typeof VerdictSource>;

export const DeliveryStatus = z.enum(['PENDING', 'RETRYING', 'DELIVERED', 'LOCAL_ONLY', 'FAILED_PERMANENT']);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const ChaosPoint = z.enum(['BEFORE_ACTION', 'AFTER_ACTION_BEFORE_CHECKPOINT']);
export type ChaosPoint = z.infer<typeof ChaosPoint>;

export const ChaosEffect = z.enum(['KILL_WORKER', 'KILL_SERVER', 'NETWORK_DOWN_8S_THEN_KILL_WORKER', 'JUDGE_FULL']);
export type ChaosEffect = z.infer<typeof ChaosEffect>;

// ---------------------------------------------------------------------------
// §7.5 / §7.8 records stored in step rows
// ---------------------------------------------------------------------------

export const ReconcileVerdict = z.enum(['APPLIED', 'NOT_APPLIED', 'AMBIGUOUS']);
export type ReconcileVerdict = z.infer<typeof ReconcileVerdict>;

export const ReconcileRecord = z.object({
  intentKey: z.string(),
  verdict: ReconcileVerdict,
  source: z.enum(['LEDGER', 'SCREEN']),
  screen: ScreenId,
  at: z.number().int(),
});
export type ReconcileRecord = z.infer<typeof ReconcileRecord>;

export const SandboxErrorClass = z.enum(['TIMEOUT', 'OOM', 'STACK', 'THROWN', 'BAD_RETURN', 'OUTPUT_TOO_LARGE', 'SANDBOX_CRASH']);
export type SandboxErrorClass = z.infer<typeof SandboxErrorClass>;

export const SandboxResult = z.object({
  ok: z.boolean(),
  verdict: z.enum(['yes', 'no']),
  reason: z.string(),
  logs: z.array(z.string()),
  durationMs: z.number(),
  error: z.object({ class: SandboxErrorClass, message: z.string() }).optional(),
});
export type SandboxResult = z.infer<typeof SandboxResult>;

export const ScriptInput = z.object({
  base: RunContext.shape.base,
  village: RunContext.shape.village,
  army: RunContext.shape.army,
  raidIndex: z.number().int(),
  searchAttempt: z.number().int(),
  now: z.number().int(),
  seed: z.number().int(),
});
export type ScriptInput = z.infer<typeof ScriptInput>;

/** §7.2 additive per-raid counters carried by a NodeResult. */
export const RaidDelta = z.object({
  searches: z.number().int().optional(),
  skips: z.number().int().optional(),
  lootGold: z.number().int().optional(),
  lootElixir: z.number().int().optional(),
  lootDark: z.number().int().optional(),
  trophiesDelta: z.number().int().optional(),
  stars: z.number().int().optional(),
  wallsUpgraded: z.number().int().optional(),
  gemsSpent: z.number().int().optional(),
});
export type RaidDelta = z.infer<typeof RaidDelta>;

// ---------------------------------------------------------------------------
// §5.8 Event types and EngineEvent
// ---------------------------------------------------------------------------

export const EventType = z.enum([
  'RUN_CREATED', 'RUN_DEDUPLICATED', 'RUN_STARTED', 'RUN_WAITING', 'RUN_RESUMED', 'RUN_PAUSED', 'RUN_CANCELLED',
  'RUN_COMPLETED', 'RUN_FAILED', 'RUN_NEEDS_ATTENTION', 'RUN_ABORTED_GUARDRAIL',
  'LEASE_CLAIMED', 'LEASE_RECLAIMED', 'LEASE_FENCED', 'RAIDS_REUSED',
  'RAID_STARTED', 'RAID_COMPLETED',
  'STEP_STARTED', 'STEP_RECOVERING', 'STEP_REUSED', 'STEP_COMPLETED', 'STEP_RETRY_SCHEDULED', 'STEP_FAILED',
  'STEP_NEEDS_ATTENTION', 'STEP_BLOCKED',
  'SCREEN_OBSERVED', 'SCREEN_RECOVERY', 'APP_RESTARTED', 'TAP_SENT', 'BRANCH_TAKEN', 'SANDBOX_EVALUATED',
  'INTENT_RECORDED', 'INTENT_APPLIED', 'INTENT_RECONCILED', 'INTENT_REPLAYED_BY_GAME', 'RECOVERY_RESEARCH',
  'GUARDRAIL_BLOCKED', 'GUARDRAIL_ABORTED',
  'BREAKER_OPENED', 'BREAKER_HALF_OPEN', 'BREAKER_CLOSED',
  'WORKER_STARTED', 'WORKER_EXITED', 'SERVER_BOOTED', 'CHAOS_TRIGGERED', 'RECOVERY_SUMMARY', 'OPERATOR_RESOLVED',
  'WEBHOOK_QUEUED', 'WEBHOOK_DELIVERED', 'WEBHOOK_FAILED',
]);
export type EventType = z.infer<typeof EventType>;

/** §9.7 Recovery report (payload of RECOVERY_SUMMARY). */
export const RecoveryReport = z.object({
  id: z.string(), runId: z.string(), at: z.number().int(),
  trigger: z.enum(['WORKER_DIED', 'SERVER_RESTARTED', 'NETWORK_RESTORED', 'GAME_RESTARTED']),
  downtimeMs: z.number(),
  previous: z.object({ workerPid: z.number().int().nullable(), epoch: z.number().int() }),
  next: z.object({ workerPid: z.number().int(), epoch: z.number().int() }),
  serverBoot: z.number().int().nullable(),
  lastCheckpoint: z.object({ stepKey: z.string(), label: z.string(), raidIndex: z.number().int() }).nullable(),
  raidsReused: z.array(z.number().int()),
  intentsReconciled: z.array(z.object({
    intentKey: z.string(), verdict: ReconcileVerdict, source: z.enum(['LEDGER', 'SCREEN']),
  })),
  popupsHandled: z.array(ScreenId),
  tapsWhileOffline: z.number().int(),      // TAP_SENT events while the breaker was OPEN (must be 0)
  markdown: z.string(),
});
export type RecoveryReport = z.infer<typeof RecoveryReport>;

// Payloads that the UI renders (§5.8)
export const RaidsReusedPayload = z.object({ completedRaids: z.array(z.number().int()), resumingRaid: z.number().int() });
export const ScreenRecoveryPayload = z.object({
  from: ScreenId,
  action: z.enum(['TAP_RELOAD', 'TAP_CANCEL_GEM', 'TAP_CLOSE', 'TAP_END_SCOUT', 'TAP_RETURN_HOME', 'WAIT', 'RESTART_APP']),
  reason: z.string(),
});
export const IntentReconciledPayload = z.object({
  intentKey: z.string(), verdict: ReconcileVerdict, source: z.enum(['LEDGER', 'SCREEN']), screen: ScreenId,
});
export const GuardrailBlockedPayload = z.object({ rule: GuardrailRule, detail: z.string() });
export const BreakerOpenedPayload = z.object({ failures: z.number().int(), lastError: z.string() });
export const TapSentPayload = z.object({
  target: TapTarget, points: z.number().int(), intentKey: z.string().nullable(),
  accepted: z.boolean(), applied: z.boolean(), replayed: z.boolean(),
});
export const ScreenObservedPayload = z.object({ screen: ScreenId, confidence: z.number(), frameSha: z.string() });
export const GenericPayload = z.record(z.string(), z.unknown());

const eventBase = {
  id: z.number().int(),
  runId: z.string().nullable(),
  raidIndex: z.number().int().nullable(),
  nodeId: z.string().nullable(),
  workerPid: z.number().int().nullable(),
  serverPid: z.number().int().nullable(),
  epoch: z.number().int().nullable(),
  at: z.number().int(),
};

const TYPED_EVENT_TYPES = [
  'RAIDS_REUSED', 'SCREEN_RECOVERY', 'INTENT_RECONCILED', 'GUARDRAIL_BLOCKED', 'BREAKER_OPENED',
  'RECOVERY_SUMMARY', 'TAP_SENT', 'SCREEN_OBSERVED',
] as const satisfies readonly EventType[];

/** Every event type whose payload is a free-form record. */
export const GenericEventType = EventType.exclude([...TYPED_EVENT_TYPES]);
export type GenericEventType = z.infer<typeof GenericEventType>;

export const EngineEvent = z.discriminatedUnion('type', [
  z.object({ ...eventBase, type: z.literal('RAIDS_REUSED'), payload: RaidsReusedPayload }),
  z.object({ ...eventBase, type: z.literal('SCREEN_RECOVERY'), payload: ScreenRecoveryPayload }),
  z.object({ ...eventBase, type: z.literal('INTENT_RECONCILED'), payload: IntentReconciledPayload }),
  z.object({ ...eventBase, type: z.literal('GUARDRAIL_BLOCKED'), payload: GuardrailBlockedPayload }),
  z.object({ ...eventBase, type: z.literal('BREAKER_OPENED'), payload: BreakerOpenedPayload }),
  z.object({ ...eventBase, type: z.literal('RECOVERY_SUMMARY'), payload: RecoveryReport }),
  z.object({ ...eventBase, type: z.literal('TAP_SENT'), payload: TapSentPayload }),
  z.object({ ...eventBase, type: z.literal('SCREEN_OBSERVED'), payload: ScreenObservedPayload }),
  z.object({ ...eventBase, type: GenericEventType, payload: GenericPayload }),
]);
export type EngineEvent = z.infer<typeof EngineEvent>;

// ---------------------------------------------------------------------------
// §9.8 Alerts
// ---------------------------------------------------------------------------

export const AlertKind = z.enum(['RAID_COMPLETED', 'RUN_COMPLETED', 'RUN_NEEDS_ATTENTION', 'RUN_FAILED',
  'GUARDRAIL_TRIGGERED', 'RECOVERY_COMPLETED', 'CUSTOM', 'TEST']);
export type AlertKind = z.infer<typeof AlertKind>;

export const AlertInput = z.object({
  kind: AlertKind, eventId: z.number().int(), runId: z.string().nullable(), workflowName: z.string().nullable(),
  title: z.string(), description: z.string(),
  fields: z.array(z.object({ name: z.string(), value: z.string(), inline: z.boolean().optional() })),
  at: z.number().int(),
});
export type AlertInput = z.infer<typeof AlertInput>;

export const DiscordBody = z.object({
  username: z.literal('RaidLedger'),
  allowed_mentions: z.object({ parse: z.array(z.string()).max(0) }),
  embeds: z.array(z.object({
    title: z.string(), description: z.string(), color: z.number().int(),
    fields: z.array(z.object({ name: z.string(), value: z.string(), inline: z.boolean().optional() })),
    footer: z.object({ text: z.string() }),
    timestamp: z.string(),
  })),
});
export type DiscordBody = z.infer<typeof DiscordBody>;

export const WebhookDelivery = z.object({
  id: z.number().int(),
  eventId: z.number().int(),
  runId: z.string().nullable(),
  kind: AlertKind,
  payload: z.unknown(),
  status: DeliveryStatus,
  attempts: z.number().int(),
  httpStatus: z.number().int().nullable(),
  nextRetryAt: z.number().int(),
  lastError: z.string().nullable(),
  createdAt: z.number().int(),
  deliveredAt: z.number().int().nullable(),
});
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;

// ---------------------------------------------------------------------------
// §10 Templates
// ---------------------------------------------------------------------------

export const WorkflowTemplate = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  definition: WorkflowDef,
  guardrails: Guardrails,
});
export type WorkflowTemplate = z.infer<typeof WorkflowTemplate>;

// ---------------------------------------------------------------------------
// §8 HTTP DTOs
// ---------------------------------------------------------------------------

export const ApiError = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
export type ApiError = z.infer<typeof ApiError>;

// §8.1 Workflows, templates, schedules
export const WorkflowSummary = z.object({
  id: z.string(), name: z.string(), latestVersion: z.number().int(), updatedAt: z.number().int(),
});
export type WorkflowSummary = z.infer<typeof WorkflowSummary>;

export const WorkflowVersionInfo = z.object({
  version: z.number().int(), contentHash: z.string(), createdAt: z.number().int(),
});
export type WorkflowVersionInfo = z.infer<typeof WorkflowVersionInfo>;

export const WorkflowDetail = z.object({
  id: z.string(), name: z.string(), draft: WorkflowDef, guardrails: Guardrails,
  latestVersion: z.number().int(), versions: z.array(WorkflowVersionInfo),
});
export type WorkflowDetail = z.infer<typeof WorkflowDetail>;

export const ListWorkflowsResponse = z.array(WorkflowSummary);
export type ListWorkflowsResponse = z.infer<typeof ListWorkflowsResponse>;

export const CreateWorkflowRequest = z.object({ name: z.string().min(1).max(80), templateId: z.string().optional() });
export type CreateWorkflowRequest = z.infer<typeof CreateWorkflowRequest>;
export const CreateWorkflowResponse = WorkflowDetail;
export type CreateWorkflowResponse = WorkflowDetail;

export const GetWorkflowResponse = WorkflowDetail;
export type GetWorkflowResponse = WorkflowDetail;

export const ValidationResult = z.object({ ok: z.boolean(), errors: z.array(GraphError) });
export type ValidationResult = z.infer<typeof ValidationResult>;

export const UpdateWorkflowRequest = z.object({
  name: z.string().min(1).max(80).optional(), draft: WorkflowDef, guardrails: Guardrails,
});
export type UpdateWorkflowRequest = z.infer<typeof UpdateWorkflowRequest>;
export const UpdateWorkflowResponse = z.object({ workflow: WorkflowDetail, validation: ValidationResult });
export type UpdateWorkflowResponse = z.infer<typeof UpdateWorkflowResponse>;

export const ValidateWorkflowRequest = z.object({ draft: WorkflowDef, guardrails: Guardrails });
export type ValidateWorkflowRequest = z.infer<typeof ValidateWorkflowRequest>;
export const ValidateWorkflowResponse = ValidationResult;
export type ValidateWorkflowResponse = ValidationResult;

export const PublishWorkflowResponse = z.object({ version: z.number().int(), contentHash: z.string() });
export type PublishWorkflowResponse = z.infer<typeof PublishWorkflowResponse>;

export const PublishAndQueueRequest = z.object({ count: z.number().int().min(1).max(5).optional() });
export type PublishAndQueueRequest = z.infer<typeof PublishAndQueueRequest>;
export const PublishAndQueueResponse = z.object({
  version: z.number().int(), contentHash: z.string(), runIds: z.array(z.string()),
});
export type PublishAndQueueResponse = z.infer<typeof PublishAndQueueResponse>;

export const ListTemplatesResponse = z.array(WorkflowTemplate);
export type ListTemplatesResponse = z.infer<typeof ListTemplatesResponse>;

export const Schedule = z.object({
  id: z.string(), workflowId: z.string(), cronExpr: z.string(), enabled: z.boolean(),
  nextRunAt: z.number().int(), lastFiredAt: z.number().int().nullable(),
});
export type Schedule = z.infer<typeof Schedule>;

export const ListSchedulesResponse = z.array(Schedule);
export type ListSchedulesResponse = z.infer<typeof ListSchedulesResponse>;
export const CreateScheduleRequest = z.object({ workflowId: z.string(), cronExpr: z.string().min(1).max(120) });
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequest>;
export const CreateScheduleResponse = z.object({ schedule: Schedule, preview: z.array(z.number().int()) });
export type CreateScheduleResponse = z.infer<typeof CreateScheduleResponse>;
export const UpdateScheduleRequest = z.object({ enabled: z.boolean() });
export type UpdateScheduleRequest = z.infer<typeof UpdateScheduleRequest>;
export const UpdateScheduleResponse = Schedule;
export type UpdateScheduleResponse = Schedule;

// §8.2 Runs
export const CreateRunRequest = z.object({
  workflowId: z.string(), version: z.number().int().optional(),
  triggerKey: z.string().min(1).max(200).optional(), triggerKind: TriggerKind.optional(),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequest>;
export const CreateRunResponse = z.object({ runId: z.string(), deduplicated: z.boolean() });
export type CreateRunResponse = z.infer<typeof CreateRunResponse>;

export const RunSummary = z.object({
  id: z.string(), workflowId: z.string(), workflowName: z.string(), version: z.number().int(),
  contentHash: z.string(), triggerKind: TriggerKind, status: RunStatus, waitReason: WaitReason.nullable(),
  raidIndex: z.number().int(), maxRaids: z.number().int(), raidsCompleted: z.number().int(),
  recoveries: z.number().int(), duplicates: z.number().int(), gemsSpent: z.number().int(),
  createdAt: z.number().int(), startedAt: z.number().int().nullable(), completedAt: z.number().int().nullable(),
  queuePosition: z.number().int().nullable(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const ListRunsResponse = z.array(RunSummary);
export type ListRunsResponse = z.infer<typeof ListRunsResponse>;

export const StepView = z.object({
  id: z.string(), raidIndex: z.number().int(), searchAttempt: z.number().int(), nodeId: z.string(),
  nodeKind: NodeKind, label: z.string(), stepKey: z.string(), status: StepStatus,
  attempt: z.number().int(), maxAttempts: z.number().int(), branchTaken: z.string().nullable(),
  output: z.unknown(), obsBefore: Observation.nullable(), obsAfter: Observation.nullable(),
  frameBefore: z.string().nullable(), frameAfter: z.string().nullable(), sandbox: SandboxResult.nullable(),
  guardrails: z.array(GuardrailDecision), reconcile: z.array(ReconcileRecord),
  lastError: z.string().nullable(), errorClass: ErrorClass.nullable(),
  reusedCount: z.number().int(), workerPid: z.number().int().nullable(), leaseEpoch: z.number().int().nullable(),
  startedAt: z.number().int(), completedAt: z.number().int().nullable(),
});
export type StepView = z.infer<typeof StepView>;

export const RaidRow = z.object({
  raidIndex: z.number().int(), status: RaidStatus, searches: z.number().int(), skips: z.number().int(),
  lootGold: z.number().int(), lootElixir: z.number().int(), lootDark: z.number().int(),
  trophiesDelta: z.number().int(), stars: z.number().int(), wallsUpgraded: z.number().int(),
  gemsSpent: z.number().int(), recovered: z.boolean(),
  startedAt: z.number().int(), completedAt: z.number().int().nullable(),
});
export type RaidRow = z.infer<typeof RaidRow>;

export const IntentView = z.object({
  intentKey: z.string(), stepId: z.string(), raidIndex: z.number().int(), action: IntentAction,
  target: TapTarget, status: IntentStatus, verdictSource: VerdictSource.nullable(), replayed: z.boolean(),
  result: z.unknown(), createdAt: z.number().int(), resolvedAt: z.number().int().nullable(),
});
export type IntentView = z.infer<typeof IntentView>;

export const RunDetail = z.object({
  run: RunSummary.extend({
    cursorNodeId: z.string().nullable(), searchAttempt: z.number().int(), consecutiveSkips: z.number().int(),
    context: RunContext, leaseEpoch: z.number().int(), leaseOwner: z.string().nullable(),
    deadlineAt: z.number().int(), errorMessage: z.string().nullable(),
  }),
  definition: WorkflowDef, guardrails: Guardrails,
  steps: z.array(StepView), raids: z.array(RaidRow), intents: z.array(IntentView), lastEventId: z.number().int(),
});
export type RunDetail = z.infer<typeof RunDetail>;
export const GetRunResponse = RunDetail;
export type GetRunResponse = RunDetail;

export const ListRunEventsResponse = z.array(EngineEvent);
export type ListRunEventsResponse = z.infer<typeof ListRunEventsResponse>;

export const InvariantResult = z.object({
  id: z.string(), label: z.string(), pass: z.boolean(), expected: z.unknown(), actual: z.unknown(),
});
export type InvariantResult = z.infer<typeof InvariantResult>;

export const RunControlResponse = RunSummary;
export type RunControlResponse = RunSummary;

export const ResolveStepRequest = z.object({ decision: z.enum(['MARK_APPLIED', 'RETRY_SAME_KEY']) });
export type ResolveStepRequest = z.infer<typeof ResolveStepRequest>;

// §8.3 Frames, game proxy, system, chaos
export const ChaosFlag = z.object({
  id: z.number().int(), point: ChaosPoint, raidIndex: z.number().int().nullable(),
  nodeKind: NodeKind.nullable(), effect: ChaosEffect, createdAt: z.number().int(),
});
export type ChaosFlag = z.infer<typeof ChaosFlag>;

export const CreateChaosFlagRequest = z.object({
  point: ChaosPoint, raidIndex: z.number().int().min(1).max(25).optional(),
  nodeKind: NodeKind.optional(), effect: ChaosEffect,
});
export type CreateChaosFlagRequest = z.infer<typeof CreateChaosFlagRequest>;

/** The game's `GET /admin/chaos` body (§6.8), as relayed by `/api/system` and `/api/game/chaos`. */
export const GameChaosState = z.object({
  networkDownUntil: z.number().int().nullable(), frozenUntil: z.number().int().nullable(),
  lowLootRemaining: z.number().int(), gemTrapArmed: z.boolean(), battleDisconnectArmed: z.boolean(),
});
export type GameChaosState = z.infer<typeof GameChaosState>;

export const BreakerState = z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']);
export type BreakerState = z.infer<typeof BreakerState>;

export const SystemStatus = z.object({
  server: z.object({ pid: z.number().int(), bootCount: z.number().int(), bootedAt: z.number().int() }),
  guardian: z.object({ pid: z.number().int(), serverStarts: z.number().int(), gameStarts: z.number().int() }).nullable(),
  worker: z.object({
    alive: z.boolean(), pid: z.number().int().nullable(), workerId: z.string().nullable(),
    heartbeatAgoMs: z.number().nullable(), held: z.boolean(),
  }),
  breaker: z.object({ state: BreakerState, since: z.number().int() }).nullable(),
  game: z.object({ reachable: z.boolean() }),
  engineChaos: z.array(ChaosFlag),
  gameChaos: GameChaosState.nullable(),
});
export type SystemStatus = z.infer<typeof SystemStatus>;

export const JudgeRequest = z.object({ raidIndex: z.number().int().min(1).max(25).optional() });
export type JudgeRequest = z.infer<typeof JudgeRequest>;
export const JudgeResponse = z.object({ armed: z.literal(true), flagId: z.number().int() });
export type JudgeResponse = z.infer<typeof JudgeResponse>;

export const DemoResetRequest = z.object({ force: z.boolean().optional() });
export type DemoResetRequest = z.infer<typeof DemoResetRequest>;

// §8.4 Sandbox, alerts, settings
export const SandboxTestRequest = z.object({ code: z.string().min(1).max(4000), input: ScriptInput.optional() });
export type SandboxTestRequest = z.infer<typeof SandboxTestRequest>;
export const SandboxTestResponse = SandboxResult;
export type SandboxTestResponse = SandboxResult;

export const RedteamCase = z.object({
  id: z.string().regex(/^S([1-9]|1[01])$/), title: z.string(), code: z.string(), expected: z.string(),
});
export type RedteamCase = z.infer<typeof RedteamCase>;
export const ListRedteamResponse = z.array(RedteamCase);
export type ListRedteamResponse = z.infer<typeof ListRedteamResponse>;
export const RedteamRunResponse = z.object({
  id: z.string(), expected: z.string(), result: SandboxResult, pass: z.boolean(),
  workerPidBefore: z.number().int().nullable(), workerPidAfter: z.number().int().nullable(),
});
export type RedteamRunResponse = z.infer<typeof RedteamRunResponse>;

export const ListAlertsResponse = z.array(WebhookDelivery);
export type ListAlertsResponse = z.infer<typeof ListAlertsResponse>;

export const AlertSettingsResponse = z.object({ configured: z.boolean(), maskedUrl: z.string().nullable() });
export type AlertSettingsResponse = z.infer<typeof AlertSettingsResponse>;

const DISCORD_WEBHOOK_PREFIXES = ['https://discord.com/api/webhooks/', 'https://discordapp.com/api/webhooks/'] as const;
export const UpdateAlertSettingsRequest = z.object({
  webhookUrl: z.string().max(400)
    .refine((u) => DISCORD_WEBHOOK_PREFIXES.some((p) => u.startsWith(p)), 'must be a Discord webhook URL')
    .nullable(),
});
export type UpdateAlertSettingsRequest = z.infer<typeof UpdateAlertSettingsRequest>;
