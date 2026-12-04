/**
 * Bitmap-digit OCR (PRD.md v1.1 §6.4): one pixel per glyph cell, exact 15-bit match against the font.
 */
import {
  DIGIT_FONT,
  GLYPH_COLS,
  GLYPH_ROWS,
  OCR_ON_THRESHOLD,
  OCR_REGIONS,
  ocrSamplePoint,
  type Digit,
  type OcrRegion,
} from '../../../shared/game-contract';
import type { RegionId } from '../../../shared/types';
import { pixel, type Frame } from './png';

export type OcrResult = { ok: true; value: number } | { ok: false };

const GLYPHS = new Map<string, Digit>((Object.keys(DIGIT_FONT) as Digit[]).map((d) => [DIGIT_FONT[d].join(''), d]));

export function readNumber(f: Frame, region: Pick<OcrRegion, 'x' | 'y' | 'maxDigits'>): OcrResult {
  let digits = '';
  for (let slot = 0; slot < region.maxDigits; slot++) {
    let bits = '';
    for (let r = 0; r < GLYPH_ROWS; r++) {
      for (let c = 0; c < GLYPH_COLS; c++) {
        const p = ocrSamplePoint(region, slot, c, r);
        bits += pixel(f, p.x, p.y).every((v) => v >= OCR_ON_THRESHOLD) ? '1' : '0';
      }
    }
    if (!bits.includes('1')) break;
    const d = GLYPHS.get(bits);
    if (d === undefined) return { ok: false };
    digits += d;
  }
  return digits ? { ok: true, value: Number.parseInt(digits, 10) } : { ok: false };
}

export function readRegion(f: Frame, id: RegionId): OcrResult {
  return readNumber(f, OCR_REGIONS[id]);
}
