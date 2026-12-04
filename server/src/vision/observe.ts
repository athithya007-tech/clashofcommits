/**
 * PNG bytes → Observation (PRD.md v1.1 §5.7): sha256, classify, dHash, OCR of that screen's regions, and the
 * indicators that belong to that screen. This is the ActionExecutor's `Observer`.
 */
import { createHash } from 'node:crypto';
import { OCR_REGIONS } from '../../../shared/game-contract';
import type { Observation, RegionId } from '../../../shared/types';
import { classify, readIndicator } from './classify';
import { dhash } from './dhash';
import { readRegion } from './ocr';
import { decodePng, type Frame } from './png';

const REGION_IDS = Object.keys(OCR_REGIONS) as RegionId[];

export function observeFrame(f: Frame, frameSha: string, at: number): Observation {
  const { screen, confidence } = classify(f);
  const values: Record<string, number> = {};
  for (const id of REGION_IDS) {
    if (OCR_REGIONS[id].screen !== screen) continue;
    const r = readRegion(f, id);
    if (r.ok) values[id] = r.value;
  }
  const collectorsFull = screen === 'MATCH_FOUND'
    ? (['collector1', 'collector2', 'collector3'] as const).filter((id) => readIndicator(f, id) === 'on').length
    : null;
  const spells = screen === 'ARMY' ? readIndicator(f, 'spells') : null;
  const sign = screen === 'BATTLE_END' ? readIndicator(f, 'trophySign') : null;
  return {
    screen,
    confidence,
    frameSha,
    dhash: dhash(f),
    values,
    collectorsFull,
    spellsReady: spells === null ? null : spells === 'on',
    trophySign: sign === null ? null : sign === 'on' ? '+' : '-',
    at: Math.round(at),
  };
}

export function observe(png: Buffer, at: number): Observation {
  return observeFrame(decodePng(png), createHash('sha256').update(png).digest('hex'), at);
}
