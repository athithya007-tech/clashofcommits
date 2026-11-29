/**
 * Typed client for the StepLedger API (SPEC.md §7). The Studio renders only what these return.
 * Types come from shared/types.ts (type-only import: no zod in the browser bundle).
 */
import type {
  CreateRunResponse,
  ExternalWorldResponse,
  FaultMode,
  GetChaosResponse,
  GetRunResponse,
  ListRunsResponse,
  ListWorkflowsResponse,
  MockService,
  OrderInput,
  PutWorkflowResponse,
  WorkerStatusResponse,
  WorkflowDef,
} from '../../shared/types';

export type * from '../../shared/types';

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(describe(status, body));
  }
}

function describe(status: number, body: unknown): string {
  if (body && typeof body === 'object') {
    const b = body as { error?: unknown; message?: unknown; details?: unknown };
    if (Array.isArray(b.details) && b.details.length) return `${String(b.error ?? status)}: ${b.details.join('; ')}`;
    if (typeof b.message === 'string') return b.message;
    if (typeof b.error === 'string') return b.error;
  }
  return status === 0 ? 'API unreachable' : `HTTP ${status}`;
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
      signal: signal ?? null,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, null);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return json as T;
}

export const api = {
  listWorkflows: (signal?: AbortSignal) => call<ListWorkflowsResponse>('GET', '/api/workflows', undefined, signal),
  saveWorkflow: (id: string, definition: WorkflowDef) => call<PutWorkflowResponse>('PUT', `/api/workflows/${encodeURIComponent(id)}`, { definition }),

  createRun: (workflowId: string, input: OrderInput) =>
    call<CreateRunResponse>('POST', '/api/runs', { workflowId, triggerKey: input.orderId, input }),
  listRuns: (workflowId: string, signal?: AbortSignal) =>
    call<ListRunsResponse>('GET', `/api/runs?workflowId=${encodeURIComponent(workflowId)}`, undefined, signal),
  getRun: (runId: string, signal?: AbortSignal) => call<GetRunResponse>('GET', `/api/runs/${encodeURIComponent(runId)}`, undefined, signal),
  resumeRun: (runId: string) => call<{ ok: true }>('POST', `/api/runs/${encodeURIComponent(runId)}/resume`),
  markDone: (runId: string, nodeId: string) =>
    call<{ ok: true }>('POST', `/api/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(nodeId)}/mark-done`),

  workerStatus: (signal?: AbortSignal) => call<WorkerStatusResponse>('GET', '/api/worker/status', undefined, signal),
  killWorker: () => call<{ killedPid: number }>('POST', '/api/worker/kill'),
  startWorker: () => call<{ pid: number }>('POST', '/api/worker/start'),

  chaos: (signal?: AbortSignal) => call<GetChaosResponse>('GET', '/api/chaos', undefined, signal),
  setFault: (service: MockService, mode: FaultMode) => call<{ faultModes: GetChaosResponse['faultModes'] }>('POST', '/api/chaos/service', { service, mode }),
  setCrash: (nodeId: string) => call<{ crashFlags: GetChaosResponse['crashFlags'] }>('POST', '/api/chaos/crash', { nodeId }),
  clearCrash: (nodeId: string) => call<{ crashFlags: GetChaosResponse['crashFlags'] }>('DELETE', `/api/chaos/crash/${encodeURIComponent(nodeId)}`),

  externalWorld: (orderId: string | undefined, signal?: AbortSignal) =>
    call<ExternalWorldResponse>('GET', `/api/external-world${orderId ? `?orderId=${encodeURIComponent(orderId)}` : ''}`, undefined, signal),
  resetDemo: () => call<{ ok: true }>('POST', '/api/demo/reset'),
};
