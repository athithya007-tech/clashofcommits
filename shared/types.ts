/**
 * Shared zod schemas + TS types for StepLedger.
 * Mirrors SPEC.md §4 (schema enums), §5 (statuses) and §7 (API contracts).
 * These names are contracts — do not rename.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums (§4.1, §4.2, §5)
// ---------------------------------------------------------------------------

export const StepType = z.enum(['receive_order', 'generate_qr', 'send_email', 'update_sheet']);
export type StepType = z.infer<typeof StepType>;
export const STEP_TYPES = StepType.options;

export const StepStatus = z.enum(['PENDING', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED', 'NEEDS_ATTENTION']);
export type StepStatus = z.infer<typeof StepStatus>;

export const RunStatus = z.enum(['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'NEEDS_ATTENTION']);
export type RunStatus = z.infer<typeof RunStatus>;

export const ErrorClass = z.enum(['RETRYABLE', 'PERMANENT', 'UNCERTAIN']);
export type ErrorClass = z.infer<typeof ErrorClass>;

export const EventType = z.enum([
  'RUN_CREATED',
  'RUN_DEDUPLICATED',
  'LEASE_CLAIMED',
  'LEASE_RECLAIMED',
  'LEASE_FENCED',
  'STEP_REUSED',
  'STEP_STARTED',
  'STEP_RECOVERING',
  'STEP_DEDUPED',
  'STEP_COMPLETED',
  'STEP_RETRY_SCHEDULED',
  'STEP_FAILED',
  'STEP_OUTCOME_UNKNOWN',
  'RUN_COMPLETED',
  'RUN_FAILED',
  'RUN_NEEDS_ATTENTION',
  'OPERATOR_RESUME',
  'OPERATOR_MARK_DONE',
  'WORKER_STARTED',
  'CHAOS_CRASH_TRIGGERED',
]);
export type EventType = z.infer<typeof EventType>;

export const CrashPoint = z.enum(['AFTER_EFFECT_BEFORE_CHECKPOINT']);
export type CrashPoint = z.infer<typeof CrashPoint>;

export const MockService = z.enum(['tickets', 'email', 'sheet']);
export type MockService = z.infer<typeof MockService>;

export const FaultMode = z.enum(['HEALTHY', 'OUTAGE_503', 'PERMANENT_400', 'SLOW_TIMEOUT']);
export type FaultMode = z.infer<typeof FaultMode>;

export const MockOutcome = z.enum(['CREATED', 'REPLAYED', 'REJECTED_503', 'REJECTED_400', 'CONFLICT_409', 'SLOW_TIMEOUT']);
export type MockOutcome = z.infer<typeof MockOutcome>;

export const Provenance = z.enum(['FIRST_RUN', 'REUSED_FROM_CHECKPOINT', 'RETRIED', 'DEDUPED_BY_PROVIDER']);
export type Provenance = z.infer<typeof Provenance>;

// ---------------------------------------------------------------------------
// Workflow definition (definition_json, §4.1)
// ---------------------------------------------------------------------------

export const NodeConfig = z.object({
  maxAttempts: z.number().int().min(1).max(20),
  backoffMs: z.number().int().min(0).max(60_000),
  providerIdempotent: z.boolean(),
});
export type NodeConfig = z.infer<typeof NodeConfig>;

export const WorkflowNode = z.object({
  id: z.string().min(1),
  type: StepType,
  label: z.string().min(1),
  config: NodeConfig,
});
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export const WorkflowEdge = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdge>;

export const WorkflowDef = z.object({
  nodes: z.array(WorkflowNode),
  edges: z.array(WorkflowEdge),
});
export type WorkflowDef = z.infer<typeof WorkflowDef>;

export const Workflow = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number().int(),
  definition: WorkflowDef,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Workflow = z.infer<typeof Workflow>;

// ---------------------------------------------------------------------------
// Run input (receive_order validates this, §6.6)
// ---------------------------------------------------------------------------

export const OrderInput = z.object({
  orderId: z.string().min(1),
  buyerEmail: z.email(),
  eventName: z.string().min(1),
});
export type OrderInput = z.infer<typeof OrderInput>;

// ---------------------------------------------------------------------------
// Read models (§7)
// ---------------------------------------------------------------------------

export const StepView = z.object({
  nodeId: z.string(),
  label: z.string(),
  stepType: StepType,
  status: StepStatus,
  attempt: z.number().int(),
  maxAttempts: z.number().int(),
  idempotencyKey: z.string(),
  providerIdempotent: z.boolean(),
  reusedCount: z.number().int(),
  dedupedOnRetry: z.boolean(),
  lastError: z.string().nullable(),
  errorClass: ErrorClass.nullable(),
  outputSummary: z.string().nullable(),
  provenance: z.array(Provenance),
});
export type StepView = z.infer<typeof StepView>;

export const RunView = z.object({
  id: z.string(),
  workflowId: z.string(),
  workflowVersion: z.number().int(),
  triggerKey: z.string(),
  input: z.record(z.string(), z.unknown()), // raw trigger payload; receive_order validates it as OrderInput
  status: RunStatus,
  nextWakeAt: z.number().int(),
  lastWorkerId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  completedAt: z.number().int().nullable(),
});
export type RunView = z.infer<typeof RunView>;

export const RunSummary = z.object({
  id: z.string(),
  status: RunStatus,
  triggerKey: z.string(),
  createdAt: z.number().int(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const ExecutionEvent = z.object({
  id: z.number().int(),
  runId: z.string(),
  nodeId: z.string().nullable(),
  eventType: EventType,
  attempt: z.number().int().nullable(),
  workerId: z.string().nullable(),
  workerPid: z.number().int().nullable(),
  leaseEpoch: z.number().int().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.number().int(),
});
export type ExecutionEvent = z.infer<typeof ExecutionEvent>;

export const LeaseView = z.object({
  owner: z.string().nullable(),
  epoch: z.number().int(),
  expiresAt: z.number().int().nullable(),
});
export type LeaseView = z.infer<typeof LeaseView>;

export const CrashFlag = z.object({
  nodeId: z.string(),
  point: CrashPoint,
});
export type CrashFlag = z.infer<typeof CrashFlag>;

export const FaultModes = z.object({
  tickets: FaultMode,
  email: FaultMode,
  sheet: FaultMode,
});
export type FaultModes = z.infer<typeof FaultModes>;

export const MockRequestLog = z.object({
  seq: z.number().int(),
  service: MockService,
  orderId: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  outcome: MockOutcome,
  createdAt: z.number().int(),
});
export type MockRequestLog = z.infer<typeof MockRequestLog>;

// ---------------------------------------------------------------------------
// API DTOs (§7)
// ---------------------------------------------------------------------------

// GET /api/workflows
export const ListWorkflowsResponse = z.object({ workflows: z.array(Workflow) });
export type ListWorkflowsResponse = z.infer<typeof ListWorkflowsResponse>;

// GET /api/workflows/:id
export const GetWorkflowResponse = z.object({ workflow: Workflow });
export type GetWorkflowResponse = z.infer<typeof GetWorkflowResponse>;

// PUT /api/workflows/:id
export const PutWorkflowRequest = z.object({
  name: z.string().min(1).optional(),
  definition: WorkflowDef,
});
export type PutWorkflowRequest = z.infer<typeof PutWorkflowRequest>;
export const PutWorkflowResponse = GetWorkflowResponse;
export type PutWorkflowResponse = GetWorkflowResponse;

export const InvalidDefinitionError = z.object({
  error: z.literal('INVALID_DEFINITION'),
  details: z.array(z.string()),
});
export type InvalidDefinitionError = z.infer<typeof InvalidDefinitionError>;

// POST /api/runs
export const CreateRunRequest = z.object({
  workflowId: z.string().min(1),
  triggerKey: z.string().min(1),
  input: OrderInput,
});
export type CreateRunRequest = z.infer<typeof CreateRunRequest>;
export const CreateRunResponse = z.object({
  runId: z.string(),
  deduplicated: z.boolean(),
});
export type CreateRunResponse = z.infer<typeof CreateRunResponse>;

// GET /api/runs?workflowId=
export const ListRunsQuery = z.object({ workflowId: z.string().optional() });
export type ListRunsQuery = z.infer<typeof ListRunsQuery>;
export const ListRunsResponse = z.object({ runs: z.array(RunSummary) });
export type ListRunsResponse = z.infer<typeof ListRunsResponse>;

// GET /api/runs/:id?afterEventId=<n>
export const GetRunQuery = z.object({ afterEventId: z.coerce.number().int().min(0).optional() });
export type GetRunQuery = z.infer<typeof GetRunQuery>;
export const GetRunResponse = z.object({
  run: RunView,
  steps: z.array(StepView),
  events: z.array(ExecutionEvent),
  lease: LeaseView,
});
export type GetRunResponse = z.infer<typeof GetRunResponse>;

// POST /api/runs/:id/resume, POST /api/runs/:id/steps/:nodeId/mark-done, POST /api/demo/reset
export const OkResponse = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponse>;

// GET /api/worker/status
export const WorkerStatusResponse = z.object({
  alive: z.boolean(),
  pid: z.number().int().nullable(),
  workerId: z.string().nullable(),
  heartbeatAgoMs: z.number().int().nullable(),
});
export type WorkerStatusResponse = z.infer<typeof WorkerStatusResponse>;

// POST /api/worker/kill
export const KillWorkerResponse = z.object({ killedPid: z.number().int() });
export type KillWorkerResponse = z.infer<typeof KillWorkerResponse>;
export const NotRunningError = z.object({ error: z.literal('NOT_RUNNING') });
export type NotRunningError = z.infer<typeof NotRunningError>;

// POST /api/worker/start
export const StartWorkerResponse = z.object({ pid: z.number().int() });
export type StartWorkerResponse = z.infer<typeof StartWorkerResponse>;
export const AlreadyRunningError = z.object({ error: z.literal('ALREADY_RUNNING') });
export type AlreadyRunningError = z.infer<typeof AlreadyRunningError>;

// GET /api/chaos
export const GetChaosResponse = z.object({
  faultModes: FaultModes,
  crashFlags: z.array(CrashFlag),
});
export type GetChaosResponse = z.infer<typeof GetChaosResponse>;

// POST /api/chaos/service
export const SetServiceFaultRequest = z.object({ service: MockService, mode: FaultMode });
export type SetServiceFaultRequest = z.infer<typeof SetServiceFaultRequest>;
export const SetServiceFaultResponse = z.object({ faultModes: FaultModes });
export type SetServiceFaultResponse = z.infer<typeof SetServiceFaultResponse>;

// POST /api/chaos/crash
export const SetCrashFlagRequest = z.object({ nodeId: z.string().min(1) });
export type SetCrashFlagRequest = z.infer<typeof SetCrashFlagRequest>;
export const SetCrashFlagResponse = z.object({ crashFlags: z.array(CrashFlag) });
export type SetCrashFlagResponse = z.infer<typeof SetCrashFlagResponse>;

// GET /api/external-world?orderId=   (proxied to mock GET /evidence)
export const ExternalWorldQuery = z.object({ orderId: z.string().optional() });
export type ExternalWorldQuery = z.infer<typeof ExternalWorldQuery>;
export const ExternalWorldResponse = z.object({
  tickets: z.number().int(),
  emails: z.number().int(),
  sheetRows: z.number().int(),
  requests: z.object({
    created: z.number().int(),
    replayed: z.number().int(),
    rejected: z.number().int(),
  }),
  duplicatesBlocked: z.number().int(),
  ticketIds: z.array(z.string()).optional(),
  recent: z.array(MockRequestLog).optional(),
});
export type ExternalWorldResponse = z.infer<typeof ExternalWorldResponse>;
