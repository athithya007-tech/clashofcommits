/**
 * Deterministic PRNG (mulberry32) and base generator for the RaidLedger game testbed (PRD §6.7).
 */

export interface BaseState {
  baseIndex: number;
  gold: number;
  elixir: number;
  dark: number;
  collectorsFull: 0 | 1 | 2 | 3;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Base k uses seed = seed * 1000 + k. */
export function basePrng(seed: number, baseIndex: number): () => number {
  return mulberry32(seed * 1000 + baseIndex);
}

/**
 * Generate a base deterministically from (seed, baseIndex).
 * Normal: gold/elixir in [250k, 800k), dark in [0, 8000), collectorsFull weighted 0/1/2/3.
 * LOW_LOOT_STREAK: gold/elixir in [50k, 140k), collectorsFull = 0.
 */
export function generateBase(seed: number, baseIndex: number, lowLoot: boolean): BaseState {
  const r = basePrng(seed, baseIndex);
  if (lowLoot) {
    const gold = 50_000 + Math.floor(r() * 90_000);
    const elixir = 50_000 + Math.floor(r() * 90_000);
    const dark = Math.floor(r() * 8_000);
    return { baseIndex, gold, elixir, dark, collectorsFull: 0 };
  }

  const gold = 250_000 + Math.floor(r() * 550_000);
  const elixir = 250_000 + Math.floor(r() * 550_000);
  const dark = Math.floor(r() * 8_000);
  const c = r();
  const collectorsFull: 0 | 1 | 2 | 3 = c < 0.15 ? 0 : c < 0.4 ? 1 : c < 0.75 ? 2 : 3;
  return { baseIndex, gold, elixir, dark, collectorsFull };
}
