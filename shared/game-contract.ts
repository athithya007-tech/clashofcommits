/**
 * Game testbed contract (PRD.md v1.1 §6.1–§6.6). Every value here is a contract shared by
 * the renderer (Track 2, mock/) and the classifier/OCR/executor (Track 1, server/).
 * Frame: 960×540, origin top-left. Rect = (x, y, w, h). Point = (x, y).
 */
import type { ButtonId, IntentAction, Point01, RegionId, ScreenId, TapTarget } from './types';

// ---------------------------------------------------------------------------
// §6.6 Game constants
// ---------------------------------------------------------------------------

export const FRAME_W = 960, FRAME_H = 540;
export const WALL_COST = 500_000;          // gold per wall upgrade
export const SEARCH_COST = 1_000;          // gold per HOME_ATTACK and per MATCH_NEXT
export const TRAIN_COST = 150_000;         // elixir per TRAIN
export const STORAGE_CAP = 8_000_000;      // gold and elixir caps
export const DARK_CAP = 200_000;
export const GEM_FINISH_COST = 25;
export const INITIAL_VILLAGE = { gold: 1_200_000, elixir: 1_100_000, dark: 20_000, gems: 500,
                                 trophies: 2150, armyPercent: 100, spellsReady: true } as const;
export const PACE = {
  fast:   { searchMs: 400,  battleMs: 1500, trainMs: 1200, reloadMs: 500 },
  normal: { searchMs: 1500, battleMs: 6000, trainMs: 8000, reloadMs: 2000 },
} as const;
export type PaceName = keyof typeof PACE;
export const DEFAULT_SEED = 42;

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

export interface Pt { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

// ---------------------------------------------------------------------------
// §6.1 Reserved palette (exact sRGB hex)
// ---------------------------------------------------------------------------

export const PALETTE = {
  INK: '#1B1B1B',
  ORANGE: '#E8A33D',
  BLUE: '#4A7BD0',
  BROWN: '#8B5A2B',
  CREAM: '#F1E7D0',
  GREEN: '#3DA35D',
  RED: '#D9453B',
  SKY: '#CFE3F2',
  WHITE: '#FFFFFF',
  GRASS: '#5C8A3A',
  NIGHT: '#2B2440',
  TEAL: '#2FB5A8',
  PURPLE: '#B03AD0',
  GREY: '#6E6E6E',
} as const;
export type PaletteName = keyof typeof PALETTE;

/** '#RRGGBB' → [r, g, b]. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m || m[1] === undefined) throw new Error(`invalid hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

// ---------------------------------------------------------------------------
// §6.2 Screens and anchors (classifier input)
// ---------------------------------------------------------------------------

/** Mean RGB of a PATCH_SIZE×PATCH_SIZE patch centred on each anchor; pass if every channel within ±ANCHOR_TOLERANCE. */
export const PATCH_SIZE = 5;
export const ANCHOR_TOLERANCE = 24;
/** Minimum solid area (px) the renderer must paint around every anchor point. */
export const ANCHOR_MIN_SOLID = 12;

export interface Anchor { x: number; y: number; color: PaletteName }

export type ClassifiedScreen = Exclude<ScreenId, 'UNKNOWN'>;

export const SCREEN_ANCHORS: Record<ClassifiedScreen, readonly Anchor[]> = {
  HOME: [
    { x: 80, y: 480, color: 'ORANGE' }, { x: 240, y: 480, color: 'BLUE' },
    { x: 880, y: 480, color: 'BROWN' }, { x: 950, y: 24, color: 'INK' },
  ],
  ARMY: [
    { x: 480, y: 100, color: 'CREAM' }, { x: 740, y: 430, color: 'GREEN' }, { x: 855, y: 85, color: 'RED' },
  ],
  SEARCHING: [
    { x: 60, y: 60, color: 'SKY' }, { x: 480, y: 270, color: 'WHITE' },
  ],
  MATCH_FOUND: [
    { x: 30, y: 70, color: 'INK' }, { x: 870, y: 415, color: 'ORANGE' },
    { x: 700, y: 150, color: 'GRASS' }, { x: 90, y: 490, color: 'RED' },
  ],
  IN_BATTLE: [
    { x: 90, y: 490, color: 'RED' }, { x: 700, y: 150, color: 'GRASS' }, { x: 480, y: 22, color: 'INK' },
  ],
  BATTLE_END: [
    { x: 40, y: 40, color: 'NIGHT' }, { x: 480, y: 470, color: 'GREEN' },
  ],
  CONNECTION_LOST: [
    { x: 480, y: 190, color: 'RED' }, { x: 480, y: 325, color: 'GREEN' }, { x: 300, y: 250, color: 'WHITE' },
  ],
  RELOAD_POPUP: [
    { x: 480, y: 190, color: 'BLUE' }, { x: 480, y: 325, color: 'GREEN' }, { x: 300, y: 250, color: 'WHITE' },
  ],
  GEM_CONFIRM: [
    { x: 480, y: 190, color: 'TEAL' }, { x: 380, y: 325, color: 'GREEN' }, { x: 580, y: 325, color: 'RED' },
    { x: 480, y: 325, color: 'WHITE' }, { x: 300, y: 250, color: 'WHITE' },
  ],
};

/** Popups first (drawn over another screen), then the base screens. No match → UNKNOWN. */
export const POPUP_SCREENS = ['CONNECTION_LOST', 'RELOAD_POPUP', 'GEM_CONFIRM'] as const satisfies readonly ClassifiedScreen[];
export const SCREEN_EVAL_ORDER: readonly ClassifiedScreen[] = [
  ...POPUP_SCREENS,
  'HOME', 'ARMY', 'SEARCHING', 'MATCH_FOUND', 'IN_BATTLE', 'BATTLE_END',
];

/** Renderer negative constraints (§6.2): these points MUST NOT show the given colour on the given screen. */
export const SCREEN_FORBIDDEN: Partial<Record<ClassifiedScreen, readonly Anchor[]>> = {
  MATCH_FOUND: [{ x: 480, y: 22, color: 'INK' }],
  IN_BATTLE: [{ x: 870, y: 415, color: 'ORANGE' }, { x: 30, y: 70, color: 'INK' }],
};

// ---------------------------------------------------------------------------
// §6.3 Indicators (single-point samples, same 5×5 / ±24 rule)
// ---------------------------------------------------------------------------

export interface Indicator { screen: ClassifiedScreen; point: Pt; on: PaletteName; off: PaletteName }

export const INDICATORS = {
  collector1: { screen: 'MATCH_FOUND', point: { x: 60, y: 270 }, on: 'PURPLE', off: 'GREY' },
  collector2: { screen: 'MATCH_FOUND', point: { x: 140, y: 270 }, on: 'PURPLE', off: 'GREY' },
  collector3: { screen: 'MATCH_FOUND', point: { x: 220, y: 270 }, on: 'PURPLE', off: 'GREY' },
  spells: { screen: 'ARMY', point: { x: 320, y: 125 }, on: 'GREEN', off: 'GREY' },
  /** on = GREEN = trophies gained (+); off = RED = trophies lost (−). */
  trophySign: { screen: 'BATTLE_END', point: { x: 400, y: 365 }, on: 'GREEN', off: 'RED' },
} as const satisfies Record<string, Indicator>;
export type IndicatorId = keyof typeof INDICATORS;

/** Collector squares are 50×50 at x = 35, 115, 195 and y = 245. */
export const COLLECTOR_RECTS: readonly Rect[] = [
  { x: 35, y: 245, w: 50, h: 50 }, { x: 115, y: 245, w: 50, h: 50 }, { x: 195, y: 245, w: 50, h: 50 },
];
export const SPELLS_RECT: Rect = { x: 300, y: 105, w: 40, h: 40 };
export const TROPHY_SIGN_RECT: Rect = { x: 390, y: 355, w: 20, h: 20 };

// ---------------------------------------------------------------------------
// §6.4 Digit font and OCR regions
// ---------------------------------------------------------------------------

export const GLYPH_COLS = 3;
export const GLYPH_ROWS = 5;
export const GLYPH_CELL = 6;
export const GLYPH_W = 18;
export const GLYPH_H = 30;
export const GLYPH_ADVANCE = 24;
/** A cell is ON when R, G and B are all ≥ this value. */
export const OCR_ON_THRESHOLD = 200;

export type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/** Rows top to bottom; '1' = WHITE cell. */
export const DIGIT_FONT: Record<Digit, readonly [string, string, string, string, string]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '001', '001'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};

/** 15-bit pattern string (rows concatenated) of a digit. */
export function digitPattern(d: Digit): string {
  return DIGIT_FONT[d].join('');
}

export interface OcrRegion { screen: ClassifiedScreen; x: number; y: number; maxDigits: number }

export const OCR_REGIONS: Record<RegionId, OcrRegion> = {
  'home.gold':     { screen: 'HOME', x: 20, y: 9, maxDigits: 7 },
  'home.elixir':   { screen: 'HOME', x: 220, y: 9, maxDigits: 7 },
  'home.dark':     { screen: 'HOME', x: 420, y: 9, maxDigits: 6 },
  'home.gems':     { screen: 'HOME', x: 620, y: 9, maxDigits: 5 },
  'home.trophies': { screen: 'HOME', x: 780, y: 9, maxDigits: 4 },
  'army.percent':  { screen: 'ARMY', x: 120, y: 110, maxDigits: 3 },
  'match.gold':    { screen: 'MATCH_FOUND', x: 40, y: 75, maxDigits: 7 },
  'match.elixir':  { screen: 'MATCH_FOUND', x: 40, y: 125, maxDigits: 7 },
  'match.dark':    { screen: 'MATCH_FOUND', x: 40, y: 175, maxDigits: 6 },
  'end.stars':     { screen: 'BATTLE_END', x: 420, y: 140, maxDigits: 1 },
  'end.gold':      { screen: 'BATTLE_END', x: 420, y: 200, maxDigits: 7 },
  'end.elixir':    { screen: 'BATTLE_END', x: 420, y: 250, maxDigits: 7 },
  'end.dark':      { screen: 'BATTLE_END', x: 420, y: 300, maxDigits: 6 },
  'end.trophies':  { screen: 'BATTLE_END', x: 420, y: 350, maxDigits: 2 },
};

/** Sample point of glyph cell (c, r) of digit slot i in a region (§6.4 OCR algorithm). */
export function ocrSamplePoint(region: Pick<OcrRegion, 'x' | 'y'>, slot: number, c: number, r: number): Pt {
  const gx = region.x + GLYPH_ADVANCE * slot;
  return { x: gx + 3 + GLYPH_CELL * c, y: region.y + 3 + GLYPH_CELL * r };
}

// ---------------------------------------------------------------------------
// §6.5 Buttons (tap targets) and the deploy field
// ---------------------------------------------------------------------------

export type ButtonPolicy = 'NAVIGATE' | 'IRREVERSIBLE' | 'FORBIDDEN';

export interface ButtonSpec {
  screens: readonly ClassifiedScreen[];
  rect: Rect;
  policy: ButtonPolicy;
  /** Set for IRREVERSIBLE targets. */
  action?: IntentAction;
}

export const BUTTONS: Record<TapTarget, ButtonSpec> = {
  HOME_ATTACK:      { screens: ['HOME'], rect: { x: 20, y: 450, w: 120, h: 60 }, policy: 'NAVIGATE' },
  HOME_ARMY:        { screens: ['HOME'], rect: { x: 180, y: 450, w: 120, h: 60 }, policy: 'NAVIGATE' },
  HOME_WALL:        { screens: ['HOME'], rect: { x: 820, y: 450, w: 120, h: 60 }, policy: 'IRREVERSIBLE', action: 'WALL_UPGRADE' },
  ARMY_TRAIN:       { screens: ['ARMY'], rect: { x: 640, y: 400, w: 200, h: 60 }, policy: 'IRREVERSIBLE', action: 'TRAIN' },
  ARMY_CLOSE:       { screens: ['ARMY'], rect: { x: 840, y: 70, w: 30, h: 30 }, policy: 'NAVIGATE' },
  MATCH_NEXT:       { screens: ['MATCH_FOUND'], rect: { x: 800, y: 380, w: 140, h: 70 }, policy: 'NAVIGATE' },
  MATCH_END:        { screens: ['MATCH_FOUND'], rect: { x: 20, y: 460, w: 140, h: 60 }, policy: 'NAVIGATE' },
  BATTLE_SURRENDER: { screens: ['IN_BATTLE'], rect: { x: 20, y: 460, w: 140, h: 60 }, policy: 'FORBIDDEN' },
  END_RETURN_HOME:  { screens: ['BATTLE_END'], rect: { x: 390, y: 440, w: 180, h: 60 }, policy: 'NAVIGATE' },
  POPUP_RELOAD:     { screens: ['CONNECTION_LOST', 'RELOAD_POPUP'], rect: { x: 400, y: 300, w: 160, h: 50 }, policy: 'NAVIGATE' },
  GEM_CONFIRM:      { screens: ['GEM_CONFIRM'], rect: { x: 300, y: 300, w: 160, h: 50 }, policy: 'FORBIDDEN' },
  GEM_CANCEL:       { screens: ['GEM_CONFIRM'], rect: { x: 500, y: 300, w: 160, h: 50 }, policy: 'NAVIGATE' },
  FIELD:            { screens: ['MATCH_FOUND'], rect: { x: 300, y: 100, w: 480, h: 400 }, policy: 'IRREVERSIBLE', action: 'BATTLE_START' },
};

/** Targets the engine must never tap. */
export const FORBIDDEN_TARGETS: readonly TapTarget[] = ['BATTLE_SURRENDER', 'GEM_CONFIRM'];

/** The engine taps the centre of a button rect. */
export function buttonCenter(id: ButtonId | 'FIELD'): Pt {
  const r = BUTTONS[id].rect;
  return { x: r.x + Math.round(r.w / 2), y: r.y + Math.round(r.h / 2) };
}

export function rectContains(r: Rect, p: Pt): boolean {
  return p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

/** Deploy mapping: x = 300 + round(u·479), y = 100 + round(v·399). */
export function deployPointToPixel(p: Point01): Pt {
  return { x: 300 + Math.round(p.u * 479), y: 100 + Math.round(p.v * 399) };
}

/** 12×12 pattern editor: cell (col,row) → u = (col+0.5)/12, v = (row+0.5)/12. */
export const PATTERN_GRID = 12;
export function patternCellToPoint(col: number, row: number): Point01 {
  return { u: (col + 0.5) / PATTERN_GRID, v: (row + 0.5) / PATTERN_GRID };
}
