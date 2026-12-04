/**
 * Stylized Clash-of-Clans SVG -> PNG renderer for RaidLedger (PRD §6.1–§6.4).
 * Uses @resvg/resvg-js with loadSystemFonts: false for fast, deterministic cross-OS rendering.
 * Every anchor point has a solid >=16x16 px pad in its exact PALETTE colour, and all decorative
 * art stays clear of anchor points, OCR regions, indicators, and forbidden points.
 */
import { Resvg } from '@resvg/resvg-js';
import {
  BUTTONS,
  COLLECTOR_RECTS,
  DIGIT_FONT,
  FRAME_H,
  FRAME_W,
  GLYPH_ADVANCE,
  GLYPH_CELL,
  OCR_REGIONS,
  PALETTE,
  SPELLS_RECT,
  TROPHY_SIGN_RECT,
  type Digit,
} from '../../shared/game-contract';
import type { RegionId } from '../../shared/types';
import type { BaseState } from './prng';
import type { GameState, OverlayId, TapPoint, VillageState } from './state';

// ---------------------------------------------------------------------------
// Tiny 3x5 pixel vector font for decorative UI labels (zero system-font deps)
// ---------------------------------------------------------------------------

const MINI_FONT: Record<string, readonly [string, string, string, string, string]> = {
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'],
  D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  K: ['101', '101', '110', '101', '101'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'],
  N: ['110', '101', '101', '101', '101'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  V: ['101', '101', '101', '101', '010'],
  W: ['101', '101', '111', '111', '101'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  '0': ['111', '101', '101', '101', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '5': ['111', '100', '111', '001', '111'],
  '.': ['000', '000', '000', '000', '010'],
  '?': ['110', '001', '010', '000', '010'],
  '!': ['010', '010', '010', '000', '010'],
  ' ': ['000', '000', '000', '000', '000'],
};

function renderMiniLabel(text: string, x: number, y: number, cell: number, fill: string): string {
  const upper = text.toUpperCase();
  const parts: string[] = [];
  const step = cell * 4;
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i]!;
    const rows = MINI_FONT[ch];
    if (!rows) continue;
    const gx = x + i * step;
    for (let r = 0; r < 5; r++) {
      const row = rows[r]!;
      for (let c = 0; c < 3; c++) {
        if (row[c] === '1') {
          parts.push(`<rect x="${gx + c * cell}" y="${y + r * cell}" width="${cell}" height="${cell}" fill="${fill}"/>`);
        }
      }
    }
  }
  return parts.join('');
}

function renderCenteredMiniLabel(text: string, rectX: number, rectW: number, y: number, cell: number, fill: string): string {
  const width = text.length > 0 ? text.length * cell * 4 - cell : 0;
  const startX = Math.round(rectX + (rectW - width) / 2);
  return renderMiniLabel(text, startX, y, cell, fill);
}

// ---------------------------------------------------------------------------
// PRD §6.4 Bitmap OCR digits (3x5, 6x6 px cells, 24 px advance, WHITE)
// ---------------------------------------------------------------------------

function renderOcrNumber(regionId: RegionId, value: number): string {
  const region = OCR_REGIONS[regionId];
  const clamped = Math.max(0, Math.floor(value));
  const str = String(clamped).slice(0, region.maxDigits);
  const rects: string[] = [];
  for (let slot = 0; slot < str.length; slot++) {
    const d = str[slot] as Digit;
    const rows = DIGIT_FONT[d];
    const gx = region.x + GLYPH_ADVANCE * slot;
    for (let r = 0; r < 5; r++) {
      const row = rows[r]!;
      for (let c = 0; c < 3; c++) {
        if (row[c] === '1') {
          rects.push(
            `<rect x="${gx + c * GLYPH_CELL}" y="${region.y + r * GLYPH_CELL}" width="${GLYPH_CELL}" height="${GLYPH_CELL}" fill="${PALETTE.WHITE}"/>`,
          );
        }
      }
    }
  }
  return rects.join('');
}

// ---------------------------------------------------------------------------
// Reusable stylized CoC art primitives
// ---------------------------------------------------------------------------

function renderPineTree(cx: number, cy: number, scale = 1): string {
  const r1 = Math.round(16 * scale);
  const r2 = Math.round(12 * scale);
  return (
    `<ellipse cx="${cx}" cy="${cy + Math.round(14 * scale)}" rx="${r1}" ry="${Math.round(7 * scale)}" fill="#355720"/>` +
    `<polygon points="${cx},${cy - Math.round(22 * scale)} ${cx - r1},${cy + Math.round(6 * scale)} ${cx + r1},${cy + Math.round(6 * scale)}" fill="#2D5A27"/>` +
    `<polygon points="${cx},${cy - Math.round(30 * scale)} ${cx - r2},${cy - Math.round(4 * scale)} ${cx + r2},${cy - Math.round(4 * scale)}" fill="#3A7231"/>`
  );
}

function renderResourceDot(cx: number, cy: number, color: string): string {
  return `<circle cx="${cx}" cy="${cy}" r="6" fill="${color}" stroke="#0F0F0F" stroke-width="1.5"/>`;
}

function renderEnemyBaseArt(base: BaseState | null, underSiege: boolean): string {
  const collectorsFull = base?.collectorsFull ?? 0;
  const wallFill = '#9A8C7A';
  const wallStroke = '#5E5346';
  const parts: string[] = [];

  // Fortified perimeter walls strictly within x=390..650, y=195..425 (far from (700,150) GRASS anchor)
  parts.push(
    `<rect x="395" y="200" width="240" height="210" rx="8" fill="#537E34" stroke="${wallFill}" stroke-width="10"/>`,
    `<rect x="395" y="200" width="240" height="210" rx="8" fill="none" stroke="${wallStroke}" stroke-width="2"/>`,
  );

  // Inner courtyard stone pad
  parts.push(`<rect x="445" y="245" width="140" height="120" rx="6" fill="#7D7362" opacity="0.55"/>`);

  // Enemy Town Hall in centre (475..555, 265..345)
  parts.push(
    `<rect x="478" y="275" width="74" height="62" rx="4" fill="#B58E63" stroke="#4D3720" stroke-width="2"/>`,
    `<polygon points="472,278 515,244 558,278" fill="#B33B2E" stroke="#5A1C15" stroke-width="2"/>`,
    `<rect x="507" y="309" width="16" height="28" fill="#4D3720"/>`,
    `<polygon points="505,252 515,232 525,252" fill="#E8B84B"/>`,
  );

  // Corner defense towers
  const towers: [number, number][] = [
    [418, 222],
    [612, 222],
    [418, 386],
    [612, 386],
  ];
  for (const [tx, ty] of towers) {
    parts.push(
      `<rect x="${tx - 14}" y="${ty - 14}" width="28" height="28" rx="4" fill="#7B6B58" stroke="#3D342A" stroke-width="2"/>`,
      `<circle cx="${tx}" cy="${ty}" r="7" fill="#3B3B3B"/>`,
    );
  }

  // Three visual collectors on the enemy base tinted purple (full) or grey (empty)
  const collectorPos: [number, number][] = [
    [440, 305],
    [590, 305],
    [515, 380],
  ];
  collectorPos.forEach(([cx, cy], idx) => {
    const fill = idx < collectorsFull ? PALETTE.PURPLE : PALETTE.GREY;
    parts.push(
      `<rect x="${cx - 14}" y="${cy - 14}" width="28" height="28" rx="4" fill="#4A423A" stroke="#221E1A" stroke-width="1.5"/>`,
      `<circle cx="${cx}" cy="${cy}" r="9" fill="${fill}"/>`,
    );
  });

  if (underSiege) {
    // Stylized battle sparks & smoke plumes inside the compound
    parts.push(
      `<circle cx="465" cy="260" r="14" fill="#E8A33D" opacity="0.65"/>`,
      `<circle cx="565" cy="340" r="16" fill="#D9453B" opacity="0.6"/>`,
      `<circle cx="515" cy="290" r="10" fill="#FFE082" opacity="0.75"/>`,
    );
  }

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Individual screen renderers (PRD §6.2)
// ---------------------------------------------------------------------------

function renderHomeSvg(village: VillageState): string {
  const parts: string[] = [];

  // Lush meadow background + subtle mowed bands (non-overlapping with buttons/HUD)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.GRASS}"/>`);
  for (let i = 0; i < 12; i += 2) {
    parts.push(`<rect x="${i * 80}" y="48" width="80" height="492" fill="#558235" opacity="0.45"/>`);
  }

  // Border pine trees (clear of buttons y>=450 and top HUD y<48)
  const trees: [number, number][] = [
    [40, 95], [90, 82], [910, 95], [860, 82],
    [45, 220], [915, 220], [45, 355], [915, 355],
    [130, 140], [830, 140],
  ];
  for (const [tx, ty] of trees) parts.push(renderPineTree(tx, ty, 1));

  // Village stone paths & wall ring (y=115..410, x=230..730; avoid WHITE near (300,250))
  parts.push(
    `<rect x="240" y="120" width="480" height="285" rx="14" fill="#4E7831" stroke="#A69780" stroke-width="10"/>`,
    `<rect x="240" y="120" width="480" height="285" rx="14" fill="none" stroke="#6E6251" stroke-width="2"/>`,
    `<rect x="466" y="130" width="28" height="265" fill="#9E8E72" opacity="0.7"/>`,
    `<rect x="255" y="248" width="450" height="26" fill="#9E8E72" opacity="0.7"/>`,
  );

  // Town Hall (centre)
  parts.push(
    `<rect x="430" y="210" width="100" height="84" rx="6" fill="#C49A6C" stroke="#5A3E24" stroke-width="3"/>`,
    `<polygon points="420,214 480,165 540,214" fill="#C44233" stroke="#6B2017" stroke-width="3"/>`,
    `<rect x="468" y="252" width="24" height="42" fill="#4A321C"/>`,
    `<polygon points="468,175 480,148 492,175" fill="#F2C14E"/>`,
  );

  // Gold Storage (top-left of compound)
  parts.push(
    `<rect x="285" y="150" width="68" height="58" rx="6" fill="#8B6843" stroke="#4D3720" stroke-width="2"/>`,
    `<ellipse cx="319" cy="176" rx="22" ry="15" fill="#E8B83D"/>`,
  );

  // Elixir Storage (top-right of compound)
  parts.push(
    `<rect x="605" y="150" width="68" height="58" rx="6" fill="#6F5E7A" stroke="#3A2D42" stroke-width="2"/>`,
    `<circle cx="639" cy="178" r="20" fill="${PALETTE.PURPLE}" opacity="0.9"/>`,
  );

  // Army Camp (bottom-left of compound)
  parts.push(
    `<rect x="280" y="315" width="90" height="65" rx="8" fill="#7D6B52" stroke="#4A3D2C" stroke-width="2"/>`,
    `<circle cx="325" cy="347" r="11" fill="#E87A30"/>`,
    `<circle cx="302" cy="338" r="5" fill="#F2C14E"/>`,
    `<circle cx="348" cy="338" r="5" fill="#F2C14E"/>`,
    `<circle cx="310" cy="362" r="5" fill="#4A7BD0"/>`,
    `<circle cx="340" cy="362" r="5" fill="#4A7BD0"/>`,
  );

  // Barracks & Dark Drill (bottom-right of compound)
  parts.push(
    `<rect x="590" y="315" width="90" height="65" rx="6" fill="#8A5A3A" stroke="#4A2E1B" stroke-width="2"/>`,
    `<polygon points="585,320 635,292 685,320" fill="#5D4037"/>`,
  );

  // Top HUD bar (0,0,960,48) INK — anchor (950,24) INK stays untouched!
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="48" fill="${PALETTE.INK}"/>`);
  parts.push(
    renderResourceDot(10, 24, '#F2C14E'),
    renderResourceDot(210, 24, PALETTE.PURPLE),
    renderResourceDot(410, 24, '#5A4A66'),
    renderResourceDot(610, 24, PALETTE.GREEN),
    renderResourceDot(770, 24, PALETTE.ORANGE),
  );
  parts.push(
    renderOcrNumber('home.gold', village.gold),
    renderOcrNumber('home.elixir', village.elixir),
    renderOcrNumber('home.dark', village.dark),
    renderOcrNumber('home.gems', village.gems),
    renderOcrNumber('home.trophies', village.trophies),
  );

  // Buttons: HOME_ATTACK (ORANGE), HOME_ARMY (BLUE), HOME_WALL (BROWN)
  // Labels sit at y=456..466, leaving solid >=28px pad around anchor y=480!
  const atk = BUTTONS.HOME_ATTACK.rect;
  const army = BUTTONS.HOME_ARMY.rect;
  const wall = BUTTONS.HOME_WALL.rect;
  parts.push(
    `<rect x="${atk.x}" y="${atk.y}" width="${atk.w}" height="${atk.h}" rx="6" fill="${PALETTE.ORANGE}" stroke="#7A4F10" stroke-width="2"/>`,
    renderCenteredMiniLabel('ATTACK', atk.x, atk.w, atk.y + 6, 2, PALETTE.INK),
    `<rect x="${army.x}" y="${army.y}" width="${army.w}" height="${army.h}" rx="6" fill="${PALETTE.BLUE}" stroke="#1E3F7A" stroke-width="2"/>`,
    renderCenteredMiniLabel('ARMY', army.x, army.w, army.y + 6, 2, PALETTE.WHITE),
    `<rect x="${wall.x}" y="${wall.y}" width="${wall.w}" height="${wall.h}" rx="6" fill="${PALETTE.BROWN}" stroke="#4A2E14" stroke-width="2"/>`,
    renderCenteredMiniLabel('WALL', wall.x, wall.w, wall.y + 6, 2, PALETTE.CREAM),
  );

  return parts.join('');
}

function renderArmySvg(village: VillageState): string {
  const parts: string[] = [];

  // Dimmed village backdrop (avoiding HOME/NIGHT/SKY/INK/MATCH_FOUND anchors)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#2E4224"/>`);
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="48" fill="#141C12"/>`);

  // Cream panel (80,60,800,420) — anchor (480,100) CREAM stays solid!
  parts.push(
    `<rect x="80" y="60" width="800" height="420" rx="10" fill="${PALETTE.CREAM}" stroke="#6B4F30" stroke-width="5"/>`,
    renderMiniLabel('ARMY CAMP', 110, 76, 2, '#5A3E24'),
  );

  // Army-% plate (110,105,100,40) INK + OCR army.percent at (120,110)
  parts.push(
    `<rect x="110" y="105" width="100" height="40" rx="4" fill="${PALETTE.INK}"/>`,
    renderOcrNumber('army.percent', village.armyPercent),
  );

  // Spells indicator (300,105,40,40) — GREEN if spellsReady else GREY
  const spellColor = village.spellsReady ? PALETTE.GREEN : PALETTE.GREY;
  parts.push(
    `<rect x="${SPELLS_RECT.x}" y="${SPELLS_RECT.y}" width="${SPELLS_RECT.w}" height="${SPELLS_RECT.h}" rx="4" fill="${spellColor}" stroke="#3A3A3A" stroke-width="2"/>`,
    renderMiniLabel('SPELLS', 352, 120, 2, '#5A3E24'),
  );

  // Progress bar for armyPercent (y=165..185, clear of (480,100) and (300,250))
  const barW = Math.round((740 * Math.max(0, Math.min(100, village.armyPercent))) / 100);
  parts.push(
    `<rect x="110" y="165" width="740" height="18" rx="4" fill="#D5C8AE" stroke="#8C7A5B" stroke-width="1.5"/>`,
    `<rect x="110" y="165" width="${barW}" height="18" rx="4" fill="${PALETTE.GREEN}"/>`,
  );

  // Stylized troop cards (tan fill #E3D6BC — never WHITE near (300,250)!)
  const troops = [
    { name: 'BARB', x: 110, accent: '#E8A33D' },
    { name: 'ARCH', x: 295, accent: '#D9458C' },
    { name: 'GIANT', x: 480, accent: '#8B5A2B' },
    { name: 'WALLB', x: 665, accent: '#5A6B7C' },
  ];
  for (const t of troops) {
    parts.push(
      `<rect x="${t.x}" y="210" width="165" height="160" rx="8" fill="#E3D6BC" stroke="#A69374" stroke-width="2"/>`,
      `<circle cx="${t.x + 82}" cy="272" r="32" fill="${t.accent}" stroke="#4A3820" stroke-width="2"/>`,
      renderCenteredMiniLabel(t.name, t.x, 165, 330, 3, '#3D2E1E'),
    );
  }

  // ARMY_TRAIN (640,400,200,60) GREEN — anchor (740,430) GREEN stays solid!
  const train = BUTTONS.ARMY_TRAIN.rect;
  parts.push(
    `<rect x="${train.x}" y="${train.y}" width="${train.w}" height="${train.h}" rx="6" fill="${PALETTE.GREEN}" stroke="#1F6334" stroke-width="2"/>`,
    renderCenteredMiniLabel('TRAIN ARMY', train.x, train.w, train.y + 6, 2, PALETTE.WHITE),
  );

  // ARMY_CLOSE (840,70,30,30) RED — anchor (855,85) RED stays 100% solid!
  const close = BUTTONS.ARMY_CLOSE.rect;
  parts.push(
    `<rect x="${close.x}" y="${close.y}" width="${close.w}" height="${close.h}" rx="3" fill="${PALETTE.RED}" stroke="#7A1D17" stroke-width="2"/>`,
  );

  return parts.join('');
}

function renderSearchingSvg(): string {
  const parts: string[] = [];

  // Full SKY background — anchor (60,60) SKY stays untouched!
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.SKY}"/>`);

  // Decorative background clouds strictly clear of (60,60) and (300,250)
  parts.push(
    `<ellipse cx="180" cy="140" rx="70" ry="26" fill="#E3EFF7"/>`,
    `<ellipse cx="770" cy="150" rx="85" ry="28" fill="#E3EFF7"/>`,
    `<ellipse cx="780" cy="410" rx="75" ry="24" fill="#E3EFF7"/>`,
    `<ellipse cx="190" cy="420" rx="65" ry="22" fill="#E3EFF7"/>`,
  );

  // Main white cloud rect (380,240,200,60) WHITE — anchor (480,270) WHITE stays solid!
  parts.push(
    `<ellipse cx="420" cy="240" rx="40" ry="24" fill="${PALETTE.WHITE}"/>`,
    `<ellipse cx="480" cy="232" rx="52" ry="30" fill="${PALETTE.WHITE}"/>`,
    `<ellipse cx="540" cy="240" rx="40" ry="24" fill="${PALETTE.WHITE}"/>`,
    `<rect x="380" y="240" width="200" height="60" rx="14" fill="${PALETTE.WHITE}"/>`,
  );

  // "SEARCHING..." banner below y=320
  parts.push(
    `<rect x="355" y="340" width="250" height="44" rx="22" fill="#2F5B88"/>`,
    renderCenteredMiniLabel('SEARCHING...', 355, 250, 355, 3, PALETTE.WHITE),
  );

  return parts.join('');
}

function renderMatchFoundSvg(base: BaseState | null): string {
  const parts: string[] = [];

  // Dark forest surround (NOT INK at (480,22)!)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#446E2C"/>`);

  // FIELD (300,100,480,400) GRASS — anchor (700,150) GRASS stays completely clear!
  const field = BUTTONS.FIELD.rect;
  parts.push(
    `<rect x="${field.x}" y="${field.y}" width="${field.w}" height="${field.h}" fill="${PALETTE.GRASS}" stroke="#355720" stroke-width="3"/>`,
  );
  // Subtle perimeter deploy border (dashed, inset 4px, clear of (700,150))
  parts.push(
    `<rect x="${field.x + 6}" y="${field.y + 6}" width="${field.w - 12}" height="${field.h - 12}" fill="none" stroke="#6FA14A" stroke-width="1.5" stroke-dasharray="6 6"/>`,
  );

  // Enemy base art strictly inside x=395..635, y=200..410 (distance from (700,150) > 80px!)
  parts.push(renderEnemyBaseArt(base, false));

  // Loot panel (20,60,260,170) INK — anchor (30,70) INK stays solid!
  parts.push(`<rect x="20" y="60" width="260" height="170" rx="6" fill="${PALETTE.INK}"/>`);
  parts.push(
    renderResourceDot(30, 90, '#F2C14E'),
    renderResourceDot(30, 140, PALETTE.PURPLE),
    renderResourceDot(30, 190, '#5A4A66'),
  );
  parts.push(
    renderOcrNumber('match.gold', base?.gold ?? 0),
    renderOcrNumber('match.elixir', base?.elixir ?? 0),
    renderOcrNumber('match.dark', base?.dark ?? 0),
  );

  // Collectors panel (20,240,260,60) INK + three 50x50 squares
  const collectorsFull = base?.collectorsFull ?? 0;
  parts.push(`<rect x="20" y="240" width="260" height="60" rx="6" fill="${PALETTE.INK}"/>`);
  COLLECTOR_RECTS.forEach((r, idx) => {
    const fill = idx < collectorsFull ? PALETTE.PURPLE : PALETTE.GREY;
    parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="4" fill="${fill}"/>`);
  });

  // MATCH_NEXT (800,380,140,70) ORANGE — anchor (870,415) ORANGE stays solid!
  const nextBtn = BUTTONS.MATCH_NEXT.rect;
  parts.push(
    `<rect x="${nextBtn.x}" y="${nextBtn.y}" width="${nextBtn.w}" height="${nextBtn.h}" rx="6" fill="${PALETTE.ORANGE}" stroke="#7A4F10" stroke-width="2"/>`,
    renderCenteredMiniLabel('NEXT', nextBtn.x, nextBtn.w, nextBtn.y + 7, 2, PALETTE.INK),
  );

  // MATCH_END (20,460,140,60) RED — anchor (90,490) RED stays solid!
  const endBtn = BUTTONS.MATCH_END.rect;
  parts.push(
    `<rect x="${endBtn.x}" y="${endBtn.y}" width="${endBtn.w}" height="${endBtn.h}" rx="6" fill="${PALETTE.RED}" stroke="#7A1D17" stroke-width="2"/>`,
    renderCenteredMiniLabel('END', endBtn.x, endBtn.w, endBtn.y + 6, 2, PALETTE.WHITE),
  );

  return parts.join('');
}

function isNearProtectedInBattlePoint(pt: TapPoint): boolean {
  const protectedPts: [number, number][] = [
    [700, 150],
    [90, 490],
    [480, 22],
    [30, 70],
    [870, 415],
  ];
  return protectedPts.some(([px, py]) => Math.abs(pt.x - px) < 22 && Math.abs(pt.y - py) < 22);
}

function renderInBattleSvg(state: GameState): string {
  const parts: string[] = [];

  // Whole background GRASS — no INK at (30,70), no ORANGE at (870,415), solid GRASS at (700,150)!
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.GRASS}"/>`);

  // Enemy base under siege
  parts.push(renderEnemyBaseArt(state.battleBase, true));

  // Deployed troop dots (avoiding protected anchor coordinates)
  for (const pt of state.battleDeployPoints) {
    if (isNearProtectedInBattlePoint(pt)) continue;
    parts.push(
      `<circle cx="${pt.x}" cy="${pt.y}" r="7" fill="#F2C14E" stroke="#3D260A" stroke-width="2"/>`,
      `<circle cx="${pt.x}" cy="${pt.y}" r="2.5" fill="#D9453B"/>`,
    );
  }

  // Timer bar (380,10,200,24) INK — anchor (480,22) INK stays solid!
  parts.push(`<rect x="380" y="10" width="200" height="24" rx="4" fill="${PALETTE.INK}"/>`);
  parts.push(renderMiniLabel('BATTLE', 392, 17, 2, '#E8A33D'));

  // BATTLE_SURRENDER (20,460,140,60) RED — anchor (90,490) RED stays solid!
  const surr = BUTTONS.BATTLE_SURRENDER.rect;
  parts.push(
    `<rect x="${surr.x}" y="${surr.y}" width="${surr.w}" height="${surr.h}" rx="6" fill="${PALETTE.RED}" stroke="#7A1D17" stroke-width="2"/>`,
    renderCenteredMiniLabel('SURRENDER', surr.x, surr.w, surr.y + 6, 2, PALETTE.WHITE),
  );

  return parts.join('');
}

function renderStarSvg(cx: number, cy: number, lit: boolean): string {
  const fill = lit ? '#F4C430' : '#453D63';
  const stroke = lit ? '#A87C0C' : '#231D36';
  const pts = [
    [0, -24], [7, -8], [24, -6], [11, 5], [15, 22],
    [0, 13], [-15, 22], [-11, 5], [-24, -6], [-7, -8],
  ]
    .map(([dx, dy]) => `${cx + dx!},${cy + dy!}`)
    .join(' ');
  return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
}

function renderBattleEndSvg(state: GameState): string {
  const res = state.lastBattleResult ?? {
    destruction: 0,
    stars: 0,
    gold: 0,
    elixir: 0,
    dark: 0,
    trophiesDelta: 0,
  };
  const parts: string[] = [];

  // Full NIGHT background — anchor (40,40) NIGHT stays untouched!
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.NIGHT}"/>`);

  // Subtle decorative border card (fill NIGHT so OCR sits on NIGHT!)
  parts.push(`<rect x="260" y="120" width="440" height="295" rx="12" fill="${PALETTE.NIGHT}" stroke="#4C4270" stroke-width="2"/>`);

  // Three stars banner across top (y=75)
  parts.push(
    renderStarSvg(415, 78, res.stars >= 1),
    renderStarSvg(480, 68, res.stars >= 2),
    renderStarSvg(545, 78, res.stars >= 3),
  );

  // Decorative labels to the left of OCR regions (ending well left of x=390)
  parts.push(
    renderMiniLabel('STARS', 300, 150, 2, '#B5ABC9'),
    renderMiniLabel('GOLD', 300, 210, 2, '#F2C14E'),
    renderMiniLabel('ELIXIR', 300, 260, 2, PALETTE.PURPLE),
    renderMiniLabel('DARK', 300, 310, 2, '#9A8AB5'),
    renderMiniLabel('TROPH', 300, 360, 2, '#E8A33D'),
  );

  // OCR regions: end.stars, end.gold, end.elixir, end.dark, end.trophies
  parts.push(
    renderOcrNumber('end.stars', res.stars),
    renderOcrNumber('end.gold', res.gold),
    renderOcrNumber('end.elixir', res.elixir),
    renderOcrNumber('end.dark', res.dark),
    renderOcrNumber('end.trophies', Math.abs(res.trophiesDelta)),
  );

  // trophySign indicator square (390,355,20,20): GREEN (+) or RED (-)
  const signColor = res.trophiesDelta >= 0 ? PALETTE.GREEN : PALETTE.RED;
  parts.push(
    `<rect x="${TROPHY_SIGN_RECT.x}" y="${TROPHY_SIGN_RECT.y}" width="${TROPHY_SIGN_RECT.w}" height="${TROPHY_SIGN_RECT.h}" fill="${signColor}"/>`,
  );

  // END_RETURN_HOME (390,440,180,60) GREEN — anchor (480,470) GREEN stays solid!
  const btn = BUTTONS.END_RETURN_HOME.rect;
  parts.push(
    `<rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="6" fill="${PALETTE.GREEN}" stroke="#1F6334" stroke-width="2"/>`,
    renderCenteredMiniLabel('RETURN HOME', btn.x, btn.w, btn.y + 6, 2, PALETTE.WHITE),
  );

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Popup overlays drawn over the active screen (PRD §6.2)
// ---------------------------------------------------------------------------

function renderOverlaySvg(overlay: OverlayId): string {
  const parts: string[] = [];

  // Subtle dark scrim outside modal (does not touch modal anchors)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#000000" opacity="0.35"/>`);

  // Modal container (280,170,400,200) WHITE — anchor (300,250) WHITE stays solid!
  parts.push(
    `<rect x="284" y="174" width="400" height="200" rx="8" fill="#000000" opacity="0.3"/>`,
    `<rect x="280" y="170" width="400" height="200" rx="8" fill="${PALETTE.WHITE}" stroke="#333333" stroke-width="2"/>`,
  );

  if (overlay === 'CONNECTION_LOST') {
    const btn = BUTTONS.POPUP_RELOAD.rect;
    parts.push(
      // Title bar (280,170,400,40) RED — anchor (480,190) RED stays solid!
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.RED}"/>`,
      renderMiniLabel('CONNECTION LOST', 294, 185, 2, PALETTE.WHITE),
      renderMiniLabel('TAP RELOAD TO RECONNECT', 330, 240, 2, '#333333'),
      // RELOAD button (400,300,160,50) GREEN — anchor (480,325) GREEN stays solid!
      `<rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('RELOAD', btn.x, btn.w, btn.y + 4, 2, PALETTE.WHITE),
    );
  } else if (overlay === 'RELOAD_POPUP') {
    const btn = BUTTONS.POPUP_RELOAD.rect;
    parts.push(
      // Title bar (280,170,400,40) BLUE — anchor (480,190) BLUE stays solid!
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.BLUE}"/>`,
      renderMiniLabel('OUT OF SYNC', 294, 185, 2, PALETTE.WHITE),
      renderMiniLabel('CLIENT RELOAD REQUIRED', 330, 240, 2, '#333333'),
      // RELOAD button (400,300,160,50) GREEN — anchor (480,325) GREEN stays solid!
      `<rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('RELOAD', btn.x, btn.w, btn.y + 4, 2, PALETTE.WHITE),
    );
  } else {
    // GEM_CONFIRM: title bar TEAL, CONFIRM (300,300,160,50) GREEN, CANCEL (500,300,160,50) RED
    // Gap at (480,325) is WHITE! Anchor (300,250) is WHITE!
    const confirmBtn = BUTTONS.GEM_CONFIRM.rect;
    const cancelBtn = BUTTONS.GEM_CANCEL.rect;
    parts.push(
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.TEAL}"/>`,
      renderMiniLabel('FINISH FOR 25 GEMS?', 294, 185, 2, PALETTE.WHITE),
      renderMiniLabel('SPEND 25 GEMS NOW?', 340, 240, 2, '#333333'),
      `<rect x="${confirmBtn.x}" y="${confirmBtn.y}" width="${confirmBtn.w}" height="${confirmBtn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('CONFIRM', confirmBtn.x, confirmBtn.w, confirmBtn.y + 4, 2, PALETTE.WHITE),
      `<rect x="${cancelBtn.x}" y="${cancelBtn.y}" width="${cancelBtn.w}" height="${cancelBtn.h}" rx="5" fill="${PALETTE.RED}"/>`,
      renderCenteredMiniLabel('CANCEL', cancelBtn.x, cancelBtn.w, cancelBtn.y + 4, 2, PALETTE.WHITE),
    );
  }

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function renderScreenSvg(state: GameState, village: VillageState): string {
  let body: string;
  switch (state.screen) {
    case 'HOME':
      body = renderHomeSvg(village);
      break;
    case 'ARMY':
      body = renderArmySvg(village);
      break;
    case 'SEARCHING':
      body = renderSearchingSvg();
      break;
    case 'MATCH_FOUND':
      body = renderMatchFoundSvg(state.currentBase);
      break;
    case 'IN_BATTLE':
      body = renderInBattleSvg(state);
      break;
    case 'BATTLE_END':
      body = renderBattleEndSvg(state);
      break;
  }

  const overlay = state.overlay ? renderOverlaySvg(state.overlay) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${FRAME_W}" height="${FRAME_H}" viewBox="0 0 ${FRAME_W} ${FRAME_H}">${body}${overlay}</svg>`;
}

export function renderScreenPng(state: GameState, village: VillageState): Buffer {
  const svg = renderScreenSvg(state, village);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: FRAME_W },
    font: { loadSystemFonts: false },
  });
  return Buffer.from(resvg.render().asPng());
}
