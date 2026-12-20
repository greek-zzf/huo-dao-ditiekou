/**
 * Deterministic PRNG (xmur3 hash + Mulberry32) used so that daily runs
 * on the same Beijing date produce identical layouts, events, and traffic,
 * while archive/past replays can run unseeded (random every run).
 */

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  public readonly seed: string | null;
  public readonly isSeeded: boolean;
  private readonly nextFn: () => number;

  private constructor(seed: string | null, nextFn: () => number) {
    this.seed = seed;
    this.isSeeded = seed !== null;
    this.nextFn = nextFn;
  }

  public static fromSeed(seed: string): Rng {
    const hash = xmur3(seed);
    return new Rng(seed, mulberry32(hash()));
  }

  public static unseeded(): Rng {
    return new Rng(null, () => Math.random());
  }

  /**
   * Derives an independent sub-stream for a subsystem or segment.
   * Unseeded RNGs stay unseeded so archive replays remain fully random.
   */
  public fork(salt: string): Rng {
    if (this.seed === null) {
      return Rng.unseeded();
    }
    return Rng.fromSeed(`${this.seed}|${salt}`);
  }

  /** Returns a float in [0, 1). */
  public next(): number {
    return this.nextFn();
  }

  /** Returns an integer in [min, max] inclusive. */
  public between(min: number, max: number): number {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    if (hi <= lo) return lo;
    return lo + Math.floor(this.nextFn() * (hi - lo + 1));
  }

  /** Returns a float in [min, max). */
  public floatBetween(min: number, max: number): number {
    if (max <= min) return min;
    return min + this.nextFn() * (max - min);
  }

  public pick<T>(arr: readonly T[]): T | undefined {
    if (arr.length === 0) return undefined;
    return arr[Math.floor(this.nextFn() * arr.length)];
  }

  /** In-place Fisher-Yates shuffle. */
  public shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.nextFn() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }
}
