/**
 * Synthetic frame renderer for the A-06 vision tests. It draws each screen from the §6.2 visual descriptions
 * (solid rects, §6.4 digit font) into an RGBA buffer and encodes it with pngjs, so the classifier, OCR and dHash
 * are exercised on real PNG bytes before Track 2's fixtures (B-04) arrive at G1.
 */
import { PNG } from 'pngjs';
import {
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
  hexToRgb,
  type Digit,
  type PaletteName,
  type Pt,
  type Rect,
} from '../../shared/game-contract';
import type { RegionId, ScreenId } from '../../shared/types';

type RGB = [number, number, number];

export class Canvas {
  readonly data = new Uint8Array(FRAME_W * FRAME_H * 4);
  constructor(bg: RGB) {
    this.rect({ x: 0, y: 0, w: FRAME_W, h: FRAME_H }, bg);
  }
  rect(r: Rect, c: RGB | PaletteName): this {
    const [R, G, B] = typeof c === 'string' ? hexToRgb(PALETTE[c]) : c;
    for (let y = Math.max(0, r.y); y < Math.min(FRAME_H, r.y + r.h); y++) {
      for (let x = Math.max(0, r.x); x < Math.min(FRAME_W, r.x + r.w); x++) {
        const i = (y * FRAME_W + x) * 4;
        this.data[i] = R; this.data[i + 1] = G; this.data[i + 2] = B; this.data[i + 3] = 255;
      }
    }
    return this;
  }
  number(x: number, y: number, n: number): this {
    [...String(n)].forEach((ch, i) => {
      DIGIT_FONT[ch as Digit].forEach((row, r) => {
        [...row].forEach((bit, c) => {
          if (bit === '1') this.rect({ x: x + GLYPH_ADVANCE * i + GLYPH_CELL * c, y: y + GLYPH_CELL * r, w: 6, h: 6 }, 'WHITE');
        });
      });
    });
    return this;
  }
  region(id: RegionId, n: number): this {
    const r = OCR_REGIONS[id];
    return this.number(r.x, r.y, n);
  }
  png(): Buffer {
    const p = new PNG({ width: FRAME_W, height: FRAME_H });
    p.data = Buffer.from(this.data);
    return PNG.sync.write(p);
  }
}

export interface RenderState {
  values?: Partial<Record<RegionId, number>>;
  collectors?: [boolean, boolean, boolean];
  spellsReady?: boolean;
  trophySign?: '+' | '-';
  troops?: Pt[];
  /** base screen under a popup (default HOME) */
  under?: ScreenId;
}

const DEFAULTS: Record<RegionId, number> = {
  'home.gold': 1_200_000, 'home.elixir': 1_100_000, 'home.dark': 20_000, 'home.gems': 500, 'home.trophies': 1450,
  'army.percent': 100,
  'match.gold': 412_000, 'match.elixir': 398_500, 'match.dark': 2_100,
  'end.stars': 2, 'end.gold': 350_000, 'end.elixir': 340_000, 'end.dark': 1_800, 'end.trophies': 18,
};

const regionsOf = (screen: ScreenId): RegionId[] =>
  (Object.keys(OCR_REGIONS) as RegionId[]).filter((id) => OCR_REGIONS[id].screen === screen);

export function render(screen: ScreenId, s: RenderState = {}): Canvas {
  const v = (id: RegionId): number => s.values?.[id] ?? DEFAULTS[id];
  let c: Canvas;
  switch (screen) {
    case 'HOME':
      c = new Canvas(hexToRgb(PALETTE.GRASS))
        .rect({ x: 0, y: 0, w: 960, h: 48 }, 'INK')
        // village art
        .rect({ x: 360, y: 140, w: 90, h: 90 }, 'CREAM').rect({ x: 380, y: 110, w: 50, h: 30 }, 'RED')
        .rect({ x: 560, y: 210, w: 120, h: 80 }, 'BROWN').rect({ x: 180, y: 260, w: 70, h: 70 }, 'GREY')
        .rect({ x: 700, y: 120, w: 60, h: 140 }, 'GREY').rect({ x: 470, y: 330, w: 160, h: 40 }, 'BROWN')
        .rect({ x: 20, y: 450, w: 120, h: 60 }, 'ORANGE')
        .rect({ x: 180, y: 450, w: 120, h: 60 }, 'BLUE')
        .rect({ x: 820, y: 450, w: 120, h: 60 }, 'BROWN');
      break;
    case 'ARMY':
      c = new Canvas([46, 69, 29])
        .rect({ x: 80, y: 60, w: 800, h: 420 }, 'CREAM')
        .rect({ x: 110, y: 105, w: 100, h: 40 }, 'INK')
        .rect(SPELLS_RECT, s.spellsReady === false ? 'GREY' : 'GREEN')
        .rect({ x: 120, y: 200, w: 80, h: 100 }, 'GREY').rect({ x: 230, y: 200, w: 80, h: 100 }, 'GREY')
        .rect({ x: 340, y: 200, w: 80, h: 100 }, 'BROWN').rect({ x: 450, y: 200, w: 80, h: 100 }, 'GREY')
        .rect({ x: 640, y: 400, w: 200, h: 60 }, 'GREEN')
        .rect({ x: 840, y: 70, w: 30, h: 30 }, 'RED');
      break;
    case 'SEARCHING':
      c = new Canvas(hexToRgb(PALETTE.SKY))
        .rect({ x: 380, y: 240, w: 200, h: 60 }, 'WHITE')
        .rect({ x: 150, y: 90, w: 140, h: 40 }, 'WHITE').rect({ x: 700, y: 130, w: 160, h: 50 }, 'WHITE')
        .rect({ x: 400, y: 340, w: 160, h: 24 }, 'INK');
      break;
    case 'MATCH_FOUND': {
      c = new Canvas([90, 70, 50])
        .rect({ x: 300, y: 100, w: 480, h: 400 }, 'GRASS')
        .rect({ x: 380, y: 240, w: 90, h: 90 }, 'BROWN').rect({ x: 520, y: 330, w: 70, h: 70 }, 'CREAM')
        .rect({ x: 600, y: 200, w: 50, h: 50 }, 'GREY').rect({ x: 330, y: 420, w: 120, h: 40 }, 'GREY')
        .rect({ x: 20, y: 60, w: 260, h: 170 }, 'INK')
        .rect({ x: 20, y: 240, w: 260, h: 60 }, 'INK')
        .rect({ x: 800, y: 380, w: 140, h: 70 }, 'ORANGE')
        .rect({ x: 20, y: 460, w: 140, h: 60 }, 'RED');
      const full = s.collectors ?? [true, true, false];
      for (let i = 0; i < COLLECTOR_RECTS.length; i++) {
        c.rect(COLLECTOR_RECTS[i]!, full[i] ? 'PURPLE' : 'GREY');
      }
      break;
    }
    case 'IN_BATTLE':
      c = new Canvas(hexToRgb(PALETTE.GRASS))
        .rect({ x: 380, y: 10, w: 200, h: 24 }, 'INK')
        .rect({ x: 420, y: 230, w: 90, h: 90 }, 'BROWN').rect({ x: 560, y: 330, w: 70, h: 70 }, 'CREAM')
        .rect({ x: 20, y: 460, w: 140, h: 60 }, 'RED');
      for (const p of s.troops ?? [{ x: 320, y: 120 }, { x: 760, y: 480 }]) c.rect({ x: p.x - 3, y: p.y - 3, w: 6, h: 6 }, 'PURPLE');
      break;
    case 'BATTLE_END':
      c = new Canvas(hexToRgb(PALETTE.NIGHT))
        .rect({ x: 250, y: 60, w: 460, h: 50 }, 'ORANGE')
        .rect(TROPHY_SIGN_RECT, s.trophySign === '-' ? 'RED' : 'GREEN')
        .rect({ x: 390, y: 440, w: 180, h: 60 }, 'GREEN');
      break;
    case 'CONNECTION_LOST':
    case 'RELOAD_POPUP':
    case 'GEM_CONFIRM': {
      c = render(s.under ?? 'HOME', { ...s, under: undefined });
      c.rect({ x: 280, y: 170, w: 400, h: 200 }, 'WHITE')
        .rect({ x: 280, y: 170, w: 400, h: 40 }, screen === 'CONNECTION_LOST' ? 'RED' : screen === 'RELOAD_POPUP' ? 'BLUE' : 'TEAL');
      if (screen === 'GEM_CONFIRM') {
        c.rect({ x: 300, y: 300, w: 160, h: 50 }, 'GREEN').rect({ x: 500, y: 300, w: 160, h: 50 }, 'RED');
      } else {
        c.rect({ x: 400, y: 300, w: 160, h: 50 }, 'GREEN');
      }
      return c;
    }
    case 'UNKNOWN':
      c = new Canvas([128, 30, 200]).rect({ x: 100, y: 100, w: 300, h: 200 }, [10, 200, 90]);
      break;
  }
  for (const id of regionsOf(screen)) c.region(id, v(id));
  return c;
}

export const ALL_SCREENS: ScreenId[] = ['HOME', 'ARMY', 'SEARCHING', 'MATCH_FOUND', 'IN_BATTLE', 'BATTLE_END',
  'CONNECTION_LOST', 'RELOAD_POPUP', 'GEM_CONFIRM'];
export { regionsOf };
