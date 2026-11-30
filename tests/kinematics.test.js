import assert from "node:assert/strict";
import { test } from "node:test";

import R from "@dimforge/rapier3d-deterministic-compat";

import { BLOCK, CRANE, DT, GRAVITY, MAX_REWIND_TICKS, SUBSTEPS, THEME } from "../shared/constants.js";
import {
  ballisticAdvance,
  craneParams,
  craneState,
  floorSpec,
  mulberry32,
  placementScore,
  predictLanding,
} from "../shared/kinematics.js";

test("mulberry32 is deterministic and in [0, 1)", () => {
  const a = mulberry32(12345);
  const b = mulberry32(12345);
  for (let i = 0; i < 1000; i++) {
    const x = a();
    assert.equal(x, b());
    assert.ok(x >= 0 && x < 1);
  }
});

test("floor specs are deterministic and get harder with height", () => {
  assert.deepEqual(floorSpec(7, 5), floorSpec(7, 5));
  const low = floorSpec(7, 1);
  const high = floorSpec(7, 30);
  assert.ok(high.rope < low.rope, "shorter rope = faster swing");
  assert.ok(high.amp > low.amp, "wider swing");
  assert.equal(low.windX, 0);
  assert.ok(Math.hypot(high.windX, high.windZ) > 0, "wind higher up");
  assert.equal(low.ampZ, 0);
  assert.ok(high.ampZ > 0, "trolley travel higher up");
});

test("floor colours: pastel palette, material colours for glass, concrete and roof gardens", () => {
  const all = new Set([...THEME.pastels, THEME.glass, THEME.concrete, THEME.garden]);
  for (let f = 1; f <= 40; f++) {
    const s = floorSpec(99, f);
    assert.ok(all.has(s.color), `floor ${f}`);
    if (s.type === "glass") assert.equal(s.color, THEME.glass);
  }
  assert.equal(floorSpec(99, 10).type, "garden");
});

test("crane velocity is the time derivative of its position", () => {
  const spec = floorSpec(11, 14);
  const c = craneParams(spec, [0.2, 9, -0.1], 100);
  for (const tick of [100, 137.5, 260, 401.25]) {
    const s = craneState(c, tick);
    const h = 1e-4;
    const a = craneState(c, tick - h / DT);
    const b = craneState(c, tick + h / DT);
    for (let i = 0; i < 3; i++) {
      const numeric = (b.pos[i] - a.pos[i]) / (2 * h);
      assert.ok(Math.abs(numeric - s.vel[i]) < 1e-5, `axis ${i} at tick ${tick}`);
    }
  }
});

test("pendulum: the swing period follows the rope length (T = 2*pi*sqrt(L/g))", () => {
  const spec = { ...floorSpec(1, 1), windX: 0, windZ: 0, ampZ: 0 };
  const c = craneParams(spec, [0, 10, 0], 0);
  const period = 2 * Math.PI * Math.sqrt(spec.rope / GRAVITY);
  const ticks = period / DT;
  const a = craneState(c, 0).pos[0];
  const b = craneState(c, ticks).pos[0];
  assert.ok(Math.abs(a - b) < 1e-9);
});

test("client ballistic prediction matches the edge physics engine exactly", async () => {
  await R.init();
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  world.numSolverIterations = SUBSTEPS;
  const pos = [0.3, 6, -0.2];
  const vel = [0.8, 0.05, -0.4];
  const wind = [0.6, -0.2];
  const body = world.createRigidBody(
    R.RigidBodyDesc.dynamic().setTranslation(...pos).setLinvel(...vel),
  );
  world.createCollider(R.ColliderDesc.cuboid(BLOCK.width / 2, BLOCK.height / 2, BLOCK.depth / 2), body);
  body.addForce({ x: wind[0] * body.mass(), y: 0, z: wind[1] * body.mass() }, true);
  for (let i = 0; i < 25; i++) world.step();
  const predicted = ballisticAdvance(pos, vel, wind, 25).pos;
  const t = body.translation();
  assert.ok(Math.abs(t.x - predicted[0]) < 1e-4);
  assert.ok(Math.abs(t.y - predicted[1]) < 1e-4);
  assert.ok(Math.abs(t.z - predicted[2]) < 1e-4);
  world.free();
});

test("every fall lasts longer than the lag-compensation window (rewound releases are safe)", () => {
  for (const floor of [1, 5, 12, 25, 60]) {
    const spec = floorSpec(31, floor);
    const top = 3; // any tower height: the crane is positioned relative to it
    const c = craneParams(spec, [0, top + CRANE.clearance + BLOCK.height + spec.rope, 0], 0);
    let minFall = Infinity;
    for (let k = 0; k < 900; k++) {
      const s = craneState(c, k);
      const land = predictLanding(s.pos, s.vel, [c.windX, c.windZ], top + BLOCK.height / 2);
      minFall = Math.min(minFall, land.t);
    }
    assert.ok(minFall > MAX_REWIND_TICKS * DT, `floor ${floor}: min fall ${minFall.toFixed(3)} s`);
  }
});

test("landing prediction solves the fall to the landing height", () => {
  const land = predictLanding([0, 3, 0], [1, 0, 0], [0, 0], 1);
  const t = Math.sqrt((2 * 2) / GRAVITY);
  assert.ok(Math.abs(land.t - t) < 1e-9);
  assert.ok(Math.abs(land.x - t) < 1e-9);
});

test("placement score rewards precision, combos and special floors", () => {
  assert.ok(placementScore(0, 0, 1, "standard") > placementScore(0.3, 0, 1, "standard"));
  assert.ok(placementScore(0, 4, 1, "standard") > placementScore(0, 0, 1, "standard"));
  assert.ok(placementScore(0.1, 0, 1, "glass") > placementScore(0.1, 0, 1, "standard"));
  assert.ok(placementScore(0.1, 0, 10, "garden") > placementScore(0.1, 0, 10, "standard"));
});
