// Pure, deterministic game kinematics shared by the edge server and the browser client.
// Nothing here touches the physics engine: the edge server owns the rigid-body world, the client uses
// these functions only to draw the crane and to predict a released block until edge snapshots arrive.

import { BLOCK, BLOCK_TYPES, CRANE, DT, GRAVITY, SUBSTEPS, THEME, WIND } from "./constants.js";

/** Mulberry32: small deterministic PRNG returning floats in [0, 1). */
export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per-floor RNG so floor parameters do not depend on what happened before. */
export function floorRng(seed, floor) {
  return mulberry32((seed ^ Math.imul(floor + 1, 0x9e3779b1)) >>> 0);
}

/** FNV-1a hash of a string to a 31-bit seed (daily challenge). */
export function seedFromString(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h & 0x7fffffff || 104729;
}

/**
 * Deterministic specification of floor `floor` (1-based) for a run seed: block type and colour, rope
 * length, swing amplitude/phase and wind. Difficulty grows with height.
 */
export function floorSpec(seed, floor) {
  const rng = floorRng(seed, floor);
  const d = floor;
  const rType = rng();
  const rColor = rng();
  const rPhase = rng();
  const rPhase2 = rng();
  const rWind = rng();
  const rWindDir = rng();

  let type = "standard";
  if (floor % 10 === 0) type = "garden";
  else if (d >= 4 && rType < 0.14) type = "concrete";
  else if (d >= 3 && rType < 0.32) type = "glass";

  const rope = Math.max(CRANE.ropeMin, CRANE.ropeStart - (d - 1) * CRANE.ropeShortenPerFloor);
  const amp = Math.min(CRANE.ampMax, CRANE.ampStart + (d - 1) * CRANE.ampPerFloor);
  const ampZ = d >= CRANE.secondAxisFloor ? amp * Math.min(0.75, 0.25 + (d - CRANE.secondAxisFloor) * 0.04) : 0;

  let windX = 0;
  let windZ = 0;
  if (d >= WIND.startFloor) {
    const ramp = Math.min(1, (d - WIND.startFloor + 1) / WIND.rampFloors);
    const strength = WIND.maxAccel * ramp * (0.35 + 0.65 * rWind);
    const angle = (rWindDir - 0.5) * 0.9; // mostly along x, slightly off-axis
    const sign = rWind < 0.5 ? -1 : 1;
    windX = round6(sign * strength * Math.cos(angle));
    windZ = round6(strength * Math.sin(angle));
  }

  const color =
    type === "glass"
      ? THEME.glass
      : type === "concrete"
        ? THEME.concrete
        : type === "garden"
          ? THEME.garden
          : THEME.pastels[(floor + Math.floor(rColor * 3)) % THEME.pastels.length];

  return {
    floor,
    type,
    color,
    density: BLOCK_TYPES[type].density,
    rope: round6(rope),
    amp: round6(amp),
    ampZ: round6(ampZ),
    phase: round6(rPhase * Math.PI * 2),
    phaseZ: round6(rPhase2 * Math.PI * 2),
    windX,
    windZ,
  };
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

/**
 * Crane parameters for one hanging block. `pivot` is the trolley position (rope attachment) and
 * `tick0` the edge tick at which the swing started.
 */
export function craneParams(spec, pivot, tick0) {
  const omega = Math.sqrt(GRAVITY / spec.rope); // pendulum: omega = sqrt(g / L)
  // Steady wind tilts the pendulum's rest position: tan(theta) = a_wind / g.
  const restX = spec.rope * (spec.windX / GRAVITY);
  const restZ = spec.rope * (spec.windZ / GRAVITY);
  return {
    tick0,
    pivot: [pivot[0], pivot[1], pivot[2]],
    rope: spec.rope,
    omega,
    // trolley travel: an irrational-ish ratio to the swing, so the moment where both axes line up
    // over the tower drifts from cycle to cycle
    omegaZ: omega / 2.7,
    amp: spec.amp,
    ampZ: spec.ampZ,
    phase: spec.phase,
    phaseZ: spec.phaseZ,
    restX,
    restZ,
    windX: spec.windX,
    windZ: spec.windZ,
  };
}

/**
 * Hanging block state at (possibly fractional) edge tick `tick`: a small-angle pendulum swinging in x
 * around the wind-shifted rest point, a trolley that slowly travels in z, and y from the rope length.
 * Returns the block centre position and velocity.
 */
export function craneState(c, tick) {
  const t = (tick - c.tick0) * DT;
  const a = c.omega * t + c.phase;
  const b = c.omegaZ * t + c.phaseZ;
  const dx = c.restX + c.amp * Math.cos(a);
  // z: the trolley travels slowly along the jib; the block follows it (quasi-static, slow compared with
  // the swing), so its z velocity is the trolley's.
  const dz = c.restZ + c.ampZ * Math.sin(b);
  const vx = -c.amp * c.omega * Math.sin(a);
  const vz = c.ampZ * c.omegaZ * Math.cos(b);
  const under = Math.max(1e-6, c.rope * c.rope - dx * dx - dz * dz);
  const drop = Math.sqrt(under);
  const vy = (dx * vx + dz * vz) / drop;
  // rope attaches to the top centre of the block
  const y = c.pivot[1] - drop - BLOCK.height / 2;
  return {
    pos: [c.pivot[0] + dx, y, c.pivot[2] + dz],
    vel: [vx, vy, vz],
  };
}

/**
 * Advance a free-falling block by `ticks` whole ticks with the same discrete integrator as the edge
 * physics engine (semi-implicit Euler with SUBSTEPS sub-steps, gravity + wind acceleration).
 */
export function ballisticAdvance(pos, vel, wind, ticks) {
  const h = DT / SUBSTEPS;
  let [x, y, z] = pos;
  let [vx, vy, vz] = vel;
  const n = Math.max(0, Math.round(ticks)) * SUBSTEPS;
  for (let i = 0; i < n; i++) {
    vx += wind[0] * h;
    vy += -GRAVITY * h;
    vz += wind[1] * h;
    x += vx * h;
    y += vy * h;
    z += vz * h;
  }
  return { pos: [x, y, z], vel: [vx, vy, vz] };
}

/** Same as ballisticAdvance but for a fractional number of ticks (rendering between ticks). */
export function ballisticAt(pos, vel, wind, ticks) {
  const whole = Math.floor(ticks);
  const a = ballisticAdvance(pos, vel, wind, whole);
  const frac = ticks - whole;
  if (frac <= 0) return a;
  const b = ballisticAdvance(a.pos, a.vel, wind, 1);
  return {
    pos: a.pos.map((v, i) => v + (b.pos[i] - v) * frac),
    vel: a.vel.map((v, i) => v + (b.vel[i] - v) * frac),
  };
}

/**
 * Where a block released at `pos`/`vel` first reaches height `landY` (its centre height when resting
 * on the tower top), using continuous kinematics. Used for the landing-prediction assist.
 */
export function predictLanding(pos, vel, wind, landY) {
  // y(t) = y0 + vy t - g t^2 / 2 = landY
  const a = -GRAVITY / 2;
  const b = vel[1];
  const c = pos[1] - landY;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (!(t >= 0)) return null;
  return {
    t,
    x: pos[0] + vel[0] * t + 0.5 * wind[0] * t * t,
    z: pos[2] + vel[2] * t + 0.5 * wind[1] * t * t,
  };
}

/** Points for a placed floor. `offset` = horizontal distance from the centre of the floor below. */
export function placementScore(offset, combo, floor, type) {
  const precision = Math.max(0, 1 - offset / (BLOCK.width / 2));
  let points = Math.round(20 + 80 * precision * precision);
  if (combo > 1) points += 25 * Math.min(combo - 1, 8);
  if (type === "garden") points += 100;
  if (type === "glass") points = Math.round(points * 1.5);
  points += Math.floor(floor / 5) * 5;
  return points;
}
