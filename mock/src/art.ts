/**
 * Isometric Clash of Clans terrain, shadows, real PNG sprite village/base layouts,
 * battle FX, and beveled wood/stone HUD plaques for RaidLedger (PRD §6.1–§6.4).
 */
import { PALETTE } from '../../shared/game-contract';
import { mulberry32, type BaseState } from './prng';
import { groundedSprite, spriteAt, type SpriteName } from './sprites';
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

export function iso(gx: number, gy: number, gz: number, p: IsoProjector): ScreenPt {
  return {
    x: Math.round((p.originX + (gx - gy) * (p.tileW / 2)) * 10) / 10,
    y: Math.round((p.originY + (gx + gy) * (p.tileH / 2) - gz) * 10) / 10,
  };
}

function pts(list: ScreenPt[]): string {
  return list.map((q) => `${q.x},${q.y}`).join(' ');
}

// ---------------------------------------------------------------------------
// Terrain: mowed isometric grass grid, forest pine trees, mossy rocks
// ---------------------------------------------------------------------------

export function renderIsoGrassGrid(gridSize: number, p: IsoProjector): string {
  const parts: string[] = [];
  const n = iso(0, 0, 0, p);
  const e = iso(gridSize, 0, 0, p);
  const s = iso(gridSize, gridSize, 0, p);
  const w = iso(0, gridSize, 0, p);
  parts.push(
    `<polygon points="${pts([n, e, s, w])}" fill="#61943C" stroke="#426927" stroke-width="2.5"/>`,
  );

  for (let gx = 0; gx < gridSize; gx++) {
    for (let gy = 0; gy < gridSize; gy++) {
      if ((gx + gy) % 2 === 0) continue;
      const a = iso(gx, gy, 0, p);
      const b = iso(gx + 1, gy, 0, p);
      const c = iso(gx + 1, gy + 1, 0, p);
      const d = iso(gx, gy + 1, 0, p);
      parts.push(`<polygon points="${pts([a, b, c, d])}" fill="#6CA344" opacity="0.52"/>`);
    }
  }
  return parts.join('');
}

export function renderPineTree(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<ellipse cx="${cx}" cy="${cy + 13 * s}" rx="${16 * s}" ry="${7 * s}" fill="#243F14" opacity="0.65"/>` +
    `<rect x="${cx - 3 * s}" y="${cy + 4 * s}" width="${6 * s}" height="${10 * s}" fill="#5D3A1E"/>` +
    `<polygon points="${cx},${cy - 18 * s} ${cx - 17 * s},${cy + 7 * s} ${cx + 17 * s},${cy + 7 * s}" fill="#265222"/>` +
    `<polygon points="${cx},${cy - 18 * s} ${cx},${cy + 7 * s} ${cx + 17 * s},${cy + 7 * s}" fill="#1A3B17" opacity="0.5"/>` +
    `<polygon points="${cx},${cy - 27 * s} ${cx - 13 * s},${cy - 2 * s} ${cx + 13 * s},${cy - 2 * s}" fill="#356E2D"/>` +
    `<polygon points="${cx},${cy - 34 * s} ${cx - 9 * s},${cy - 12 * s} ${cx + 9 * s},${cy - 12 * s}" fill="#48883C"/>`
  );
}

export function renderRock(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return (
    `<ellipse cx="${cx}" cy="${cy + 6 * s}" rx="${12 * s}" ry="${5 * s}" fill="#2A4618" opacity="0.6"/>` +
    `<polygon points="${cx - 11 * s},${cy + 4 * s} ${cx - 7 * s},${cy - 6 * s} ${cx + 2 * s},${cy - 8 * s} ${cx + 11 * s},${cy - 2 * s} ${cx + 9 * s},${cy + 5 * s}" fill="#8C8B84" stroke="#4D4C47" stroke-width="1.2"/>` +
    `<polygon points="${cx - 7 * s},${cy - 6 * s} ${cx + 2 * s},${cy - 8 * s} ${cx + 4 * s},${cy - 1 * s} ${cx - 5 * s},${cy}" fill="#A9A8A0"/>`
  );
}

// ---------------------------------------------------------------------------
// Depth-sorted isometric sprite placement helper
// ---------------------------------------------------------------------------

interface PlacedSprite {
  depth: number;
  svg: string;
}

function renderSorted(items: PlacedSprite[]): string {
  return items
    .slice()
    .sort((a, b) => a.depth - b.depth)
    .map((x) => x.svg)
    .join('');
}

function addIsoBuilding(
  list: PlacedSprite[],
  gx: number,
  gy: number,
  name: SpriteName,
  size: number,
  p: IsoProjector,
  opts?: { opacity?: number; glowColor?: string; shadowScale?: number },
): void {
  const pt = iso(gx, gy, 0, p);
  const sh = opts?.shadowScale ?? 1;
  list.push({
    depth: gx + gy,
    svg: groundedSprite(name, pt.x, pt.y, size, size, {
      shadowRx: size * 0.38 * sh,
      shadowRy: size * 0.19 * sh,
      opacity: opts?.opacity,
      glowColor: opts?.glowColor,
    }),
  });
}

// ---------------------------------------------------------------------------
// Player HOME village (real CoC sprites on mowed diamond lawn)
// ---------------------------------------------------------------------------

export function renderHomeIsometricVillage(): string {
  const p: IsoProjector = { originX: 480, originY: 94, tileW: 50, tileH: 25 };
  const parts: string[] = [];

  // Lush isometric lawn (12x12 -> y=94..394, x=180..780)
  parts.push(renderIsoGrassGrid(12, p));

  // Perimeter forest border trees & mossy rocks (strictly clear of HUD y<48 & buttons y>=450)
  const trees: [number, number, number][] = [
    [48, 108, 1.05], [108, 92, 0.95], [172, 84, 0.9], [788, 84, 0.9], [852, 92, 0.95], [912, 108, 1.05],
    [44, 205, 1.1], [102, 182, 0.9], [916, 205, 1.1], [858, 182, 0.9],
    [48, 315, 1.05], [116, 350, 0.95], [912, 315, 1.05], [844, 350, 0.95],
    [170, 400, 0.9], [790, 400, 0.9],
  ];
  for (const [tx, ty, sc] of trees) parts.push(renderPineTree(tx, ty, sc));

  const rocks: [number, number, number][] = [
    [235, 108, 0.85], [725, 108, 0.85], [156, 268, 0.9], [804, 268, 0.9], [360, 424, 0.85], [600, 424, 0.85],
  ];
  for (const [rx, ry, sc] of rocks) parts.push(renderRock(rx, ry, sc));

  // Depth-sorted real CoC buildings + walls + camp troops
  const items: PlacedSprite[] = [];

  // Outer stone wall diamond ring (gx/gy = 2.5 .. 9.5)
  for (let i = 3; i <= 9; i++) {
    addIsoBuilding(items, i, 2.5, 'wall', 28, p, { shadowScale: 0.7 });
    addIsoBuilding(items, i, 9.5, 'wall', 28, p, { shadowScale: 0.7 });
    if (i > 3 && i < 9) {
      addIsoBuilding(items, 2.5, i, 'wall', 28, p, { shadowScale: 0.7 });
      addIsoBuilding(items, 9.5, i, 'wall', 28, p, { shadowScale: 0.7 });
    }
  }

  // Core Town Hall
  addIsoBuilding(items, 6.0, 6.0, 'townHall', 102, p, { shadowScale: 1.05 });

  // Inner storages & defenses
  addIsoBuilding(items, 4.1, 4.1, 'archerTower', 58, p);
  addIsoBuilding(items, 7.8, 4.1, 'elixirStorage', 58, p);
  addIsoBuilding(items, 4.1, 7.8, 'goldStorage', 58, p);
  addIsoBuilding(items, 7.9, 7.9, 'archerTower', 58, p);
  addIsoBuilding(items, 6.0, 3.8, 'cannon', 52, p);
  addIsoBuilding(items, 3.8, 6.0, 'darkElixirDrill', 56, p);
  addIsoBuilding(items, 8.2, 6.0, 'cannon', 52, p);
  addIsoBuilding(items, 6.0, 8.2, 'goldMine', 54, p);

  // Outer resource collectors, Army Camp, and Barracks
  addIsoBuilding(items, 1.3, 4.8, 'goldMine', 54, p);
  addIsoBuilding(items, 1.3, 6.8, 'elixirCollector', 56, p, { glowColor: PALETTE.PURPLE });
  addIsoBuilding(items, 10.7, 4.8, 'elixirCollector', 56, p, { glowColor: PALETTE.PURPLE });
  addIsoBuilding(items, 10.7, 6.8, 'barracks', 62, p);
  addIsoBuilding(items, 2.0, 9.6, 'armyCamp', 74, p);
  addIsoBuilding(items, 9.8, 1.8, 'armyCamp', 70, p);

  // Real Clash troops standing around the Army Camps
  addIsoBuilding(items, 1.2, 9.7, 'barbarian', 32, p, { shadowScale: 0.75 });
  addIsoBuilding(items, 2.7, 10.1, 'archer', 28, p, { shadowScale: 0.75 });
  addIsoBuilding(items, 10.4, 2.3, 'giant', 40, p, { shadowScale: 0.8 });

  parts.push(renderSorted(items));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Deterministic Enemy Base for MATCH_FOUND & IN_BATTLE (3 distinct layouts)
// ---------------------------------------------------------------------------

/**
 * Renders one of 3 deterministic enemy Clash bases using real PNG sprites.
 * Strictly contained inside x=350..685, y=190..445 — well clear of (700, 150) GRASS anchor,
 * (480, 22), (30, 70), (870, 415), and (90, 490).
 */
export function renderEnemyIsometricBase(
  seed: number,
  base: BaseState | null,
  underSiege: boolean,
): string {
  const baseIdx = base?.baseIndex ?? 1;
  const collectorsFull = base?.collectorsFull ?? 0;
  const rng = mulberry32(seed * 7919 + baseIdx * 131 + 17);
  const variant = Math.floor(rng() * 3); // 0 = classic diamond, 1 = twin wings, 2 = open-gate cross

  const p: IsoProjector = { originX: 525, originY: 196, tileW: 38, tileH: 19 };
  const parts: string[] = [];

  // Mowed battle lawn (9x9 -> x=354..696, y=196..367)
  parts.push(renderIsoGrassGrid(9, p));

  // Edge rocks & corner pine tree strictly clear of (700, 150)
  parts.push(
    renderRock(336, 178, 0.8),
    renderRock(342, 424, 0.85),
    renderRock(740, 448, 0.85),
    renderPineTree(748, 338, 0.76),
  );

  const items: PlacedSprite[] = [];

  // Wall ring (varied by layout variant)
  for (let i = 1.5; i <= 7.5; i += 1) {
    if (variant === 2 && i === 4.5) continue; // open-gate cross layout
    addIsoBuilding(items, i, 1.5, 'wall', 24, p, { shadowScale: 0.65 });
    addIsoBuilding(items, i, 7.5, 'wall', 24, p, { shadowScale: 0.65 });
    if (i > 1.5 && i < 7.5) {
      addIsoBuilding(items, 1.5, i, 'wall', 24, p, { shadowScale: 0.65 });
      addIsoBuilding(items, 7.5, i, 'wall', 24, p, { shadowScale: 0.65 });
    }
  }

  // Core Town Hall
  const thX = variant === 1 ? 4.0 : 4.5;
  const thY = variant === 1 ? 4.8 : 4.5;
  addIsoBuilding(items, thX, thY, 'townHall', 84, p, { shadowScale: 1.0 });

  // Defenses & Storages (positions vary deterministically by variant)
  if (variant === 0) {
    addIsoBuilding(items, 2.7, 2.7, 'archerTower', 48, p);
    addIsoBuilding(items, 6.3, 2.7, 'cannon', 44, p);
    addIsoBuilding(items, 2.7, 6.3, 'cannon', 44, p);
    addIsoBuilding(items, 6.3, 6.3, 'archerTower', 48, p);
    addIsoBuilding(items, 4.5, 2.4, 'darkElixirDrill', 46, p);
    addIsoBuilding(items, 2.5, 4.5, 'goldStorage', 48, p);
    addIsoBuilding(items, 6.5, 4.5, 'goldMine', 46, p);
  } else if (variant === 1) {
    addIsoBuilding(items, 2.6, 2.6, 'cannon', 44, p);
    addIsoBuilding(items, 6.4, 2.6, 'archerTower', 48, p);
    addIsoBuilding(items, 2.6, 6.4, 'archerTower', 48, p);
    addIsoBuilding(items, 6.4, 6.4, 'cannon', 44, p);
    addIsoBuilding(items, 5.8, 4.0, 'goldStorage', 48, p);
    addIsoBuilding(items, 3.0, 4.2, 'darkElixirDrill', 46, p);
    addIsoBuilding(items, 4.5, 6.6, 'goldMine', 46, p);
  } else {
    addIsoBuilding(items, 2.7, 2.7, 'archerTower', 48, p);
    addIsoBuilding(items, 6.3, 2.7, 'archerTower', 48, p);
    addIsoBuilding(items, 2.7, 6.3, 'goldStorage', 48, p);
    addIsoBuilding(items, 6.3, 6.3, 'cannon', 44, p);
    addIsoBuilding(items, 4.5, 2.4, 'cannon', 44, p);
    addIsoBuilding(items, 2.4, 4.5, 'goldMine', 46, p);
    addIsoBuilding(items, 6.6, 4.5, 'darkElixirDrill', 46, p);
  }

  // Three prominent Elixir Collectors clearly showing collectorsFull (0..3)
  const collectorSpots: [number, number][] =
    variant === 0
      ? [[4.5, 6.8], [0.7, 4.5], [8.3, 4.5]]
      : variant === 1
        ? [[4.5, 2.2], [0.7, 5.5], [8.3, 5.5]]
        : [[4.5, 6.8], [0.7, 3.5], [8.3, 6.2]];

  collectorSpots.forEach(([cx, cy], idx) => {
    const isFull = idx < collectorsFull;
    addIsoBuilding(items, cx, cy, 'elixirCollector', 48, p, {
      opacity: isFull ? 1 : 0.55,
      glowColor: isFull ? PALETTE.PURPLE : undefined,
    });
  });

  parts.push(renderSorted(items));

  if (underSiege) {
    // Glowing Rage (purple) & Heal (yellow) spell rings
    const ragePos = iso(3.4, 6.4, 0, p);
    const healPos = iso(6.2, 4.2, 0, p);
    parts.push(
      `<ellipse cx="${ragePos.x}" cy="${ragePos.y}" rx="46" ry="23" fill="#A855F7" fill-opacity="0.22" stroke="#D8B4FE" stroke-width="2" stroke-dasharray="6 4"/>`,
      `<ellipse cx="${healPos.x}" cy="${healPos.y}" rx="38" ry="19" fill="#FACC15" fill-opacity="0.22" stroke="#FEF08A" stroke-width="2"/>`,
    );

    // Battle sparks, explosions, and smoke puffs around Town Hall
    const thCenter = iso(thX, thY, 16, p);
    parts.push(
      `<circle cx="${thCenter.x - 26}" cy="${thCenter.y + 8}" r="14" fill="#F97316" opacity="0.72"/>`,
      `<circle cx="${thCenter.x - 26}" cy="${thCenter.y + 8}" r="7" fill="#FEF08A" opacity="0.92"/>`,
      `<circle cx="${thCenter.x + 28}" cy="${thCenter.y - 6}" r="15" fill="#EF4444" opacity="0.65"/>`,
      `<circle cx="${thCenter.x + 28}" cy="${thCenter.y - 6}" r="7" fill="#FDE047" opacity="0.9"/>`,
      `<circle cx="${thCenter.x + 4}" cy="${thCenter.y + 24}" r="11" fill="#44403C" opacity="0.48"/>`,
    );
  }

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Deployed Real Troop Sprites & Arrow Trails during IN_BATTLE
// ---------------------------------------------------------------------------

const TROOP_CYCLE: readonly { name: SpriteName; size: number }[] = [
  { name: 'barbarian', size: 34 },
  { name: 'archer', size: 30 },
  { name: 'giant', size: 42 },
  { name: 'goblin', size: 28 },
];

export function renderDeployedBattleTroops(
  points: readonly TapPoint[],
  isSafe: (pt: TapPoint) => boolean,
): string {
  const parts: string[] = [];
  const targetX = 525;
  const targetY = 278;

  points.forEach((pt, idx) => {
    if (!isSafe(pt)) return;
    const midX = Math.round((pt.x + targetX) / 2);
    const midY = Math.round((pt.y + targetY) / 2) - 24;
    if (idx % 2 === 1) {
      parts.push(
        `<path d="M ${pt.x} ${pt.y - 6} Q ${midX} ${midY} ${targetX} ${targetY}" fill="none" stroke="#FEF08A" stroke-opacity="0.6" stroke-width="1.5" stroke-dasharray="5 5"/>`,
      );
    }
    const spec = TROOP_CYCLE[idx % TROOP_CYCLE.length]!;
    parts.push(groundedSprite(spec.name, pt.x, pt.y + 6, spec.size, spec.size, { shadowRx: 12, shadowRy: 6 }));
  });

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Beveled Clash wood/stone HUD plaques & real PNG resource icons
// ---------------------------------------------------------------------------

export function renderBeveledPlaque(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  borderOuter = '#4E331A',
  borderInner = '#C49A6C',
): string {
  return (
    `<rect x="${x - 2}" y="${y}" width="${w + 6}" height="${h + 6}" rx="9" fill="#000000" opacity="0.28"/>` +
    `<rect x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="9" fill="${borderOuter}"/>` +
    `<rect x="${x - 1.5}" y="${y - 1.5}" width="${w + 3}" height="${h + 3}" rx="7.5" fill="${borderInner}"/>` +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}"/>`
  );
}

const RESOURCE_SPRITE_MAP: Record<'gold' | 'elixir' | 'dark' | 'gem' | 'trophy', SpriteName> = {
  gold: 'gold',
  elixir: 'elixir',
  dark: 'darkElixir',
  gem: 'gem',
  trophy: 'trophy',
};

export function renderResourceIcon(
  cx: number,
  cy: number,
  kind: 'gold' | 'elixir' | 'dark' | 'gem' | 'trophy',
  size = 18,
): string {
  return spriteAt(RESOURCE_SPRITE_MAP[kind], cx, cy, size, size);
}
