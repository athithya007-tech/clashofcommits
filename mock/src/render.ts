/**
 * Real-Sprite Clash of Clans SVG -> PNG renderer for RaidLedger (PRD §6.1–§6.4).
 * Composites authentic Clash of Clans PNG sprites (cached Base64 via mock/src/sprites.ts)
 * inside @resvg/resvg-js (`loadSystemFonts: false`, zero runtime network calls).
 *
 * STRICT CONTRACT ORDERING:
 *   1. Terrain & real-sprite isometric bases (mock/src/art.ts)
 *   2. Beveled wood/stone HUD plaques, troop cards & character sprites
 *   3. Exact PRD §6.1–§6.5 anchor pads, indicators, buttons, and 6x6 bitmap OCR digits LAST on top.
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
import {
  renderBeveledPlaque,
  renderDeployedBattleTroops,
  renderEnemyIsometricBase,
  renderHomeIsometricVillage,
  renderPineTree,
  renderResourceIcon,
  renderRock,
} from './art';
import { spriteAt } from './sprites';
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

/** Paint a guaranteed >=16x16 solid anchor pad centered on (cx, cy). */
function anchorPad(cx: number, cy: number, color: string, size = 16): string {
  const half = Math.floor(size / 2);
  return `<rect x="${cx - half}" y="${cy - half}" width="${size}" height="${size}" fill="${color}"/>`;
}

// ---------------------------------------------------------------------------
// Individual screen renderers (PRD §6.2)
// ---------------------------------------------------------------------------

function renderHomeSvg(village: VillageState): string {
  const parts: string[] = [];

  // 1. Lush meadow backdrop + real-sprite isometric Clash village
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.GRASS}"/>`);
  parts.push(renderHomeIsometricVillage());

  // 2. Beveled Clash dark-wood trim beneath the top HUD bar (y=48..55)
  parts.push(
    `<rect x="0" y="48" width="${FRAME_W}" height="5" fill="#7C542B"/>`,
    `<rect x="0" y="53" width="${FRAME_W}" height="2" fill="#3D2610"/>`,
  );

  // 3. CONTRACT LAYER LAST: Top HUD bar (0,0,960,48) INK + real resource icons + OCR + anchor (950,24)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="48" fill="${PALETTE.INK}"/>`);
  parts.push(
    `<rect x="195" y="7" width="2" height="34" fill="#36322E"/>`,
    `<rect x="395" y="7" width="2" height="34" fill="#36322E"/>`,
    `<rect x="595" y="7" width="2" height="34" fill="#36322E"/>`,
    `<rect x="755" y="7" width="2" height="34" fill="#36322E"/>`,
    renderResourceIcon(10, 24, 'gold', 17),
    renderResourceIcon(210, 24, 'elixir', 17),
    renderResourceIcon(410, 24, 'dark', 17),
    renderResourceIcon(610, 24, 'gem', 17),
    renderResourceIcon(770, 24, 'trophy', 17),
  );
  parts.push(
    renderOcrNumber('home.gold', village.gold),
    renderOcrNumber('home.elixir', village.elixir),
    renderOcrNumber('home.dark', village.dark),
    renderOcrNumber('home.gems', village.gems),
    renderOcrNumber('home.trophies', village.trophies),
    anchorPad(950, 24, PALETTE.INK),
  );

  // Beveled Clash action buttons + labels strictly above anchor y=480 + guaranteed anchor pads
  const atk = BUTTONS.HOME_ATTACK.rect;
  const army = BUTTONS.HOME_ARMY.rect;
  const wall = BUTTONS.HOME_WALL.rect;
  parts.push(
    renderBeveledPlaque(atk.x, atk.y, atk.w, atk.h, PALETTE.ORANGE, '#5C3409', '#F7C97E'),
    renderCenteredMiniLabel('ATTACK', atk.x, atk.w, atk.y + 5, 2, PALETTE.INK),
    anchorPad(80, 480, PALETTE.ORANGE),

    renderBeveledPlaque(army.x, army.y, army.w, army.h, PALETTE.BLUE, '#1B3363', '#8AB4F8'),
    renderCenteredMiniLabel('ARMY', army.x, army.w, army.y + 5, 2, PALETTE.WHITE),
    anchorPad(240, 480, PALETTE.BLUE),

    renderBeveledPlaque(wall.x, wall.y, wall.w, wall.h, PALETTE.BROWN, '#3D240E', '#C49A6C'),
    renderCenteredMiniLabel('WALL', wall.x, wall.w, wall.y + 5, 2, PALETTE.CREAM),
    anchorPad(880, 480, PALETTE.BROWN),
  );

  return parts.join('');
}

function renderArmySvg(village: VillageState): string {
  const parts: string[] = [];

  // 1. Dimmed village backdrop behind modal (avoids HOME/NIGHT/SKY/INK/MATCH_FOUND anchors)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#2B3E22"/>`);
  parts.push(
    renderPineTree(36, 150, 0.9),
    renderPineTree(924, 150, 0.9),
    renderPineTree(36, 410, 0.9),
    renderPineTree(924, 410, 0.9),
    `<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#121A0E" opacity="0.48"/>`,
  );

  // 2. Beveled wooden Clash parchment panel (80,60,800,420) CREAM — anchor (480,100) CREAM stays solid!
  parts.push(
    renderBeveledPlaque(80, 60, 800, 420, PALETTE.CREAM, '#4E341B', '#B88A52'),
    renderMiniLabel('ARMY CAMP', 110, 74, 2, '#5A3E24'),
  );

  // Progress bar for armyPercent (y=164..184)
  const barW = Math.round((740 * Math.max(0, Math.min(100, village.armyPercent))) / 100);
  parts.push(
    `<rect x="110" y="164" width="740" height="20" rx="5" fill="#D5C7AC" stroke="#7A6547" stroke-width="2"/>`,
    `<rect x="112" y="166" width="${Math.max(0, barW - 4)}" height="16" rx="3" fill="${PALETTE.GREEN}"/>`,
  );

  // 3. Four beveled Clash troop cards showcasing real Barbarian, Archer, Giant, and Goblin PNGs
  // Warm tan card fill #E2D4B7 (never WHITE near (300,250)!)
  const cards = [
    { name: 'BARBARIAN', x: 110, badge: '#E8A33D', sprite: 'barbarian' as const, sz: 92 },
    { name: 'ARCHER', x: 295, badge: '#EC4899', sprite: 'archer' as const, sz: 92 },
    { name: 'GIANT', x: 480, badge: '#EA580C', sprite: 'giant' as const, sz: 96 },
    { name: 'GOBLIN', x: 665, badge: '#22C55E', sprite: 'goblin' as const, sz: 88 },
  ];
  for (const c of cards) {
    parts.push(
      renderBeveledPlaque(c.x, 206, 165, 168, '#E2D4B7', '#6E5536', '#C8B08A'),
      `<rect x="${c.x + 8}" y="214" width="149" height="114" rx="5" fill="#D4C3A1"/>`,
      `<circle cx="${c.x + 82}" cy="272" r="44" fill="${c.badge}" opacity="0.18"/>`,
      spriteAt(c.sprite, c.x + 82, 272, c.sz, c.sz),
      renderCenteredMiniLabel(c.name, c.x, 165, 344, 2, '#3D2A16'),
    );
  }

  // Real spell icons displayed cleanly to the right of the SPELLS label (far from (480,100)!)
  parts.push(
    spriteAt('rageSpell', 580, 125, 38, 38),
    spriteAt('lightningSpell', 626, 125, 38, 38),
  );

  // 4. CONTRACT LAYER LAST: anchor (480,100) CREAM, Army-% plate + OCR, Spells indicator, TRAIN, CLOSE
  parts.push(
    anchorPad(480, 100, PALETTE.CREAM, 20),
    `<rect x="110" y="105" width="100" height="40" rx="4" fill="${PALETTE.INK}"/>`,
    renderOcrNumber('army.percent', village.armyPercent),
  );

  const spellColor = village.spellsReady ? PALETTE.GREEN : PALETTE.GREY;
  parts.push(
    `<rect x="${SPELLS_RECT.x}" y="${SPELLS_RECT.y}" width="${SPELLS_RECT.w}" height="${SPELLS_RECT.h}" rx="4" fill="${spellColor}" stroke="#3A3A3A" stroke-width="2"/>`,
    renderMiniLabel('SPELLS', 352, 120, 2, '#5A3E24'),
  );

  const train = BUTTONS.ARMY_TRAIN.rect;
  parts.push(
    renderBeveledPlaque(train.x, train.y, train.w, train.h, PALETTE.GREEN, '#194D29', '#7AE099'),
    renderCenteredMiniLabel('TRAIN ARMY', train.x, train.w, train.y + 5, 2, PALETTE.WHITE),
    anchorPad(740, 430, PALETTE.GREEN),
  );

  const close = BUTTONS.ARMY_CLOSE.rect;
  parts.push(
    `<rect x="${close.x}" y="${close.y}" width="${close.w}" height="${close.h}" rx="3" fill="${PALETTE.RED}" stroke="#7A1D17" stroke-width="2"/>`,
    anchorPad(855, 85, PALETTE.RED),
  );

  return parts.join('');
}

function renderSearchingSvg(): string {
  const parts: string[] = [];

  // Full SKY background — anchor (60,60) SKY stays untouched!
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.SKY}"/>`);

  // Soft cloud banks (clear of (60,60) SKY and (300,250) SKY!)
  parts.push(
    `<ellipse cx="180" cy="145" rx="78" ry="26" fill="#E4F0F8"/>`,
    `<ellipse cx="220" cy="135" rx="48" ry="22" fill="#E4F0F8"/>`,
    `<ellipse cx="775" cy="150" rx="90" ry="28" fill="#E4F0F8"/>`,
    `<ellipse cx="735" cy="138" rx="52" ry="24" fill="#E4F0F8"/>`,
    `<ellipse cx="170" cy="425" rx="82" ry="26" fill="#DFECF6"/>`,
    `<ellipse cx="790" cy="415" rx="88" ry="28" fill="#DFECF6"/>`,
  );

  // Crossed golden swords + trophy emblem above cloud
  parts.push(
    `<line x1="448" y1="162" x2="512" y2="216" stroke="#CBD5E1" stroke-width="7" stroke-linecap="round"/>`,
    `<line x1="512" y1="162" x2="448" y2="216" stroke="#E2E8F0" stroke-width="7" stroke-linecap="round"/>`,
    `<circle cx="480" cy="189" r="20" fill="#E8A33D" stroke="#78350F" stroke-width="2.5"/>`,
    renderResourceIcon(480, 189, 'trophy', 24),
  );

  // Main cloud rect (380,240,200,60) WHITE — anchor (480,270) WHITE stays solid!
  parts.push(
    `<ellipse cx="420" cy="240" rx="42" ry="24" fill="${PALETTE.WHITE}"/>`,
    `<ellipse cx="480" cy="232" rx="54" ry="30" fill="${PALETTE.WHITE}"/>`,
    `<ellipse cx="540" cy="240" rx="42" ry="24" fill="${PALETTE.WHITE}"/>`,
    `<rect x="380" y="240" width="200" height="60" rx="14" fill="${PALETTE.WHITE}"/>`,
  );

  // Beveled "SEARCHING..." banner below y=320
  parts.push(
    renderBeveledPlaque(355, 342, 250, 44, '#2A4E78', '#162C46', '#74A3D8'),
    renderCenteredMiniLabel('SEARCHING...', 355, 250, 357, 3, PALETTE.WHITE),
  );

  // CONTRACT LAYER LAST
  parts.push(
    anchorPad(60, 60, PALETTE.SKY, 20),
    anchorPad(480, 270, PALETTE.WHITE, 20),
  );

  return parts.join('');
}

function renderMatchFoundSvg(state: GameState): string {
  const base = state.currentBase;
  const parts: string[] = [];

  // 1. Darker forest surround (NOT INK at (480,22)!)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#3E6627"/>`);
  parts.push(
    renderPineTree(855, 95, 0.95),
    renderPineTree(915, 165, 1.0),
    renderPineTree(860, 265, 0.9),
    renderPineTree(920, 315, 0.85),
    renderRock(820, 145, 0.85),
    renderPineTree(140, 375, 0.95),
    renderPineTree(235, 395, 0.88),
    renderRock(215, 480, 0.9),
  );

  // 2. FIELD (300,100,480,400) GRASS + deterministic real-sprite enemy Clash base
  const field = BUTTONS.FIELD.rect;
  parts.push(
    `<rect x="${field.x}" y="${field.y}" width="${field.w}" height="${field.h}" fill="${PALETTE.GRASS}" stroke="#2F4F1C" stroke-width="3"/>`,
    `<rect x="${field.x + 6}" y="${field.y + 6}" width="${field.w - 12}" height="${field.h - 12}" fill="none" stroke="#75A84E" stroke-width="1.5" stroke-dasharray="6 6"/>`,
  );
  parts.push(renderEnemyIsometricBase(state.seed, base, false));

  // Top-left Clash plaque strictly clear of (480,22)
  parts.push(
    renderBeveledPlaque(20, 14, 260, 30, '#5C3E20', '#2E1E0E', '#C49A6C'),
    renderCenteredMiniLabel('AVAILABLE LOOT', 20, 260, 24, 2, PALETTE.CREAM),
  );

  // 3. CONTRACT LAYER LAST: (700,150) GRASS pad, Loot panel + OCR, Collectors panel + indicators, NEXT & END buttons
  parts.push(anchorPad(700, 150, PALETTE.GRASS, 24));

  parts.push(
    renderBeveledPlaque(20, 60, 260, 170, PALETTE.INK, '#4A331C', '#A68358'),
    anchorPad(30, 70, PALETTE.INK),
    renderResourceIcon(30, 90, 'gold', 17),
    renderResourceIcon(30, 140, 'elixir', 17),
    renderResourceIcon(30, 190, 'dark', 17),
    renderOcrNumber('match.gold', base?.gold ?? 0),
    renderOcrNumber('match.elixir', base?.elixir ?? 0),
    renderOcrNumber('match.dark', base?.dark ?? 0),
  );

  const collectorsFull = base?.collectorsFull ?? 0;
  parts.push(renderBeveledPlaque(20, 240, 260, 60, PALETTE.INK, '#4A331C', '#A68358'));
  COLLECTOR_RECTS.forEach((r, idx) => {
    const fill = idx < collectorsFull ? PALETTE.PURPLE : PALETTE.GREY;
    parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="4" fill="${fill}"/>`);
  });

  const nextBtn = BUTTONS.MATCH_NEXT.rect;
  parts.push(
    renderBeveledPlaque(nextBtn.x, nextBtn.y, nextBtn.w, nextBtn.h, PALETTE.ORANGE, '#5C3409', '#F7C97E'),
    renderCenteredMiniLabel('NEXT', nextBtn.x, nextBtn.w, nextBtn.y + 6, 2, PALETTE.INK),
    anchorPad(870, 415, PALETTE.ORANGE),
  );

  const endBtn = BUTTONS.MATCH_END.rect;
  parts.push(
    renderBeveledPlaque(endBtn.x, endBtn.y, endBtn.w, endBtn.h, PALETTE.RED, '#631611', '#F28B82'),
    renderCenteredMiniLabel('END', endBtn.x, endBtn.w, endBtn.y + 5, 2, PALETTE.WHITE),
    anchorPad(90, 490, PALETTE.RED),
  );

  return parts.join('');
}

function isSafeInBattleSpritePoint(pt: TapPoint): boolean {
  const protectedPts: [number, number][] = [
    [700, 150],
    [90, 490],
    [480, 22],
    [30, 70],
    [870, 415],
  ];
  return protectedPts.every(([px, py]) => Math.abs(pt.x - px) >= 38 || Math.abs(pt.y - py) >= 38);
}

function renderInBattleSvg(state: GameState): string {
  const parts: string[] = [];

  // 1. Full GRASS battlefield (no INK at (30,70), no ORANGE at (870,415), solid GRASS at (700,150)!)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.GRASS}"/>`);
  parts.push(
    renderPineTree(145, 110, 0.9),
    renderPineTree(825, 115, 0.9),
    renderPineTree(115, 315, 0.95),
    renderPineTree(855, 285, 0.9),
    renderRock(205, 420, 0.85),
    renderRock(775, 455, 0.85),
  );

  // 2. Enemy real-sprite base under siege (with spell rings & battle explosions)
  parts.push(renderEnemyIsometricBase(state.seed, state.battleBase, true));

  // 3. Deployed real Barbarian, Archer, Giant, Goblin sprites + arrow trails
  parts.push(renderDeployedBattleTroops(state.battleDeployPoints, isSafeInBattleSpritePoint));

  // 4. Bottom Clash dark-wood troop & spell tray (strictly clear of (870,415) and (90,490)!)
  parts.push(
    renderBeveledPlaque(220, 470, 520, 56, '#3B2816', '#1F140A', '#A68358'),
    `<rect x="234" y="476" width="68" height="44" rx="4" fill="#523A22"/>`,
    spriteAt('barbarian', 268, 498, 40, 40),
    `<rect x="316" y="476" width="68" height="44" rx="4" fill="#523A22"/>`,
    spriteAt('archer', 350, 498, 38, 38),
    `<rect x="398" y="476" width="68" height="44" rx="4" fill="#523A22"/>`,
    spriteAt('giant', 432, 498, 42, 42),
    `<rect x="480" y="476" width="68" height="44" rx="4" fill="#523A22"/>`,
    spriteAt('goblin', 514, 498, 36, 36),
    `<rect x="572" y="476" width="68" height="44" rx="4" fill="#43285C"/>`,
    spriteAt('rageSpell', 606, 498, 38, 38),
    `<rect x="654" y="476" width="68" height="44" rx="4" fill="#223D66"/>`,
    spriteAt('lightningSpell', 688, 498, 38, 38),
  );

  // 5. CONTRACT LAYER LAST: (700,150) GRASS pad, Timer bar (380,10,200,24) INK, BATTLE_SURRENDER RED
  parts.push(
    anchorPad(700, 150, PALETTE.GRASS, 24),
    anchorPad(30, 70, PALETTE.GRASS, 20),
    anchorPad(870, 415, PALETTE.GRASS, 20),
  );

  parts.push(
    `<rect x="380" y="10" width="200" height="24" rx="4" fill="${PALETTE.INK}"/>`,
    renderMiniLabel('BATTLE', 392, 17, 2, '#E8A33D'),
    anchorPad(480, 22, PALETTE.INK, 16),
  );

  const surr = BUTTONS.BATTLE_SURRENDER.rect;
  parts.push(
    renderBeveledPlaque(surr.x, surr.y, surr.w, surr.h, PALETTE.RED, '#631611', '#F28B82'),
    renderCenteredMiniLabel('SURRENDER', surr.x, surr.w, surr.y + 5, 2, PALETTE.WHITE),
    anchorPad(90, 490, PALETTE.RED),
  );

  return parts.join('');
}

function renderStarSvg(cx: number, cy: number, lit: boolean): string {
  const fill = lit ? '#FACC15' : '#453D63';
  const stroke = lit ? '#A16207' : '#231D36';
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

  // 1. Full NIGHT backdrop + subtle stars (clear of (40,40)!)
  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="${PALETTE.NIGHT}"/>`);
  const skyStars: [number, number][] = [
    [120, 65], [210, 115], [760, 75], [860, 130], [105, 430], [865, 420], [240, 460], [740, 470],
  ];
  for (const [sx, sy] of skyStars) {
    parts.push(`<circle cx="${sx}" cy="${sy}" r="2" fill="#E2E8F0" opacity="0.45"/>`);
  }

  // 2. Celebratory real Barbarian & Archer sprites flanking the loot card
  parts.push(
    `<circle cx="145" cy="275" r="74" fill="#3B3159" stroke="#6B5A99" stroke-width="2.5"/>`,
    spriteAt('barbarian', 145, 275, 116, 116),
    `<circle cx="815" cy="275" r="74" fill="#3B3159" stroke="#6B5A99" stroke-width="2.5"/>`,
    spriteAt('archer', 815, 275, 110, 110),
  );

  // 3. Beveled royal loot plaque (interior = NIGHT so OCR sits on pure NIGHT!)
  parts.push(renderBeveledPlaque(255, 118, 450, 298, PALETTE.NIGHT, '#1B152B', '#7C6BA6'));

  // Three victory stars banner across top
  parts.push(
    renderStarSvg(415, 74, res.stars >= 1),
    renderStarSvg(480, 64, res.stars >= 2),
    renderStarSvg(545, 74, res.stars >= 3),
  );

  // Real resource icons & labels strictly left of x=390
  parts.push(
    renderMiniLabel('STARS', 286, 150, 2, '#CBD5E1'),
    renderResourceIcon(280, 215, 'gold', 20),
    renderMiniLabel('GOLD', 298, 210, 2, '#FACC15'),
    renderResourceIcon(280, 265, 'elixir', 20),
    renderMiniLabel('ELIXIR', 298, 260, 2, PALETTE.PURPLE),
    renderResourceIcon(280, 315, 'dark', 20),
    renderMiniLabel('DARK', 298, 310, 2, '#C4B5FD'),
    renderResourceIcon(280, 365, 'trophy', 20),
    renderMiniLabel('TROPH', 298, 360, 2, '#E8A33D'),
  );

  // 4. CONTRACT LAYER LAST: (40,40) NIGHT pad, 5 OCR regions, trophySign, END_RETURN_HOME GREEN
  parts.push(
    anchorPad(40, 40, PALETTE.NIGHT, 20),
    renderOcrNumber('end.stars', res.stars),
    renderOcrNumber('end.gold', res.gold),
    renderOcrNumber('end.elixir', res.elixir),
    renderOcrNumber('end.dark', res.dark),
    renderOcrNumber('end.trophies', Math.abs(res.trophiesDelta)),
  );

  const signColor = res.trophiesDelta >= 0 ? PALETTE.GREEN : PALETTE.RED;
  parts.push(
    `<rect x="${TROPHY_SIGN_RECT.x}" y="${TROPHY_SIGN_RECT.y}" width="${TROPHY_SIGN_RECT.w}" height="${TROPHY_SIGN_RECT.h}" fill="${signColor}"/>`,
  );

  const btn = BUTTONS.END_RETURN_HOME.rect;
  parts.push(
    renderBeveledPlaque(btn.x, btn.y, btn.w, btn.h, PALETTE.GREEN, '#194D29', '#7AE099'),
    renderCenteredMiniLabel('RETURN HOME', btn.x, btn.w, btn.y + 5, 2, PALETTE.WHITE),
    anchorPad(480, 470, PALETTE.GREEN),
  );

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Popup overlays drawn over the active screen (PRD §6.2)
// ---------------------------------------------------------------------------

function renderOverlaySvg(overlay: OverlayId): string {
  const parts: string[] = [];

  parts.push(`<rect x="0" y="0" width="${FRAME_W}" height="${FRAME_H}" fill="#000000" opacity="0.42"/>`);

  // Modal container (280,170,400,200) WHITE — anchor (300,250) WHITE stays pure!
  parts.push(
    `<rect x="284" y="175" width="400" height="200" rx="8" fill="#000000" opacity="0.35"/>`,
    `<rect x="280" y="170" width="400" height="200" rx="8" fill="${PALETTE.WHITE}" stroke="#3B2816" stroke-width="3"/>`,
  );

  if (overlay === 'CONNECTION_LOST') {
    const btn = BUTTONS.POPUP_RELOAD.rect;
    parts.push(
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.RED}"/>`,
      renderMiniLabel('CONNECTION LOST', 294, 185, 2, PALETTE.WHITE),
      renderMiniLabel('TAP RELOAD TO RECONNECT', 330, 240, 2, '#333333'),
      `<rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('RELOAD', btn.x, btn.w, btn.y + 4, 2, PALETTE.WHITE),
      anchorPad(480, 190, PALETTE.RED),
      anchorPad(480, 325, PALETTE.GREEN),
      anchorPad(300, 250, PALETTE.WHITE),
    );
  } else if (overlay === 'RELOAD_POPUP') {
    const btn = BUTTONS.POPUP_RELOAD.rect;
    parts.push(
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.BLUE}"/>`,
      renderMiniLabel('OUT OF SYNC', 294, 185, 2, PALETTE.WHITE),
      renderMiniLabel('CLIENT RELOAD REQUIRED', 330, 240, 2, '#333333'),
      `<rect x="${btn.x}" y="${btn.y}" width="${btn.w}" height="${btn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('RELOAD', btn.x, btn.w, btn.y + 4, 2, PALETTE.WHITE),
      anchorPad(480, 190, PALETTE.BLUE),
      anchorPad(480, 325, PALETTE.GREEN),
      anchorPad(300, 250, PALETTE.WHITE),
    );
  } else {
    const confirmBtn = BUTTONS.GEM_CONFIRM.rect;
    const cancelBtn = BUTTONS.GEM_CANCEL.rect;
    parts.push(
      `<rect x="280" y="170" width="400" height="40" fill="${PALETTE.TEAL}"/>`,
      renderMiniLabel('FINISH FOR 25 GEMS?', 294, 185, 2, PALETTE.WHITE),
      renderResourceIcon(342, 244, 'gem', 24),
      renderMiniLabel('SPEND 25 GEMS NOW?', 362, 240, 2, '#333333'),
      `<rect x="${confirmBtn.x}" y="${confirmBtn.y}" width="${confirmBtn.w}" height="${confirmBtn.h}" rx="5" fill="${PALETTE.GREEN}"/>`,
      renderCenteredMiniLabel('CONFIRM', confirmBtn.x, confirmBtn.w, confirmBtn.y + 4, 2, PALETTE.WHITE),
      `<rect x="${cancelBtn.x}" y="${cancelBtn.y}" width="${cancelBtn.w}" height="${cancelBtn.h}" rx="5" fill="${PALETTE.RED}"/>`,
      renderCenteredMiniLabel('CANCEL', cancelBtn.x, cancelBtn.w, cancelBtn.y + 4, 2, PALETTE.WHITE),
      anchorPad(480, 190, PALETTE.TEAL),
      anchorPad(380, 325, PALETTE.GREEN),
      anchorPad(580, 325, PALETTE.RED),
      anchorPad(480, 325, PALETTE.WHITE),
      anchorPad(300, 250, PALETTE.WHITE),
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
      body = renderMatchFoundSvg(state);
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
