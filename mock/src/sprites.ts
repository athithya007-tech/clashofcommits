/**
 * Synchronous startup loader for real Clash of Clans PNG sprites in mock/assets/.
 * Reads each PNG once on module import into cached `data:image/png;base64,...` URIs
 * for fast, zero-network SVG compositing via @resvg/resvg-js.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets');

const SPRITE_FILES = {
  townHall: 'town-hall.png',
  goldMine: 'gold-mine.png',
  elixirCollector: 'elixir-collector.png',
  darkElixirDrill: 'dark-elixir-drill.png',
  goldStorage: 'gold-storage.png',
  elixirStorage: 'elixir-storage.png',
  cannon: 'cannon.png',
  archerTower: 'archer-tower.png',
  wall: 'wall.png',
  armyCamp: 'army-camp.png',
  barracks: 'barracks.png',
  barbarian: 'barbarian.png',
  archer: 'archer.png',
  giant: 'giant.png',
  goblin: 'goblin.png',
  rageSpell: 'rage-spell.png',
  lightningSpell: 'lightning-spell.png',
  gold: 'gold.png',
  elixir: 'elixir.png',
  darkElixir: 'dark-elixir.png',
  trophy: 'trophy.png',
  gem: 'gem.png',
} as const;

export type SpriteName = keyof typeof SPRITE_FILES;

function loadPngDataUri(filename: string): string {
  const buf = readFileSync(resolve(ASSETS_DIR, filename));
  return `data:image/png;base64,${buf.toString('base64')}`;
}

export const SPRITES: Record<SpriteName, string> = {
  townHall: loadPngDataUri(SPRITE_FILES.townHall),
  goldMine: loadPngDataUri(SPRITE_FILES.goldMine),
  elixirCollector: loadPngDataUri(SPRITE_FILES.elixirCollector),
  darkElixirDrill: loadPngDataUri(SPRITE_FILES.darkElixirDrill),
  goldStorage: loadPngDataUri(SPRITE_FILES.goldStorage),
  elixirStorage: loadPngDataUri(SPRITE_FILES.elixirStorage),
  cannon: loadPngDataUri(SPRITE_FILES.cannon),
  archerTower: loadPngDataUri(SPRITE_FILES.archerTower),
  wall: loadPngDataUri(SPRITE_FILES.wall),
  armyCamp: loadPngDataUri(SPRITE_FILES.armyCamp),
  barracks: loadPngDataUri(SPRITE_FILES.barracks),
  barbarian: loadPngDataUri(SPRITE_FILES.barbarian),
  archer: loadPngDataUri(SPRITE_FILES.archer),
  giant: loadPngDataUri(SPRITE_FILES.giant),
  goblin: loadPngDataUri(SPRITE_FILES.goblin),
  rageSpell: loadPngDataUri(SPRITE_FILES.rageSpell),
  lightningSpell: loadPngDataUri(SPRITE_FILES.lightningSpell),
  gold: loadPngDataUri(SPRITE_FILES.gold),
  elixir: loadPngDataUri(SPRITE_FILES.elixir),
  darkElixir: loadPngDataUri(SPRITE_FILES.darkElixir),
  trophy: loadPngDataUri(SPRITE_FILES.trophy),
  gem: loadPngDataUri(SPRITE_FILES.gem),
};

/** Place a real PNG sprite centered at (cx, cy). */
export function spriteAt(
  name: SpriteName,
  cx: number,
  cy: number,
  w: number,
  h: number = w,
  opacity = 1,
): string {
  const x = Math.round(cx - w / 2);
  const y = Math.round(cy - h / 2);
  const op = opacity < 1 ? ` opacity="${opacity}"` : '';
  return `<image href="${SPRITES[name]}" x="${x}" y="${y}" width="${Math.round(w)}" height="${Math.round(h)}" preserveAspectRatio="xMidYMid meet"${op}/>`;
}

/** Place a grounded isometric building/troop sprite with a soft elliptical shadow beneath it. */
export function groundedSprite(
  name: SpriteName,
  cx: number,
  groundY: number,
  w: number,
  h: number = w,
  opts?: { shadowRx?: number; shadowRy?: number; opacity?: number; glowColor?: string },
): string {
  const rx = Math.round(opts?.shadowRx ?? w * 0.42);
  const ry = Math.round(opts?.shadowRy ?? w * 0.21);
  const x = Math.round(cx - w / 2);
  const y = Math.round(groundY - h * 0.82);
  const op = opts?.opacity !== undefined && opts.opacity < 1 ? ` opacity="${opts.opacity}"` : '';
  const glow = opts?.glowColor
    ? `<ellipse cx="${Math.round(cx)}" cy="${Math.round(groundY)}" rx="${rx + 5}" ry="${ry + 3}" fill="${opts.glowColor}" fill-opacity="0.35" stroke="${opts.glowColor}" stroke-width="1.5"/>`
    : '';
  return (
    `<ellipse cx="${Math.round(cx)}" cy="${Math.round(groundY + 2)}" rx="${rx}" ry="${ry}" fill="#17290F" opacity="0.42"/>` +
    glow +
    `<image href="${SPRITES[name]}" x="${x}" y="${y}" width="${Math.round(w)}" height="${Math.round(h)}" preserveAspectRatio="xMidYMid meet"${op}/>`
  );
}
