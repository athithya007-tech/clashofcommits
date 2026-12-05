import { describe, expect, it } from 'vitest';
import { clampInt, PERIMETER_PRESET, pointToCellKey } from './helpers';

describe('builder/inspector/helpers', () => {
  it('clamps parsed integers to bounds and falls back on invalid input', () => {
    expect(clampInt('12', 1, 25, 5)).toBe(12);
    expect(clampInt('0', 1, 25, 5)).toBe(1);
    expect(clampInt('999', 1, 25, 5)).toBe(25);
    expect(clampInt('not-a-number', 1, 25, 5)).toBe(5);
    expect(clampInt('', 0, 100, 42)).toBe(42);
  });

  it('maps normalized Point01 coordinates onto 12x12 grid cell keys cleanly', () => {
    expect(pointToCellKey({ u: 0, v: 0 })).toBe('0:0');
    expect(pointToCellKey({ u: 0.99, v: 0.99 })).toBe('11:11');
    expect(pointToCellKey({ u: -0.5, v: 2.0 })).toBe('0:11');
  });

  it('defines 12 unique perimeter preset points on the deploy grid', () => {
    expect(PERIMETER_PRESET).toHaveLength(12);
    const keys = new Set(PERIMETER_PRESET.map(pointToCellKey));
    expect(keys.size).toBe(12);
  });
});
