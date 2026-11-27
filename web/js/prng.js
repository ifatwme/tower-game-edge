/**
 * Deterministic 32-bit Mulberry32 PRNG matching server/game_physics.py bit-for-bit.
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  };
}

/**
 * Derive an order-independent per-floor RNG matching server/game_physics.py.
 * @param {number} seed
 * @param {number} floorIndex
 * @param {number} towerIndex
 */
export function floorRng(seed, floorIndex, towerIndex = 0) {
  const mixed =
    ((seed >>> 0) ^
      Math.imul(floorIndex + 1, 0x9e3779b1) ^
      Math.imul(towerIndex + 1, 0x85ebca6b)) >>>
    0;
  return mulberry32(mixed);
}
