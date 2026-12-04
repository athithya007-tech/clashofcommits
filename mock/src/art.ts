/**
 * Pure-SVG isometric Clash of Clans art, buildings, characters, battle effects,
 * and beveled HUD frames for RaidLedger (PRD §6.1–§6.4).
 * Zero external fonts or network fetches — pure vector geometry rendered via @resvg/resvg-js.
 */
import { PALETTE } from '../../shared/game-contract';
import { mulberry32, type BaseState } from './prng';
import type { TapPoint } from './state';

// ---------------------------------------------------------------------------
// Isometric 2:1 projection helper
// ---------------------------------------------------------------------------

export interface IsoProjector {
  originX: number;
  originY: number;
  tileW: number;
  tileH: number;
}

export interface ScreenPt {
  x: number;
  y: number;
}

/** Project isometric grid coordinates (gx, gy, gz) to 2D SVG pixel coordinates. */
export function iso(gx: number, gy: number, gz: number, p: IsoProjector): ScreenPt {
  return {
    x: Math.round((p.originX + (gx - gy) * (p.tileW / 2)) * 10) / 10,
    y: Math.round((p.originY + (gx + gy) * (p.tileH / 2) - gz) * 10) / 10,
  };
}

function pts(list: ScreenPt[]): string {
  return list.map((q) => `${q.x},${q.y}`).join(' ');
}

/** Draw an isometric 3D box sitting at grid (gx, gy) of size (gw x gd) from z=baseZ to z=baseZ+h. */
export function isoBox(
  gx: number,
  gy: number,
  gw: number,
  gd: number,
  h: number,
  colors: { top: string; left: string; right: string; stroke?: string },
  p: IsoProjector,
  baseZ = 0,
): string {
  const stroke = colors.stroke ?? '#2B2118';
  const b00 = iso(gx, gy, baseZ, p);
  const b10 = iso(gx + gw, gy, baseZ, p);
  const b11 = iso(gx + gw, gy + gd, baseZ, p);
  const b01 = iso(gx, gy + gd, baseZ, p);
  const t00 = iso(gx, gy, baseZ + h, p);
  const t10 = iso(gx + gw, gy, baseZ + h, p);
  const t11 = iso(gx + gw, gy + gd, baseZ + h, p);
  const t01 = iso(gx, gy + gd, baseZ + h, p);

  return (
    `<polygon points="${pts([b01, b11, t11, t01])}" fill="${colors.left}" stroke="${stroke}" stroke-width="1"/>` +
    `<polygon points="${pts([b10, b11, t11, t10])}" fill="${colors.right}" stroke="${stroke}" stroke-width="1"/>` +
    `<polygon points="${pts([t00, t10, t11, t01])}" fill="${colors.top}" stroke="${stroke}" stroke-width="1"/>` +
    // Subtle top highlight line
    `<polyline points="${pts([t01, t00, t10])}" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="1"/>` +
    (b00 ? '' : '')
  );
}

/** Draw a pitched isometric roof (pyramid/hipped style) atop a footprint. */
export function isoPyramidRoof(
  gx: number,
  gy: number,
  gw: number,
  gd: number,
  baseZ: number,
  peakH: number,
  colors: { left: string; right: string; ridge: string; stroke?: string },
  p: IsoProjector,
): string {
  const stroke = colors.stroke ?? '#4A1812';
  const c00 = iso(gx, gy, baseZ, p);
  const c10 = iso(gx + gw, gy, baseZ, p);
  const c11 = iso(gx + gw, gy + gd, baseZ, p);
  const c01 = iso(gx, gy + gd, baseZ, p);
  const apex = iso(gx + gw / 2, gy + gd / 2, baseZ + peakH, p);

  return (
    `<polygon points="${pts([c00, c01, apex])}" fill="${colors.ridge}" stroke="${stroke}" stroke-width="1"/>` +
    `<polygon points="${pts([c00, c10, apex])}" fill="${colors.ridge}" stroke="${stroke}" stroke-width="1"/>` +
    `<polygon points="${pts([c01, c11, apex])}" fill="${colors.left}" stroke="${stroke}" stroke-width="1.2"/>` +
    `<polygon points="${pts([c10, c11, apex])}" fill="${colors.right}" stroke="${stroke}" stroke-width="1.2"/>`
  );
}

// ---------------------------------------------------------------------------
// Terrain: mowed isometric grass grid, pine trees, rocks
// ---------------------------------------------------------------------------

export function renderIsoGrassGrid(gridSize: number, p: IsoProjector): string {
  const parts: string[] = [];
  // Soft meadow apron under grid
  const n = iso(0, 0, 0, p);
  const e = iso(gridSize, 0, 0, p);
  const s = iso(gridSize, gridSize, 0, p);
  const w = iso(0, gridSize, 0, p);
  parts.push(
    `<polygon points="${pts([n, e, s, w])}" fill="#5A8738" stroke="#446B29" stroke-width="2"/>`,
  );

  // Subtle alternating mowed isometric checkerboard tiles
  for (let gx = 0; gx < gridSize; gx++) {
    for (let gy = 0; gy < gridSize; gy++) {
      if ((gx + gy) % 2 === 0) continue;
      const a = iso(gx, gy, 0, p);
      const b = iso(gx + 1, gy, 0, p);
      const c = iso(gx + 1, gy + 1, 0, p);
      const d = iso(gx, gy + 1, 0, p);
      parts.push(`<polygon points="${pts([a, b, c, d])}" fill="#62943F" opacity="0.55"/>`);
    }
  }
  return parts.join('');
}

export function renderPineTree(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<ellipse cx="${cx}" cy="${cy + 13 * s}" rx="${16 * s}" ry="${7 * s}" fill="#32521D" opacity="0.7"/>` +
    `<rect x="${cx - 3 * s}" y="${cy + 4 * s}" width="${6 * s}" height="${10 * s}" fill="#5D3A1E"/>` +
    `<polygon points="${cx},${cy - 18 * s} ${cx - 17 * s},${cy + 7 * s} ${cx + 17 * s},${cy + 7 * s}" fill="#285424"/>` +
    `<polygon points="${cx},${cy - 18 * s} ${cx},${cy + 7 * s} ${cx + 17 * s},${cy + 7 * s}" fill="#1E401B" opacity="0.5"/>` +
    `<polygon points="${cx},${cy - 27 * s} ${cx - 13 * s},${cy - 2 * s} ${cx + 13 * s},${cy - 2 * s}" fill="#356D2D"/>` +
    `<polygon points="${cx},${cy - 34 * s} ${cx - 9 * s},${cy - 12 * s} ${cx + 9 * s},${cy - 12 * s}" fill="#46853A"/>`
  );
}

export function renderRock(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<ellipse cx="${cx}" cy="${cy + 6 * s}" rx="${12 * s}" ry="${5 * s}" fill="#355720" opacity="0.65"/>` +
    `<polygon points="${cx - 11 * s},${cy + 4 * s} ${cx - 7 * s},${cy - 6 * s} ${cx + 2 * s},${cy - 8 * s} ${cx + 11 * s},${cy - 2 * s} ${cx + 9 * s},${cy + 5 * s}" fill="#8C8B84" stroke="#4D4C47" stroke-width="1.2"/>` +
    `<polygon points="${cx - 7 * s},${cy - 6 * s} ${cx + 2 * s},${cy - 8 * s} ${cx + 4 * s},${cy - 1 * s} ${cx - 5 * s},${cy}" fill="#A9A8A0"/>`
  );
}

// ---------------------------------------------------------------------------
// Isometric Clash Buildings
// ---------------------------------------------------------------------------

export function renderTownHall(gx: number, gy: number, p: IsoProjector, enemy = false): string {
  const parts: string[] = [];
  // Stone foundation slab
  parts.push(
    isoBox(gx - 0.15, gy - 0.15, 2.3, 2.3, 6, { top: '#B4A999', left: '#8E8272', right: '#6B6153' }, p, 0),
  );
  // Timber & stone keep body
  parts.push(
    isoBox(gx, gy, 2.0, 2.0, 22, { top: '#D2AA77', left: '#C29660', right: '#9A7243' }, p, 6),
  );
  // Corner timber buttresses
  parts.push(
    isoBox(gx, gy + 1.7, 0.35, 0.35, 24, { top: '#8B5A2B', left: '#744820', right: '#5A3615' }, p, 6),
    isoBox(gx + 1.65, gy + 1.7, 0.35, 0.35, 24, { top: '#8B5A2B', left: '#744820', right: '#5A3615' }, p, 6),
    isoBox(gx + 1.65, gy, 0.35, 0.35, 24, { top: '#8B5A2B', left: '#744820', right: '#5A3615' }, p, 6),
  );
  // Pitched red roof (crimson for player, burnt crimson-maroon for enemy)
  const roofColors = enemy
    ? { left: '#B9342B', right: '#86201A', ridge: '#D14A3E' }
    : { left: '#D44234', right: '#9F2B21', ridge: '#E55A4A' };
  parts.push(isoPyramidRoof(gx - 0.15, gy - 0.15, 2.3, 2.3, 28, 22, roofColors, p));

  // Gold crest & spire on apex
  const apex = iso(gx + 1, gy + 1, 50, p);
  parts.push(
    `<polygon points="${apex.x},${apex.y - 12} ${apex.x - 5},${apex.y + 1} ${apex.x + 5},${apex.y + 1}" fill="#FACC15" stroke="#854D0E" stroke-width="1"/>`,
    `<circle cx="${apex.x}" cy="${apex.y - 11}" r="2.5" fill="#FEF08A"/>`,
  );

  // Arched wooden doorway on front-left face
  const door = iso(gx + 0.85, gy + 2.02, 13, p);
  parts.push(
    `<polygon points="${door.x - 6},${door.y + 8} ${door.x - 6},${door.y - 3} ${door.x},${door.y - 7} ${door.x + 6},${door.y - 1} ${door.x + 6},${door.y + 10}" fill="#4A2E14" stroke="#241508" stroke-width="1"/>`,
    `<circle cx="${door.x}" cy="${door.y + 2}" r="2.5" fill="#FACC15"/>`,
  );

  return parts.join('');
}

export function renderGoldMine(gx: number, gy: number, p: IsoProjector): string {
  const parts: string[] = [];
  parts.push(
    isoBox(gx, gy, 1.1, 1.1, 4, { top: '#8B7B65', left: '#6F604D', right: '#55483A' }, p, 0),
    isoBox(gx + 0.15, gy + 0.15, 0.8, 0.8, 12, { top: '#A6723B', left: '#8A5B2B', right: '#6B441E' }, p, 4),
  );
  // Gleaming gold ore mound
  const c = iso(gx + 0.55, gy + 0.55, 16, p);
  parts.push(
    `<ellipse cx="${c.x}" cy="${c.y}" rx="9" ry="6" fill="#F59E0B" stroke="#78350F" stroke-width="1"/>`,
    `<circle cx="${c.x - 3}" cy="${c.y - 2}" r="3" fill="#FDE047"/>`,
    `<circle cx="${c.x + 3}" cy="${c.y - 1}" r="2.5" fill="#FEF08A"/>`,
  );
  return parts.join('');
}

export function renderElixirCollector(gx: number, gy: number, full: boolean, p: IsoProjector): string {
  const parts: string[] = [];
  // Stone base
  parts.push(
    isoBox(gx, gy, 1.1, 1.1, 4, { top: '#78716C', left: '#57534E', right: '#44403C' }, p, 0),
  );
  // Glass tank — glowing pink-purple liquid when full, empty grey when empty
  const liquidTop = full ? '#E879F9' : '#9CA3AF';
  const liquidLeft = full ? '#C026D3' : '#6E6E6E';
  const liquidRight = full ? '#9333EA' : '#525252';
  const fillH = full ? 16 : 6;

  // Empty upper glass casing
  parts.push(
    isoBox(gx + 0.18, gy + 0.18, 0.74, 0.74, 18, { top: '#D1D5DB', left: '#9CA3AF', right: '#7B818A', stroke: '#374151' }, p, 4),
  );
  // Liquid column inside tank
  parts.push(
    isoBox(gx + 0.22, gy + 0.22, 0.66, 0.66, fillH, { top: liquidTop, left: liquidLeft, right: liquidRight, stroke: '#4A1D66' }, p, 4),
  );
  // Brass top cap
  const cap = iso(gx + 0.55, gy + 0.55, 24, p);
  parts.push(
    `<ellipse cx="${cap.x}" cy="${cap.y}" rx="6" ry="3.5" fill="#D97706" stroke="#78350F" stroke-width="1"/>`,
  );
  if (full) {
    parts.push(`<circle cx="${cap.x - 2}" cy="${cap.y + 6}" r="2" fill="#F5D0FE"/>`);
  }
  return parts.join('');
}

export function renderDarkDrill(gx: number, gy: number, p: IsoProjector): string {
  const parts: string[] = [];
  parts.push(
    isoBox(gx, gy, 1.1, 1.1, 4, { top: '#57534E', left: '#3F3B38', right: '#292524' }, p, 0),
    isoBox(gx + 0.2, gy + 0.2, 0.7, 0.7, 15, { top: '#4C1D95', left: '#2E1065', right: '#1E1B4B', stroke: '#0F0A1A' }, p, 4),
  );
  const top = iso(gx + 0.55, gy + 0.55, 21, p);
  parts.push(
    `<polygon points="${top.x},${top.y - 8} ${top.x - 6},${top.y + 3} ${top.x + 6},${top.y + 3}" fill="#7C3AED" stroke="#1E1B4B" stroke-width="1"/>`,
  );
  return parts.join('');
}

export function renderWallSegment(gx: number, gy: number, p: IsoProjector): string {
  return isoBox(
    gx + 0.1,
    gy + 0.1,
    0.8,
    0.8,
    11,
    { top: '#C7BCAA', left: '#9F927E', right: '#786D5C', stroke: '#4A4236' },
    p,
    0,
  );
}

export function renderCannon(gx: number, gy: number, p: IsoProjector): string {
  const base = isoBox(gx + 0.1, gy + 0.1, 0.9, 0.9, 5, { top: '#9A6E3E', left: '#78522B', right: '#5C3C1D' }, p, 0);
  const c = iso(gx + 0.55, gy + 0.55, 10, p);
  return (
    base +
    `<ellipse cx="${c.x}" cy="${c.y + 2}" rx="8" ry="5" fill="#4B5563" stroke="#1F2937" stroke-width="1.2"/>` +
    `<rect x="${c.x - 2}" y="${c.y - 6}" width="11" height="6" rx="2" transform="rotate(-22 ${c.x} ${c.y})" fill="#374151" stroke="#111827" stroke-width="1"/>` +
    `<circle cx="${c.x - 2}" cy="${c.y + 2}" r="3" fill="#6B7280"/>`
  );
}

export function renderArcherTower(gx: number, gy: number, p: IsoProjector): string {
  const parts: string[] = [];
  parts.push(
    isoBox(gx + 0.1, gy + 0.1, 0.9, 0.9, 20, { top: '#B08556', left: '#8C6339', right: '#6B4926' }, p, 0),
    isoBox(gx, gy, 1.1, 1.1, 4, { top: '#3DA35D', left: '#2B7A44', right: '#1E5931' }, p, 20),
  );
  const top = iso(gx + 0.55, gy + 0.55, 29, p);
  // Tiny pink-haired archer sentry atop the tower
  parts.push(
    `<circle cx="${top.x}" cy="${top.y}" r="4.5" fill="#FCD5B5" stroke="#4A2E14" stroke-width="0.8"/>`,
    `<path d="M ${top.x - 4.5} ${top.y - 1} Q ${top.x} ${top.y - 7} ${top.x + 4.5} ${top.y - 1}" fill="#EC4899"/>`,
  );
  return parts.join('');
}

export function renderStorageBuilding(gx: number, gy: number, kind: 'gold' | 'elixir', p: IsoProjector): string {
  const parts: string[] = [];
  parts.push(
    isoBox(gx, gy, 1.3, 1.3, 5, { top: '#948673', left: '#756857', right: '#574D3F' }, p, 0),
  );
  const c = iso(gx + 0.65, gy + 0.65, 13, p);
  if (kind === 'gold') {
    parts.push(
      isoBox(gx + 0.12, gy + 0.12, 1.06, 1.06, 10, { top: '#B07B3C', left: '#8A5B2B', right: '#6B441E' }, p, 5),
      `<ellipse cx="${c.x}" cy="${c.y - 2}" rx="12" ry="7" fill="#FACC15" stroke="#854D0E" stroke-width="1"/>`,
      `<circle cx="${c.x - 4}" cy="${c.y - 4}" r="3.5" fill="#FEF08A"/>`,
    );
  } else {
    parts.push(
      `<circle cx="${c.x}" cy="${c.y - 2}" r="13" fill="#C026D3" stroke="#581C87" stroke-width="1.5"/>`,
      `<circle cx="${c.x - 4}" cy="${c.y - 6}" r="4.5" fill="#F0ABFC" opacity="0.85"/>`,
      `<rect x="${c.x - 13}" y="${c.y + 3}" width="26" height="4" rx="2" fill="#78716C"/>`,
    );
  }
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Flat-Vector Clash Character Sprites
// ---------------------------------------------------------------------------

/** Barbarian: spiky yellow hair, big handlebar mustache, fierce brows, steel sword. */
export function renderBarbarian(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<g transform="translate(${cx},${cy}) scale(${s})">` +
    `<ellipse cx="0" cy="24" rx="14" ry="5" fill="#1B1B1B" opacity="0.28"/>` +
    // Steel sword raised to right
    `<rect x="13" y="-14" width="5" height="24" rx="1.5" transform="rotate(14 15 -2)" fill="#E2E8F0" stroke="#475569" stroke-width="1.2"/>` +
    `<rect x="9" y="6" width="12" height="3.5" rx="1" fill="#D97706" stroke="#78350F" stroke-width="1"/>` +
    // Torso + leather kilt
    `<rect x="-11" y="4" width="22" height="17" rx="5" fill="#F3B891" stroke="#7C4A2D" stroke-width="1.4"/>` +
    `<rect x="-11" y="13" width="22" height="8" rx="2" fill="#8B5A2B" stroke="#4A2E14" stroke-width="1.2"/>` +
    `<rect x="-3" y="13" width="6" height="5" fill="#FACC15"/>` +
    // Head
    `<circle cx="0" cy="-4" r="12.5" fill="#FCD5B5" stroke="#7C4A2D" stroke-width="1.4"/>` +
    // Spiky yellow hair
    `<polygon points="-13,-7 -10,-21 -3,-15 1,-23 6,-15 12,-20 13,-7 8,-10 0,-11 -8,-10" fill="#FACC15" stroke="#A16207" stroke-width="1.2"/>` +
    // Eyes + fierce brows
    `<circle cx="-4.5" cy="-4" r="1.8" fill="#1B1B1B"/>` +
    `<circle cx="4.5" cy="-4" r="1.8" fill="#1B1B1B"/>` +
    `<path d="M -8 -8 L -2 -6 M 8 -8 L 2 -6" stroke="#A16207" stroke-width="2" stroke-linecap="round"/>` +
    // Yellow handlebar mustache
    `<path d="M -10 3 Q -5 -2 0 1 Q 5 -2 10 3 Q 6 6 0 3.5 Q -6 6 -10 3 Z" fill="#EAB308" stroke="#854D0E" stroke-width="1"/>` +
    `</g>`
  );
}

/** Archer: vibrant pink hair, emerald hooded cape & tunic, curved wooden bow. */
export function renderArcher(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<g transform="translate(${cx},${cy}) scale(${s})">` +
    `<ellipse cx="0" cy="24" rx="13" ry="5" fill="#1B1B1B" opacity="0.28"/>` +
    // Emerald cloak behind
    `<polygon points="-12,4 12,4 15,22 -15,22" fill="#16A34A" stroke="#14532D" stroke-width="1.3"/>` +
    // Curved bow on right
    `<path d="M 11 -12 Q 21 2 11 16" fill="none" stroke="#92400E" stroke-width="3" stroke-linecap="round"/>` +
    `<line x1="11" y1="-11" x2="11" y2="15" stroke="#E5E7EB" stroke-width="1"/>` +
    `<line x1="6" y1="2" x2="21" y2="2" stroke="#78350F" stroke-width="1.8"/>` +
    `<polygon points="23,2 18,-1 18,5" fill="#E2E8F0"/>` +
    // Tunic & leather belt
    `<rect x="-9" y="5" width="18" height="15" rx="4" fill="#22C55E" stroke="#14532D" stroke-width="1.3"/>` +
    `<rect x="-9" y="13" width="18" height="3.5" fill="#78350F"/>` +
    // Head
    `<circle cx="0" cy="-4" r="11.5" fill="#FDE1C8" stroke="#7C4A2D" stroke-width="1.3"/>` +
    // Vibrant pink swept hair
    `<path d="M -12 -4 Q -13 -19 1 -18 Q 13 -18 12 -4 Q 6 -11 -1 -10 Q -8 -10 -12 -4 Z" fill="#EC4899" stroke="#9D174D" stroke-width="1.2"/>` +
    `<circle cx="-11" cy="-2" r="3.5" fill="#EC4899"/>` +
    // Eyes + confident smile
    `<circle cx="-4" cy="-3.5" r="1.7" fill="#1B1B1B"/>` +
    `<circle cx="4" cy="-3.5" r="1.7" fill="#1B1B1B"/>` +
    `<path d="M -3 2 Q 0 4.5 3 2" fill="none" stroke="#7C4A2D" stroke-width="1.3" stroke-linecap="round"/>` +
    `</g>`
  );
}

/** Giant: broad burly body, thick orange beard & eyebrows, brown leather tunic. */
export function renderGiant(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<g transform="translate(${cx},${cy}) scale(${s})">` +
    `<ellipse cx="0" cy="25" rx="17" ry="6" fill="#1B1B1B" opacity="0.3"/>` +
    // Broad shoulders & leather tunic
    `<rect x="-16" y="1" width="32" height="22" rx="7" fill="#8B5A2B" stroke="#4A2E14" stroke-width="1.5"/>` +
    `<rect x="-16" y="14" width="32" height="4.5" fill="#5C3A1B"/>` +
    `<rect x="-4" y="13.5" width="8" height="5.5" fill="#F59E0B"/>` +
    // Heavy fists
    `<circle cx="-16" cy="14" r="5.5" fill="#F3B891" stroke="#7C4A2D" stroke-width="1.3"/>` +
    `<circle cx="16" cy="14" r="5.5" fill="#F3B891" stroke="#7C4A2D" stroke-width="1.3"/>` +
    // Head (bald crown + bushy orange beard)
    `<circle cx="0" cy="-6" r="12" fill="#FCD5B5" stroke="#7C4A2D" stroke-width="1.4"/>` +
    `<path d="M -12 -4 Q -13 10 0 13 Q 13 10 12 -4 Q 7 2 0 1 Q -7 2 -12 -4 Z" fill="#EA580C" stroke="#9A3412" stroke-width="1.2"/>` +
    // Thick orange eyebrows + eyes
    `<path d="M -9 -10 L -2 -8.5 M 9 -10 L 2 -8.5" stroke="#C2410C" stroke-width="2.6" stroke-linecap="round"/>` +
    `<circle cx="-4.5" cy="-6" r="1.8" fill="#1B1B1B"/>` +
    `<circle cx="4.5" cy="-6" r="1.8" fill="#1B1B1B"/>` +
    `</g>`
  );
}

/** Goblin: bright green ears & cheeky grin, leather vest, bulging gold loot bag. */
export function renderGoblin(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<g transform="translate(${cx},${cy}) scale(${s})">` +
    `<ellipse cx="0" cy="23" rx="14" ry="5" fill="#1B1B1B" opacity="0.28"/>` +
    // Bulging gold loot bag slung behind right shoulder
    `<ellipse cx="13" cy="8" rx="9" ry="11" fill="#C29B61" stroke="#6B4F28" stroke-width="1.3"/>` +
    `<circle cx="12" cy="1" r="3" fill="#FACC15"/>` +
    `<circle cx="16" cy="3" r="2.5" fill="#FDE047"/>` +
    // Body
    `<rect x="-9" y="6" width="18" height="14" rx="4" fill="#65A30D" stroke="#365314" stroke-width="1.3"/>` +
    `<rect x="-8" y="8" width="16" height="9" rx="2" fill="#78350F"/>` +
    // Pointed green ears
    `<polygon points="-10,-6 -22,-11 -11,0" fill="#22C55E" stroke="#14532D" stroke-width="1.2"/>` +
    `<polygon points="10,-6 22,-11 11,0" fill="#22C55E" stroke="#14532D" stroke-width="1.2"/>` +
    // Head
    `<circle cx="0" cy="-3" r="11" fill="#4ADE80" stroke="#14532D" stroke-width="1.3"/>` +
    // Reddish mohawk tuft
    `<polygon points="-3,-13 0,-20 4,-13" fill="#B45309"/>` +
    // Big mischievous eyes + toothy grin
    `<circle cx="-4" cy="-4.5" r="2.5" fill="#FEF08A" stroke="#14532D" stroke-width="0.9"/>` +
    `<circle cx="4" cy="-4.5" r="2.5" fill="#FEF08A" stroke="#14532D" stroke-width="0.9"/>` +
    `<circle cx="-4" cy="-4.5" r="1.1" fill="#1B1B1B"/>` +
    `<circle cx="4" cy="-4.5" r="1.1" fill="#1B1B1B"/>` +
    `<path d="M -5 2 Q 0 6 5 2" fill="#FFFFFF" stroke="#14532D" stroke-width="1.1"/>` +
    `</g>`
  );
}

// ---------------------------------------------------------------------------
// Complete isometric bases (Home village & deterministic enemy match/battle base)
// ---------------------------------------------------------------------------

/** Player's lush isometric HOME village strictly within y=60..435, clear of HUD/buttons. */
export function renderHomeIsometricVillage(): string {
  const p: IsoProjector = { originX: 480, originY: 112, tileW: 46, tileH: 23 };
  const parts: string[] = [];

  // Isometric mowed grass diamond (11x11 tiles -> fits y=112..365, x=227..733)
  parts.push(renderIsoGrassGrid(11, p));

  // Perimeter forest trees & rocks around the outer edges (strictly clear of HUD y<48 & buttons y>=450)
  const trees: [number, number, number][] = [
    [55, 110, 1.05], [115, 92, 0.95], [175, 86, 0.9], [785, 86, 0.9], [845, 92, 0.95], [905, 110, 1.05],
    [48, 200, 1.1], [108, 175, 0.9], [912, 200, 1.1], [852, 175, 0.9],
    [52, 310, 1.05], [122, 345, 0.95], [908, 310, 1.05], [838, 345, 0.95],
    [175, 395, 0.9], [785, 395, 0.9],
  ];
  for (const [tx, ty, sc] of trees) parts.push(renderPineTree(tx, ty, sc));

  const rocks: [number, number, number][] = [
    [225, 110, 0.85], [735, 110, 0.85], [170, 265, 0.9], [790, 265, 0.9], [360, 415, 0.85], [600, 415, 0.85],
  ];
  for (const [rx, ry, sc] of rocks) parts.push(renderRock(rx, ry, sc));

  // Isometric stone wall perimeter at ring gx/gy = 2..8 (back-to-front painter's order!)
  for (let i = 2; i <= 8; i++) {
    parts.push(renderWallSegment(i, 2, p));
    if (i > 2) parts.push(renderWallSegment(2, i, p));
  }

  // Back buildings inside compound (back-to-front painter's order)
  parts.push(renderArcherTower(3, 3, p));
  parts.push(renderStorageBuilding(5.2, 3.1, 'elixir', p));
  parts.push(renderStorageBuilding(3.1, 5.2, 'gold', p));

  // Central Town Hall
  parts.push(renderTownHall(4.5, 4.5, p, false));

  // Flanking mines, collectors, dark drill, cannons
  parts.push(renderElixirCollector(7, 3.3, true, p));
  parts.push(renderGoldMine(7, 5.3, p));
  parts.push(renderDarkDrill(3.3, 7, p));
  parts.push(renderCannon(5.5, 7, p));
  parts.push(renderArcherTower(7, 7, p));

  // Front wall segments
  for (let i = 3; i <= 8; i++) {
    parts.push(renderWallSegment(8, i, p));
    if (i < 8) parts.push(renderWallSegment(i, 8, p));
  }

  // Outer Army Camp (bottom-left grass apron) with campfire + tiny Barbarian & Archer
  const camp = iso(0.9, 8.6, 0, p);
  parts.push(
    `<ellipse cx="${camp.x}" cy="${camp.y}" rx="34" ry="17" fill="#7D6B52" stroke="#4A3D2C" stroke-width="1.5"/>`,
    `<circle cx="${camp.x}" cy="${camp.y - 2}" r="7" fill="#F97316"/>`,
    `<circle cx="${camp.x}" cy="${camp.y - 3}" r="3.5" fill="#FEF08A"/>`,
    renderBarbarian(camp.x - 20, camp.y - 8, 0.42),
    renderArcher(camp.x + 20, camp.y - 8, 0.42),
  );

  // Outer Barracks & Giant on bottom-right apron
  const campR = iso(8.8, 0.9, 0, p);
  parts.push(
    renderGoldMine(9.2, 4.5, p),
    renderElixirCollector(9.2, 6.2, true, p),
    renderGiant(campR.x, campR.y - 4, 0.42),
  );

  return parts.join('');
}

/**
 * Deterministic isometric enemy base for MATCH_FOUND and IN_BATTLE.
 * Centered at (535, 220) with compact footprint inside x=350..675, y=185..445
 * — guaranteed >= 50px clear of (700, 150) GRASS anchor, (30, 70), (480, 22), and (870, 415).
 */
export function renderEnemyIsometricBase(
  seed: number,
  base: BaseState | null,
  underSiege: boolean,
): string {
  const baseIdx = base?.baseIndex ?? 1;
  const collectorsFull = base?.collectorsFull ?? 0;
  const rng = mulberry32(seed * 7919 + baseIdx * 131 + 17);
  const layoutVariant = Math.floor(rng() * 3); // 0 = diamond core, 1 = twin wings, 2 = fortress cross

  const p: IsoProjector = { originX: 525, originY: 196, tileW: 36, tileH: 18 };
  const parts: string[] = [];

  // Mowed isometric battle turf inside FIELD (9x9 tiles -> x=363..687, y=196..358; strictly below y=180 near x=700!)
  parts.push(renderIsoGrassGrid(9, p));

  // Decorative rocks safely inside bottom/left field edges (clear of (700,150) and buttons)
  parts.push(
    renderRock(338, 175, 0.8),
    renderRock(342, 420, 0.85),
    renderRock(738, 445, 0.85),
    renderPineTree(746, 330, 0.78),
  );

  // Back walls (variant-shaped)
  const wallMin = 1;
  const wallMax = 7;
  for (let i = wallMin; i <= wallMax; i++) {
    if (layoutVariant === 2 && i === 4) continue; // cross gate opening
    parts.push(renderWallSegment(i, wallMin, p));
    if (i > wallMin) parts.push(renderWallSegment(wallMin, i, p));
  }

  // Deterministic building positions based on variant
  const thGx = layoutVariant === 1 ? 3.2 : 3.5;
  const thGy = layoutVariant === 1 ? 3.8 : 3.5;

  // Back defense & storage row
  parts.push(renderArcherTower(2, 2, p));
  parts.push(renderDarkDrill(layoutVariant === 0 ? 4.2 : 2.1, layoutVariant === 0 ? 2.1 : 4.2, p));
  parts.push(renderCannon(5.8, 2.1, p));

  // Three prominent Elixir Collectors clearly showing collectorsFull (0..3)
  const collectorCoords: [number, number][] =
    layoutVariant === 0
      ? [[2.0, 5.7], [5.8, 4.0], [4.0, 5.8]]
      : layoutVariant === 1
        ? [[2.0, 3.8], [5.8, 2.2], [5.7, 5.7]]
        : [[2.1, 5.5], [4.0, 2.0], [5.8, 5.5]];

  // Render back-half collectors, then Town Hall, then front-half collectors
  collectorCoords.forEach(([cx, cy], idx) => {
    if (cx + cy < thGx + thGy + 1) {
      parts.push(renderElixirCollector(cx, cy, idx < collectorsFull, p));
    }
  });

  // Enemy Town Hall
  parts.push(renderTownHall(thGx, thGy, p, true));

  // Gold Mines & front-half collectors
  parts.push(renderGoldMine(layoutVariant === 1 ? 5.8 : 2.1, layoutVariant === 1 ? 4.0 : 3.8, p));
  collectorCoords.forEach(([cx, cy], idx) => {
    if (cx + cy >= thGx + thGy + 1) {
      parts.push(renderElixirCollector(cx, cy, idx < collectorsFull, p));
    }
  });

  // Front defense towers
  parts.push(renderCannon(2.2, 5.9, p));
  parts.push(renderArcherTower(5.8, 5.8, p));

  // Front wall segments
  for (let i = wallMin + 1; i <= wallMax; i++) {
    if (layoutVariant === 2 && i === 4) continue;
    parts.push(renderWallSegment(wallMax, i, p));
    if (i < wallMax) parts.push(renderWallSegment(i, wallMax, p));
  }

  if (underSiege) {
    // Glowing spell rings on battlefield (Rage + Heal)
    const ragePos = iso(3.5, 6.2, 0, p);
    const healPos = iso(6.2, 4.2, 0, p);
    parts.push(
      `<ellipse cx="${ragePos.x}" cy="${ragePos.y}" rx="42" ry="21" fill="#A855F7" fill-opacity="0.22" stroke="#C084FC" stroke-width="2" stroke-dasharray="6 4"/>`,
      `<ellipse cx="${healPos.x}" cy="${healPos.y}" rx="36" ry="18" fill="#FACC15" fill-opacity="0.20" stroke="#FEF08A" stroke-width="2"/>`,
    );

    // Battle sparks, cannonball smoke, and explosion flashes on the compound
    const thCenter = iso(thGx + 1, thGy + 1, 20, p);
    parts.push(
      `<circle cx="${thCenter.x - 24}" cy="${thCenter.y + 8}" r="12" fill="#F97316" opacity="0.72"/>`,
      `<circle cx="${thCenter.x - 24}" cy="${thCenter.y + 8}" r="6" fill="#FEF08A" opacity="0.9"/>`,
      `<circle cx="${thCenter.x + 28}" cy="${thCenter.y - 6}" r="14" fill="#EF4444" opacity="0.62"/>`,
      `<circle cx="${thCenter.x + 28}" cy="${thCenter.y - 6}" r="7" fill="#FDE047" opacity="0.88"/>`,
      `<circle cx="${thCenter.x + 4}" cy="${thCenter.y + 24}" r="10" fill="#57534E" opacity="0.5"/>`,
    );
  }

  return parts.join('');
}

/** Render deployed Clash troops & flying arrow trails during IN_BATTLE. */
export function renderDeployedBattleTroops(
  points: readonly TapPoint[],
  isSafe: (pt: TapPoint) => boolean,
): string {
  const parts: string[] = [];
  const targetX = 525;
  const targetY = 278;

  points.forEach((pt, idx) => {
    if (!isSafe(pt)) return;
    // Arrow/charge trail toward enemy Town Hall
    const midX = Math.round((pt.x + targetX) / 2);
    const midY = Math.round((pt.y + targetY) / 2) - 22;
    if (idx % 2 === 1) {
      parts.push(
        `<path d="M ${pt.x} ${pt.y - 6} Q ${midX} ${midY} ${targetX} ${targetY}" fill="none" stroke="#FEF08A" stroke-opacity="0.55" stroke-width="1.4" stroke-dasharray="5 5"/>`,
      );
    }

    // Cycle Barbarian, Archer, Giant, Goblin sprites scaled cleanly for battlefield
    const kind = idx % 4;
    if (kind === 0) parts.push(renderBarbarian(pt.x, pt.y - 4, 0.56));
    else if (kind === 1) parts.push(renderArcher(pt.x, pt.y - 4, 0.56));
    else if (kind === 2) parts.push(renderGiant(pt.x, pt.y - 6, 0.52));
    else parts.push(renderGoblin(pt.x, pt.y - 4, 0.56));
  });

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Beveled wood/stone HUD banners & resource icons
// ---------------------------------------------------------------------------

export function renderBeveledPlaque(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  borderOuter = '#5C3E20',
  borderInner = '#C49A6C',
): string {
  return (
    `<rect x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="9" fill="${borderOuter}"/>` +
    `<rect x="${x - 1.5}" y="${y - 1.5}" width="${w + 3}" height="${h + 3}" rx="7.5" fill="${borderInner}"/>` +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}"/>`
  );
}

export function renderResourceIcon(
  cx: number,
  cy: number,
  kind: 'gold' | 'elixir' | 'dark' | 'gem' | 'trophy',
): string {
  switch (kind) {
    case 'gold':
      return (
        `<circle cx="${cx}" cy="${cy}" r="6.5" fill="#FACC15" stroke="#854D0E" stroke-width="1.3"/>` +
        `<circle cx="${cx - 1.5}" cy="${cy - 1.5}" r="2" fill="#FEF9C3"/>`
      );
    case 'elixir':
      return (
        `<path d="M ${cx} ${cy - 7} C ${cx + 6} ${cy - 1} ${cx + 6} ${cy + 6} ${cx} ${cy + 6.5} C ${cx - 6} ${cy + 6} ${cx - 6} ${cy - 1} ${cx} ${cy - 7} Z" fill="${PALETTE.PURPLE}" stroke="#581C87" stroke-width="1.2"/>` +
        `<circle cx="${cx - 1.5}" cy="${cy + 1}" r="1.6" fill="#F5D0FE"/>`
      );
    case 'dark':
      return (
        `<path d="M ${cx} ${cy - 7} C ${cx + 5.5} ${cy - 1} ${cx + 5.5} ${cy + 6} ${cx} ${cy + 6.5} C ${cx - 5.5} ${cy + 6} ${cx - 5.5} ${cy - 1} ${cx} ${cy - 7} Z" fill="#4C1D95" stroke="#C4B5FD" stroke-width="1.1"/>`
      );
    case 'gem':
      return (
        `<polygon points="${cx},${cy - 7} ${cx + 6},${cy} ${cx},${cy + 7} ${cx - 6},${cy}" fill="${PALETTE.GREEN}" stroke="#14532D" stroke-width="1.2"/>` +
        `<polygon points="${cx},${cy - 4} ${cx + 2.5},${cy} ${cx},${cy + 2} ${cx - 2.5},${cy}" fill="#86EFAC"/>`
      );
    case 'trophy':
      return (
        `<path d="M ${cx - 5} ${cy - 5} H ${cx + 5} L ${cx + 3.5} ${cy + 2} H ${cx - 3.5} Z" fill="${PALETTE.ORANGE}" stroke="#78350F" stroke-width="1"/>` +
        `<rect x="${cx - 1.5}" y="${cy + 2}" width="3" height="3" fill="#D97706"/>` +
        `<rect x="${cx - 4}" y="${cy + 5}" width="8" height="2" rx="0.5" fill="#92400E"/>`
      );
  }
}
