/** Shared pure helpers for the workflow node & guardrails Inspector. */
import { PATTERN_GRID, patternCellToPoint } from '../../../../shared/game-contract';
import type { Point01 } from '../../api';

export const PERIMETER_PRESET: Point01[] = [
  patternCellToPoint(0, 3),
  patternCellToPoint(0, 6),
  patternCellToPoint(0, 9),
  patternCellToPoint(3, 0),
  patternCellToPoint(6, 0),
  patternCellToPoint(9, 0),
  patternCellToPoint(11, 3),
  patternCellToPoint(11, 6),
  patternCellToPoint(11, 9),
  patternCellToPoint(3, 11),
  patternCellToPoint(6, 11),
  patternCellToPoint(9, 11),
];

export function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function pointToCellKey(p: Point01): string {
  const col = Math.min(PATTERN_GRID - 1, Math.max(0, Math.floor(p.u * PATTERN_GRID)));
  const row = Math.min(PATTERN_GRID - 1, Math.max(0, Math.floor(p.v * PATTERN_GRID)));
  return `${col}:${row}`;
}
