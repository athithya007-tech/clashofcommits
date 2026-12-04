import { describe, expect, it } from 'vitest';
import {
  pickHighestPriorityStatus,
  runStatusToUi,
  STATUS_META,
  STATUS_PRECEDENCE,
  stepStatusToUi,
} from './derive';

describe('web/src/lib/derive (PRD §9.1 status precedence)', () => {
  it('follows exact precedence: failed > attention > blocked > active > waiting > retrying > reused > replayed > done > idle', () => {
    expect(STATUS_PRECEDENCE).toEqual([
      'failed',
      'attention',
      'blocked',
      'active',
      'waiting',
      'retrying',
      'reused',
      'replayed',
      'done',
      'idle',
    ]);

    expect(pickHighestPriorityStatus(['done', 'reused', 'replayed'])).toBe('reused');
    expect(pickHighestPriorityStatus(['done', 'replayed'])).toBe('replayed');
    expect(pickHighestPriorityStatus(['waiting', 'active', 'blocked'])).toBe('blocked');
    expect(pickHighestPriorityStatus(['attention', 'failed', 'active'])).toBe('failed');
    expect(pickHighestPriorityStatus([])).toBe('idle');
  });

  it('provides glyph, word, and colour tone for every state', () => {
    for (const s of STATUS_PRECEDENCE) {
      const meta = STATUS_META[s];
      expect(meta.glyph.length).toBeGreaterThan(0);
      expect(meta.word.length).toBeGreaterThan(0);
      expect(meta.tone).toBe(s);
    }
  });

  it('maps RunStatus and StepStatus accurately', () => {
    expect(runStatusToUi('RUNNING')).toBe('active');
    expect(runStatusToUi('ABORTED_GUARDRAIL')).toBe('blocked');
    expect(runStatusToUi('NEEDS_ATTENTION')).toBe('attention');
    expect(runStatusToUi('WAITING')).toBe('waiting');
    expect(runStatusToUi('PENDING')).toBe('idle');
    expect(runStatusToUi('COMPLETED')).toBe('done');

    expect(stepStatusToUi('COMPLETED', { reused: true, replayed: true })).toBe('reused');
    expect(stepStatusToUi('COMPLETED', { replayed: true })).toBe('replayed');
    expect(stepStatusToUi('FAILED', { reused: true })).toBe('failed');
    expect(stepStatusToUi('RETRYING')).toBe('retrying');
  });
});
