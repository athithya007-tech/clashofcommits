/**
 * PNG decoding and pixel sampling for the vision pipeline (PRD.md v1.1 §6.2). Frames are always RGBA.
 */
import { PNG } from 'pngjs';
import { PATCH_SIZE } from '../../../shared/game-contract';

export type RGB = [number, number, number];

export interface Frame {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  data: Uint8Array;
}

export function decodePng(buf: Buffer): Frame {
  const p = PNG.sync.read(buf);
  return { width: p.width, height: p.height, data: p.data };
}

/** The pixel at (x, y), clamped to the frame. */
export function pixel(f: Frame, x: number, y: number): RGB {
  const cx = Math.min(f.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(f.height - 1, Math.max(0, Math.round(y)));
  const i = (cy * f.width + cx) * 4;
  return [f.data[i]!, f.data[i + 1]!, f.data[i + 2]!];
}

/** Mean RGB of the size×size patch centred on (x, y), rounded; pixels outside the frame are clamped to its edge. */
export function patchMean(f: Frame, x: number, y: number, size: number = PATCH_SIZE): RGB {
  const h = Math.floor(size / 2);
  const maxX = f.width - 1;
  const maxY = f.height - 1;
  const data = f.data;
  const width = f.width;
  const rx = Math.round(x);
  const ry = Math.round(y);
  let r = 0, g = 0, b = 0;
  for (let dy = -h; dy < size - h; dy++) {
    const cy = Math.min(maxY, Math.max(0, ry + dy));
    const rowOff = cy * width;
    for (let dx = -h; dx < size - h; dx++) {
      const cx = Math.min(maxX, Math.max(0, rx + dx));
      const i = (rowOff + cx) * 4;
      r += data[i]!;
      g += data[i + 1]!;
      b += data[i + 2]!;
    }
  }
  const n = size * size;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
