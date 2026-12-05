import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteExpectedError } from '../../shared/errors';

function getEnv(): Record<string, string | undefined> | undefined {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
}

describe('shared/errors noteExpectedError', () => {
  const prevDebug = getEnv()?.RAIDLEDGER_DEBUG;

  afterEach(() => {
    const env = getEnv();
    if (env) {
      if (prevDebug === undefined) delete env.RAIDLEDGER_DEBUG;
      else env.RAIDLEDGER_DEBUG = prevDebug;
    }
    vi.restoreAllMocks();
  });

  it('stays silent when RAIDLEDGER_DEBUG is not set to 1', () => {
    const env = getEnv();
    if (env) delete env.RAIDLEDGER_DEBUG;
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    noteExpectedError('test:scope', new Error('expected failure'));
    expect(spy).not.toHaveBeenCalled();
  });

  it('logs scope and formatted Error or primitive details when RAIDLEDGER_DEBUG=1', () => {
    const env = getEnv();
    if (!env) throw new Error('expected process.env in Vitest runtime');
    env.RAIDLEDGER_DEBUG = '1';
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    noteExpectedError('outbox:retry-after', new Error('invalid json'));
    noteExpectedError('sse:poll', 'ECONNRESET');
    expect(spy).toHaveBeenNthCalledWith(1, '[outbox:retry-after] invalid json');
    expect(spy).toHaveBeenNthCalledWith(2, '[sse:poll] ECONNRESET');
  });
});
