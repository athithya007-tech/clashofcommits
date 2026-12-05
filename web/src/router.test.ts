import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKFLOW_ID, hrefFor, parse } from './router';

describe('web/src/router parse and hrefFor', () => {
  it('parses every Studio route cleanly and falls back to root on unknown paths', () => {
    expect(parse('/')).toEqual({ name: 'root' });
    expect(parse('/build')).toEqual({ name: 'build', workflowId: DEFAULT_WORKFLOW_ID });
    expect(parse('/build/wf_custom%201')).toEqual({ name: 'build', workflowId: 'wf_custom 1' });
    expect(parse('/runs')).toEqual({ name: 'runs' });
    expect(parse('/runs/run_abc', '?lens=raids&step=stp_1')).toEqual({
      name: 'run',
      runId: 'run_abc',
      lens: 'raids',
      stepId: 'stp_1',
    });
    expect(parse('/runs/run_abc', '?lens=invalid&step=')).toEqual({
      name: 'run',
      runId: 'run_abc',
      lens: 'board',
      stepId: null,
    });
    expect(parse('/lab/')).toEqual({ name: 'lab' });
    expect(parse('/alerts')).toEqual({ name: 'alerts' });
    expect(parse('/does/not/exist')).toEqual({ name: 'root' });
  });

  it('generates canonical URLs and round-trips via parse()', () => {
    expect(hrefFor({ name: 'root' })).toBe(`/build/${DEFAULT_WORKFLOW_ID}`);
    expect(hrefFor({ name: 'build', workflowId: 'wf_1' })).toBe('/build/wf_1');
    expect(hrefFor({ name: 'runs' })).toBe('/runs');
    expect(hrefFor({ name: 'run', runId: 'run_1', lens: 'board', stepId: null })).toBe('/runs/run_1');
    expect(hrefFor({ name: 'run', runId: 'run_1', lens: 'replay', stepId: 'stp_9' })).toBe('/runs/run_1?lens=replay&step=stp_9');
    expect(hrefFor({ name: 'lab' })).toBe('/lab');
    expect(hrefFor({ name: 'alerts' })).toBe('/alerts');

    const runUrl = new URL(hrefFor({ name: 'run', runId: 'run_9', lens: 'raw', stepId: 'stp_2' }), 'http://localhost');
    expect(parse(runUrl.pathname, runUrl.search)).toEqual({ name: 'run', runId: 'run_9', lens: 'raw', stepId: 'stp_2' });
  });
});
