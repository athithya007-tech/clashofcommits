import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, HttpApiError } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('web/src/api client', () => {
  it('sends JSON Content-Type on mutating requests and attaches a default timeout signal', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.listWorkflows();
    const [getUrl, getInit] = fetchMock.mock.calls[0]!;
    expect(getUrl).toBe('/api/workflows');
    expect(getInit?.method).toBe('GET');
    expect(getInit?.headers).toBeUndefined();
    expect(getInit?.signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ runId: 'run_1', deduplicated: false }), { status: 201 }),
    );
    await api.createRun({ workflowId: 'wf_1' });
    const [postUrl, postInit] = fetchMock.mock.calls[1]!;
    expect(postUrl).toBe('/api/runs');
    expect(postInit?.method).toBe('POST');
    expect(postInit?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(postInit?.body).toBe(JSON.stringify({ workflowId: 'wf_1' }));
    expect(postInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it('handles 204 No Content cleanly and parses structured vs plain error responses into HttpApiError', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.deleteSchedule('sched_1')).resolves.toBeUndefined();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: 'INVALID_GRAPH', message: 'bad graph', details: [{ code: 'MISSING_TRIGGER' }] } }),
        { status: 400 },
      ),
    );
    await expect(api.publishWorkflow('wf_1')).rejects.toMatchObject({
      name: 'HttpApiError',
      status: 400,
      code: 'INVALID_GRAPH',
      message: 'bad graph',
      details: [{ code: 'MISSING_TRIGGER' }],
    });

    fetchMock.mockResolvedValueOnce(new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }));
    await expect(api.getSystem()).rejects.toBeInstanceOf(HttpApiError);
  });
});
