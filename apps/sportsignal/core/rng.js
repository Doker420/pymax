// Deterministic pseudo-random helpers so generated fixtures / model signals
// stay stable between restarts for a given seed.
export function hash(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngFor(seedStr) {
  const r = mulberry32(hash(seedStr));
  return {
    next: r,
    int: (min, max) => Math.floor(r() * (max - min + 1)) + min,
    float: (min, max) => r() * (max - min) + min,
    pick: (arr) => arr[Math.floor(r() * arr.length)],
    chance: (p) => r() < p,
    bool: () => r() < 0.5,
  };
}

export function round(n, d = 2) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}
