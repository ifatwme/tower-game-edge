import { floorRng } from "./prng.js";

/**
 * Embedded fallback constants matching shared/constants.json identically.
 */
export const DEFAULT_CONSTANTS = {
  INITIAL_SIZE: 4.0,
  FLOOR_HEIGHT: 0.72,
  MIN_FOOTPRINT: 0.35,
  PERFECT_EPSILON: 0.16,
  COMBO_EXPAND_THRESHOLD: 3,
  COMBO_EXPAND_AMOUNT: 0.24,
  BASE_SLIDE_SPEED: 2.7,
  SPEED_PER_FLOOR: 0.09,
  MAX_SLIDE_SPEED: 6.4,
  SLIDE_BOUND: 5.6,
  GRAVITY: 24.0,
  DEBRIS_RESTITUTION: 0.25,
  FIXED_DT: 0.0166666667,
  NUDGE_DISTANCE: 0.22,
  NUDGE_MAX_CHARGES: 3,
  FOCUS_SLOW_FACTOR: 0.45,
  FOCUS_DRAIN_RATE: 0.55,
  FOCUS_REGEN_RATE: 0.22,
  WIND_START_FLOOR: 8,
  MAX_WIND_BIAS: 0.85,
  CITY_BLOCK_TOWERS: [8, 12, 16],
  THEME: {
    background: "#ECEEF0",
    plinth: "#E1E4E9",
    grid: "#D3D8DF",
    ink: "#2F3540",
    muted: "#6B7482",
    pastels: [
      "#F3B3B3",
      "#F5C7A3",
      "#F6E2A5",
      "#AEE0C7",
      "#A5D4EC",
      "#B4C3EE",
      "#D1B8EC",
      "#EEBBD4",
    ],
  },
};

export let CONSTANTS = structuredClone(DEFAULT_CONSTANTS);

export async function loadConstants() {
  try {
    const resp = await fetch("/shared/constants.json", { cache: "default" });
    if (resp.ok) {
      CONSTANTS = await resp.json();
    }
  } catch {
    // Keep DEFAULT_CONSTANTS fallback
  }
  return CONSTANTS;
}

export function getFloorSpec(floorIndex, seed, mode = "skyscraper", towerIndex = 0) {
  const rng = floorRng(seed, floorIndex, towerIndex);
  const rType = rng();
  const rWind = rng();
  const rColor = rng();

  const axis = floorIndex % 2 === 1 ? "x" : "z";
  const baseSpeed = Math.min(
    CONSTANTS.MAX_SLIDE_SPEED,
    CONSTANTS.BASE_SLIDE_SPEED + floorIndex * CONSTANTS.SPEED_PER_FLOOR
  );

  let blockType = "standard";
  let speedMult = 1.0;
  if (floorIndex % 5 === 0) {
    blockType = "terrace";
  } else if (floorIndex >= 4 && rType < 0.16) {
    blockType = "cantilever";
    speedMult = 1.04;
  } else if (floorIndex >= 3 && rType < 0.34) {
    blockType = "atrium";
    speedMult = 1.12;
  }

  let windBias = 0.0;
  if (floorIndex >= CONSTANTS.WIND_START_FLOOR) {
    const altitudeFactor = Math.min(
      1.0,
      (floorIndex - CONSTANTS.WIND_START_FLOOR + 1) / 14.0
    );
    const signed = rWind * 2.0 - 1.0;
    windBias = Math.max(
      -CONSTANTS.MAX_WIND_BIAS,
      Math.min(CONSTANTS.MAX_WIND_BIAS, signed * CONSTANTS.MAX_WIND_BIAS * altitudeFactor)
    );
  }

  const pastels = CONSTANTS.THEME.pastels;
  const colorIndex = (floorIndex + towerIndex * 2 + Math.floor(rColor * 2.0)) % pastels.length;
  const startSign = floorIndex % 4 === 1 || floorIndex % 4 === 2 ? 1 : -1;

  return {
    floor_index: floorIndex,
    tower_index: towerIndex,
    axis,
    base_speed: Number((baseSpeed * speedMult).toFixed(6)),
    wind_bias: Number(windBias.toFixed(6)),
    block_type: blockType,
    color: pastels[colorIndex],
    start_sign: startSign,
  };
}

export function makeFoundationSlab(towerIndex = 0) {
  return {
    x: 0.0,
    z: 0.0,
    y: 0.0,
    w: CONSTANTS.INITIAL_SIZE,
    d: CONSTANTS.INITIAL_SIZE,
    h: CONSTANTS.FLOOR_HEIGHT,
    floor_index: 0,
    tower_index: towerIndex,
    block_type: "foundation",
    color: "#DCE0E6",
  };
}

export function evaluateDrop(prevSlab, movingSlab, floorSpec, combo) {
  const axis = floorSpec.axis;
  const blockType = floorSpec.block_type;

  const currCenter = axis === "x" ? movingSlab.x : movingSlab.z;
  const prevCenter = axis === "x" ? prevSlab.x : prevSlab.z;
  const currSize = axis === "x" ? movingSlab.w : movingSlab.d;
  const prevSize = axis === "x" ? prevSlab.w : prevSlab.d;

  const currMin = currCenter - currSize / 2.0;
  const currMax = currCenter + currSize / 2.0;
  const prevMin = prevCenter - prevSize / 2.0;
  const prevMax = prevCenter + prevSize / 2.0;

  const delta = currCenter - prevCenter;
  const overlapMin = Math.max(currMin, prevMin);
  const overlapMax = Math.min(currMax, prevMax);
  const overlapSize = overlapMax - overlapMin;

  const yPos = prevSlab.y + prevSlab.h;
  const baseH = movingSlab.h ?? CONSTANTS.FLOOR_HEIGHT;
  const color = movingSlab.color ?? floorSpec.color;
  const floorIndex = floorSpec.floor_index;

  const scoreMult = blockType === "atrium" ? 2 : 1;
  const basePoints = blockType === "terrace" ? 150 : 100;

  if (Math.abs(delta) <= CONSTANTS.PERFECT_EPSILON) {
    const newCombo = combo + 1;
    let expanded = false;
    let finalSize = currSize;
    if (
      newCombo >= CONSTANTS.COMBO_EXPAND_THRESHOLD &&
      currSize < CONSTANTS.INITIAL_SIZE - 1e-9
    ) {
      finalSize = Math.min(
        CONSTANTS.INITIAL_SIZE,
        currSize + CONSTANTS.COMBO_EXPAND_AMOUNT
      );
      expanded = finalSize > currSize + 1e-9;
    }

    const placed = {
      x: axis === "x" ? prevCenter : prevSlab.x,
      z: axis === "z" ? prevCenter : prevSlab.z,
      y: yPos,
      w: axis === "x" ? finalSize : prevSlab.w,
      d: axis === "z" ? finalSize : prevSlab.d,
      h: baseH,
      floor_index: floorIndex,
      block_type: blockType,
      color,
    };

    return {
      outcome: "perfect",
      combo: newCombo,
      expanded,
      points: (basePoints + 50 * newCombo) * scoreMult,
      placed_slab: placed,
      cut_debris: null,
      overlap_size: prevSize,
      delta,
    };
  }

  if (
    blockType === "cantilever" &&
    currCenter >= prevMin &&
    currCenter <= prevMax &&
    overlapSize >= CONSTANTS.MIN_FOOTPRINT
  ) {
    const placed = {
      x: axis === "x" ? currCenter : prevSlab.x,
      z: axis === "z" ? currCenter : prevSlab.z,
      y: yPos,
      w: axis === "x" ? currSize : prevSlab.w,
      d: axis === "z" ? currSize : prevSlab.d,
      h: baseH,
      floor_index: floorIndex,
      block_type: blockType,
      color,
    };
    return {
      outcome: "cantilever_held",
      combo: 0,
      expanded: false,
      points: (basePoints + 40) * scoreMult,
      placed_slab: placed,
      cut_debris: null,
      overlap_size: overlapSize,
      delta,
    };
  }

  if (overlapSize < CONSTANTS.MIN_FOOTPRINT) {
    const sign = delta >= 0 ? 1.0 : -1.0;
    const overhangRatio = Math.min(1.5, Math.abs(delta) / Math.max(currSize, 1e-6));
    const vx = axis === "x" ? sign * (1.1 + 1.8 * overhangRatio) : 0.0;
    const vz = axis === "z" ? sign * (1.1 + 1.8 * overhangRatio) : 0.0;
    return {
      outcome: "missed",
      combo: 0,
      expanded: false,
      points: 0,
      placed_slab: null,
      cut_debris: {
        x: movingSlab.x,
        z: movingSlab.z,
        y: yPos,
        w: movingSlab.w,
        d: movingSlab.d,
        h: baseH,
        vx,
        vy: -0.6,
        vz,
        rot_axis: axis === "x" ? "z" : "x",
        angle: 0.0,
        angular_vel: sign * (1.5 + 3.0 * overhangRatio),
        color,
        block_type: blockType,
        bounces: 0,
      },
      overlap_size: Math.max(0.0, overlapSize),
      delta,
    };
  }

  const keptSize = overlapSize;
  const keptCenter = (overlapMin + overlapMax) / 2.0;
  const cutSize = currSize - keptSize;
  const sign = delta > 0 ? 1.0 : -1.0;
  const cutCenter = sign > 0 ? currMax - cutSize / 2.0 : currMin + cutSize / 2.0;

  const placed = {
    x: axis === "x" ? keptCenter : prevSlab.x,
    z: axis === "z" ? keptCenter : prevSlab.z,
    y: yPos,
    w: axis === "x" ? keptSize : prevSlab.w,
    d: axis === "z" ? keptSize : prevSlab.d,
    h: baseH,
    floor_index: floorIndex,
    block_type: blockType,
    color,
  };

  const overhangRatio = cutSize / Math.max(currSize, 1e-6);
  const outwardSpeed = sign * (1.2 + 2.4 * overhangRatio);
  const angularSpeed = sign * (1.8 + 4.2 * overhangRatio);

  const cutDebris = {
    x: axis === "x" ? cutCenter : prevSlab.x,
    z: axis === "z" ? cutCenter : prevSlab.z,
    y: yPos,
    w: axis === "x" ? cutSize : prevSlab.w,
    d: axis === "z" ? cutSize : prevSlab.d,
    h: baseH,
    vx: axis === "x" ? outwardSpeed : 0.0,
    vy: -0.5,
    vz: axis === "z" ? outwardSpeed : 0.0,
    rot_axis: axis === "x" ? "z" : "x",
    angle: 0.0,
    angular_vel: angularSpeed,
    color,
    block_type: blockType,
    bounces: 0,
  };

  return {
    outcome: "sliced",
    combo: 0,
    expanded: false,
    points: basePoints * scoreMult,
    placed_slab: placed,
    cut_debris: cutDebris,
    overlap_size: overlapSize,
    delta,
  };
}

export function stepDebris(debris, dt = CONSTANTS.FIXED_DT) {
  let vy = debris.vy - CONSTANTS.GRAVITY * dt;
  let y = debris.y + vy * dt;
  const x = debris.x + debris.vx * dt;
  const z = debris.z + debris.vz * dt;
  const angle = debris.angle + debris.angular_vel * dt;
  let vx = debris.vx;
  let vz = debris.vz;
  let angularVel = debris.angular_vel;
  let bounces = debris.bounces || 0;

  if (y <= 0.0) {
    y = 0.0;
    if (vy < 0.0) {
      vy = -vy * CONSTANTS.DEBRIS_RESTITUTION;
      vx *= 0.72;
      vz *= 0.72;
      angularVel *= 0.68;
      bounces += 1;
      if (Math.abs(vy) < 0.45) {
        vy = 0.0;
        vx *= 0.5;
        vz *= 0.5;
        angularVel *= 0.5;
      }
    }
  }

  return {
    ...debris,
    x,
    y,
    z,
    vx,
    vy,
    vz,
    angle,
    angular_vel: angularVel,
    bounces,
  };
}
