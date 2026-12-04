/**
 * Typed HTTP client for RaidLedger API (PRD §8).
 * Type-only imports from shared/types.ts (zero zod bundled in api.ts).
 */
import type {
  AlertSettingsResponse,
  ApiError as ApiErrorDto,
  ChaosFlag,
  CreateChaosFlagRequest,
  CreateRunRequest,
  CreateRunResponse,
  CreateScheduleRequest,
  CreateScheduleResponse,
  CreateWorkflowRequest,
  CreateWorkflowResponse,
  DemoResetRequest,
  EngineEvent,
  GameChaosState,
  GetRunResponse,
  GetWorkflowResponse,
  InvariantResult,
  JudgeRequest,
  JudgeResponse,
  ListAlertsResponse,
  ListRedteamResponse,
  ListRunEventsResponse,
  ListRunsResponse,
  ListSchedulesResponse,
  ListTemplatesResponse,
  ListWorkflowsResponse,
  PublishAndQueueRequest,
  PublishAndQueueResponse,
  PublishWorkflowResponse,
  RecoveryReport,
  RedteamRunResponse,
  ResolveStepRequest,
  RunControlResponse,
  SandboxTestRequest,
  SandboxTestResponse,
  SystemStatus,
  UpdateAlertSettingsRequest,
  UpdateScheduleRequest,
  UpdateScheduleResponse,
  UpdateWorkflowRequest,
  UpdateWorkflowResponse,
  ValidateWorkflowRequest,
  ValidateWorkflowResponse,
} from '../../shared/types';

export type * from '../../shared/types';

export class HttpApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const defaultSignal =
    signal ?? (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined);
  const init: RequestInit = { method, signal: defaultSignal };
  if (body !== undefined || (method !== 'GET' && method !== 'HEAD')) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(path, init);
  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let json: unknown = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = text;
    }
  }

  if (!res.ok) {
    const errObj = json as Partial<ApiErrorDto> | null;
    if (errObj?.error && typeof errObj.error.code === 'string') {
      throw new HttpApiError(res.status, errObj.error.code, errObj.error.message ?? res.statusText, errObj.error.details);
    }
    throw new HttpApiError(res.status, `HTTP_${res.status}`, res.statusText || `HTTP ${res.status}`, json);
  }

  return json as T;
}

export const api = {
  // §8.1 Workflows, templates, schedules
  listWorkflows: (signal?: AbortSignal) => request<ListWorkflowsResponse>('GET', '/api/workflows', undefined, signal),
  createWorkflow: (body: CreateWorkflowRequest) => request<CreateWorkflowResponse>('POST', '/api/workflows', body),
  getWorkflow: (id: string, signal?: AbortSignal) =>
    request<GetWorkflowResponse>('GET', `/api/workflows/${encodeURIComponent(id)}`, undefined, signal),
  updateWorkflow: (id: string, body: UpdateWorkflowRequest) =>
    request<UpdateWorkflowResponse>('PUT', `/api/workflows/${encodeURIComponent(id)}`, body),
  validateWorkflow: (id: string, body: ValidateWorkflowRequest) =>
    request<ValidateWorkflowResponse>('POST', `/api/workflows/${encodeURIComponent(id)}/validate`, body),
  publishWorkflow: (id: string) =>
    request<PublishWorkflowResponse>('POST', `/api/workflows/${encodeURIComponent(id)}/publish`, {}),
  publishAndQueue: (id: string, body: PublishAndQueueRequest = {}) =>
    request<PublishAndQueueResponse>('POST', `/api/workflows/${encodeURIComponent(id)}/publish-and-queue`, body),
  listTemplates: (signal?: AbortSignal) => request<ListTemplatesResponse>('GET', '/api/templates', undefined, signal),

  listSchedules: (workflowId?: string, signal?: AbortSignal) =>
    request<ListSchedulesResponse>(
      'GET',
      workflowId ? `/api/schedules?workflowId=${encodeURIComponent(workflowId)}` : '/api/schedules',
      undefined,
      signal,
    ),
  createSchedule: (body: CreateScheduleRequest) => request<CreateScheduleResponse>('POST', '/api/schedules', body),
  updateSchedule: (id: string, body: UpdateScheduleRequest) =>
    request<UpdateScheduleResponse>('PATCH', `/api/schedules/${encodeURIComponent(id)}`, body),
  deleteSchedule: (id: string) => request<void>('DELETE', `/api/schedules/${encodeURIComponent(id)}`),

  // §8.2 Runs
  createRun: (body: CreateRunRequest) => request<CreateRunResponse>('POST', '/api/runs', body),
  listRuns: (workflowId?: string, signal?: AbortSignal) =>
    request<ListRunsResponse>(
      'GET',
      workflowId ? `/api/runs?workflowId=${encodeURIComponent(workflowId)}` : '/api/runs',
      undefined,
      signal,
    ),
  getRun: (id: string, signal?: AbortSignal) =>
    request<GetRunResponse>('GET', `/api/runs/${encodeURIComponent(id)}`, undefined, signal),
  listRunEvents: (id: string, after = 0, limit = 500, signal?: AbortSignal) =>
    request<ListRunEventsResponse>(
      'GET',
      `/api/runs/${encodeURIComponent(id)}/events?after=${after}&limit=${limit}`,
      undefined,
      signal,
    ),
  getRunInvariants: (id: string, signal?: AbortSignal) =>
    request<InvariantResult[]>('GET', `/api/runs/${encodeURIComponent(id)}/invariants`, undefined, signal),
  getRunReports: (id: string, signal?: AbortSignal) =>
    request<RecoveryReport[]>('GET', `/api/runs/${encodeURIComponent(id)}/reports`, undefined, signal),
  exportRunUrl: (id: string) => `/api/runs/${encodeURIComponent(id)}/export`,
  pauseRun: (id: string) => request<RunControlResponse>('POST', `/api/runs/${encodeURIComponent(id)}/pause`, {}),
  resumeRun: (id: string) => request<RunControlResponse>('POST', `/api/runs/${encodeURIComponent(id)}/resume`, {}),
  cancelRun: (id: string) => request<RunControlResponse>('POST', `/api/runs/${encodeURIComponent(id)}/cancel`, {}),
  resolveStep: (runId: string, stepId: string, body: ResolveStepRequest) =>
    request<RunControlResponse>(
      'POST',
      `/api/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/resolve`,
      body,
    ),

  // §8.3 Frames, game proxy, system, chaos
  frameUrl: (sha: string) => `/api/frames/${encodeURIComponent(sha)}`,
  gameScreenUrl: (ts: number) => `/api/game/screen.png?t=${ts}`,
  getSystem: (signal?: AbortSignal) => request<SystemStatus>('GET', '/api/system', undefined, signal),
  killWorker: () => request<{ ok: boolean; pid?: number }>('POST', '/api/worker/kill', {}),
  startWorker: () => request<{ ok: boolean; pid?: number }>('POST', '/api/worker/start', {}),
  stopWorker: () => request<{ ok: boolean }>('POST', '/api/worker/stop', {}),
  killServer: () => request<{ pid: number }>('POST', '/api/server/kill', {}),
  listChaosFlags: (signal?: AbortSignal) => request<ChaosFlag[]>('GET', '/api/chaos/flags', undefined, signal),
  createChaosFlag: (body: CreateChaosFlagRequest) => request<ChaosFlag>('POST', '/api/chaos/flags', body),
  deleteChaosFlag: (id: number) => request<void>('DELETE', `/api/chaos/flags/${id}`),
  armJudge: (body: JudgeRequest = {}) => request<JudgeResponse>('POST', '/api/judge', body),
  resetDemo: (body: DemoResetRequest = {}) => request<{ ok: true }>('POST', '/api/demo/reset', body),
  getGameEvidence: (signal?: AbortSignal) => request<unknown>('GET', '/api/game/evidence', undefined, signal),
  getGameChaos: (signal?: AbortSignal) => request<GameChaosState>('GET', '/api/game/chaos', undefined, signal),
  setGameChaos: (body: { fault: string; durationMs?: number; count?: number }) =>
    request<GameChaosState>('POST', '/api/game/chaos', body),
  restartGameApp: () => request<{ ok: true }>('POST', '/api/game/restart-app', {}),
  resetGame: (body: { seed?: number } = {}) => request<{ ok: true }>('POST', '/api/game/reset', body),

  // §8.4 Sandbox, alerts, settings
  testSandbox: (body: SandboxTestRequest) => request<SandboxTestResponse>('POST', '/api/sandbox/test', body),
  listRedteam: (signal?: AbortSignal) => request<ListRedteamResponse>('GET', '/api/sandbox/redteam', undefined, signal),
  runRedteam: (id: string) => request<RedteamRunResponse>('POST', `/api/sandbox/redteam/${encodeURIComponent(id)}`, {}),
  listAlerts: (signal?: AbortSignal) => request<ListAlertsResponse>('GET', '/api/alerts', undefined, signal),
  sendTestAlert: () => request<{ ok: true }>('POST', '/api/alerts/test', {}),
  requeueLocalAlerts: () => request<{ ok: true; requeued?: number }>('POST', '/api/alerts/requeue-local', {}),
  getAlertSettings: (signal?: AbortSignal) =>
    request<AlertSettingsResponse>('GET', '/api/settings/alerts', undefined, signal),
  updateAlertSettings: (body: UpdateAlertSettingsRequest) =>
    request<AlertSettingsResponse>('PUT', '/api/settings/alerts', body),
};

export type { EngineEvent };
