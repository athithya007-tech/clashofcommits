/**
 * Anchor-colour screen classifier (PRD.md v1.1 §6.2) and indicator reads (§6.3).
 */
import {
  ANCHOR_TOLERANCE,
  INDICATORS,
  PALETTE,
  SCREEN_ANCHORS,
  SCREEN_EVAL_ORDER,
  hexToRgb,
  type Anchor,
  type IndicatorId,
  type PaletteName,
  type Pt,
} from '../../../shared/game-contract';
import type { ScreenId } from '../../../shared/types';
import { patchMean, type Frame } from './png';

export interface Classification {
  screen: ScreenId;
  /** Fraction of the winning (or best-scoring) screen's anchors that passed; 1.0 for a match. */
  confidence: number;
}

const PALETTE_RGB = new Map<PaletteName, readonly [number, number, number]>(
  (Object.keys(PALETTE) as PaletteName[]).map((name) => [name, hexToRgb(PALETTE[name])]),
);

/** The 5×5 patch mean at `p` is within ±24 of `color` on every channel. */
export function colorAt(f: Frame, p: Pt, color: PaletteName): boolean {
  const got = patchMean(f, p.x, p.y);
  const want = PALETTE_RGB.get(color)!;
  return (
    Math.abs(got[0] - want[0]) <= ANCHOR_TOLERANCE &&
    Math.abs(got[1] - want[1]) <= ANCHOR_TOLERANCE &&
    Math.abs(got[2] - want[2]) <= ANCHOR_TOLERANCE
  );
}

export function anchorPasses(f: Frame, a: Anchor): boolean {
  return colorAt(f, a, a.color);
}

/** Popups first, then the base screens; the first screen whose anchors all pass wins, else UNKNOWN. */
export function classify(f: Frame): Classification {
  let best = 0;
  for (const screen of SCREEN_EVAL_ORDER) {
    const anchors = SCREEN_ANCHORS[screen];
    const passed = anchors.filter((a) => anchorPasses(f, a)).length;
    if (passed === anchors.length) return { screen, confidence: 1 };
    best = Math.max(best, passed / anchors.length);
  }
  return { screen: 'UNKNOWN', confidence: best };
}

/** 'on' / 'off' by the indicator's colours; null when it shows neither (e.g. another screen). */
export function readIndicator(f: Frame, id: IndicatorId): 'on' | 'off' | null {
  const ind = INDICATORS[id];
  if (colorAt(f, ind.point, ind.on)) return 'on';
  if (colorAt(f, ind.point, ind.off)) return 'off';
  return null;
}
