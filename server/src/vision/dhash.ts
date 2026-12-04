/**
 * Difference hash for freeze detection (PRD.md v1.1 §5.7, §7.6): the frame is box-averaged to 9×8 grayscale and
 * each bit says whether a cell is brighter than its right neighbour. 64 bits → 16 hex chars.
 */
import type { Frame } from './png';

const W = 9, H = 8;

export function dhash(f: Frame): string {
  const sum = new Float64Array(W * H);
  const cnt = new Float64Array(W * H);
  const colOf = new Uint8Array(f.width);
  for (let x = 0; x < f.width; x++) colOf[x] = Math.min(W - 1, Math.floor((x * W) / f.width));
  for (let y = 0; y < f.height; y++) {
    const row = Math.min(H - 1, Math.floor((y * H) / f.height)) * W;
    let i = y * f.width * 4;
    for (let x = 0; x < f.width; x++, i += 4) {
      const cell = row + colOf[x]!;
      sum[cell]! += 0.299 * f.data[i]! + 0.587 * f.data[i + 1]! + 0.114 * f.data[i + 2]!;
      cnt[cell]! += 1;
    }
  }
  let hex = '';
  for (let r = 0; r < H; r++) {
    let byte = 0;
    for (let c = 0; c < W - 1; c++) {
      const a = sum[r * W + c]! / cnt[r * W + c]!;
      const b = sum[r * W + c + 1]! / cnt[r * W + c + 1]!;
      byte = (byte << 1) | (a > b ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Number of differing bits between two 16-hex dHashes. */
export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
