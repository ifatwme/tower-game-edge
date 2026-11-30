import assert from "node:assert/strict";
import { before, test } from "node:test";

import R from "@dimforge/rapier3d-deterministic-compat";

import { DAILY_TARGET_FLOORS, MAX_REWIND_TICKS } from "../shared/constants.js";
import { GameSession } from "../server/session.js";
import { playDrops, runUntil } from "./helpers/bot.js";

before(async () => {
  await R.init();
});

const until = (s, state) => runUntil(s, (x) => x.state === state || x.state === "over");

test("same seed and inputs give the identical world (deterministic edge simulation)", () => {
  const run = () => {
    const s = new GameSession(R, { mode: "classic", seed: 4242 });
    playDrops(s, 8);
    const out = [s.stateHash(), s.score, s.tick];
    s.free();
    return out;
  };
  assert.deepEqual(run(), run());
});

test("a careful player can build a tall tower without it falling", () => {
  const s = new GameSession(R, { mode: "classic", seed: 42 });
  const ev = playDrops(s, 20);
  assert.equal(s.floors.length - 1, 20);
  assert.notEqual(s.state, "over");
  assert.equal(ev.filter((e) => e.e === "placed").length, 20);
  assert.ok(ev.some((e) => e.e === "placed" && e.perfect), "some perfect placements");
  assert.ok(ev.some((e) => e.e === "freeze"), "lower floors get bonded");
  s.free();
});

test("a tower built with a constant lean collapses through the statics check", () => {
  const s = new GameSession(R, { mode: "classic", seed: 42 });
  const ev = playDrops(s, 30, () => [0.2, 0]);
  assert.equal(s.state, "over");
  assert.equal(s.result.reason, "collapse");
  assert.ok(ev.some((e) => e.e === "statics_fail" || e.e === "collapse"));
  assert.ok(s.result.floors < 30);
  s.free();
});

test("a block that misses the tower costs a life and becomes rubble", () => {
  const s = new GameSession(R, { mode: "classic", seed: 5 });
  until(s, "swinging");
  s.release(s.tick);
  const id = s.active;
  // throw it far off the tower
  s.bodies.get(id).body.setTranslation({ x: 3, y: 2.5, z: 0 }, true);
  const ev = until(s, "swinging");
  const miss = ev.find((e) => e.e === "miss");
  assert.ok(miss, "miss event");
  assert.equal(s.lives, 2);
  assert.equal(s.bodies.get(id).kind, "debris");
  assert.equal(s.floors.length, 1, "no floor added");
  s.free();
});

test("three misses end the run", () => {
  const s = new GameSession(R, { mode: "classic", seed: 5 });
  for (let i = 0; i < 3; i++) {
    until(s, "swinging");
    s.release(s.tick);
    s.bodies.get(s.active).body.setTranslation({ x: -3 - i, y: 2.5, z: 0 }, true);
    until(s, "swinging");
  }
  assert.equal(s.state, "over");
  assert.equal(s.result.reason, "out_of_blocks");
  s.free();
});

test("lag compensation applies a release at the tick the player saw", () => {
  const s = new GameSession(R, { mode: "classic", seed: 9, lagComp: true });
  until(s, "swinging");
  runUntil(s, (x) => x.tick >= x.crane.tick0 + 60);
  const seen = s.tick - 12;
  assert.ok(s.release(seen));
  const ev = s.drainEvents().find((e) => e.e === "release");
  assert.equal(ev.relTick, seen);
  assert.equal(ev.lag, 12);
  s.free();
});

test("rewind is bounded and cannot reach before the crane appeared", () => {
  const s = new GameSession(R, { mode: "classic", seed: 9, lagComp: true });
  until(s, "swinging");
  runUntil(s, (x) => x.tick >= x.crane.tick0 + 100);
  s.release(s.tick - 500);
  const ev = s.drainEvents().find((e) => e.e === "release");
  assert.equal(ev.lag, MAX_REWIND_TICKS);
  s.free();

  const s2 = new GameSession(R, { mode: "classic", seed: 9, lagComp: true });
  until(s2, "swinging");
  const t0 = s2.crane.tick0;
  runUntil(s2, (x) => x.tick >= t0 + 5);
  s2.release(t0 - 50);
  const ev2 = s2.drainEvents().find((e) => e.e === "release");
  assert.equal(ev2.relTick, t0);
  s2.free();
});

test("future ticks are clamped to now and lag compensation off ignores the client tick", () => {
  const s = new GameSession(R, { mode: "classic", seed: 9, lagComp: true });
  until(s, "swinging");
  runUntil(s, (x) => x.tick >= x.crane.tick0 + 30);
  s.release(s.tick + 40);
  assert.equal(s.drainEvents().find((e) => e.e === "release").lag, 0);
  s.free();

  const off = new GameSession(R, { mode: "classic", seed: 9, lagComp: false });
  until(off, "swinging");
  runUntil(off, (x) => x.tick >= x.crane.tick0 + 30);
  off.release(off.tick - 10);
  assert.equal(off.drainEvents().find((e) => e.e === "release").lag, 0);
  off.free();
});

test("only one release per hanging floor", () => {
  const s = new GameSession(R, { mode: "classic", seed: 9 });
  until(s, "swinging");
  assert.equal(s.release(s.tick), true);
  assert.equal(s.release(s.tick), false);
  s.free();
});

test("snapshots carry only moving bodies; assist adds the landing prediction", () => {
  const s = new GameSession(R, { mode: "classic", seed: 3, assist: true });
  until(s, "swinging");
  s.step();
  const snap = s.snapshot();
  assert.equal(snap.t, "s");
  assert.equal(snap.b.length, 0, "foundation is fixed");
  assert.equal(snap.p.length, 5);
  s.release(s.tick);
  s.step();
  assert.equal(s.snapshot().b.length, 1);
  s.free();
});

test("assist runs score half", () => {
  const a = new GameSession(R, { mode: "classic", seed: 77, assist: true });
  const n = new GameSession(R, { mode: "classic", seed: 77 });
  playDrops(a, 3);
  playDrops(n, 3);
  assert.ok(a.score < n.score);
  a.free();
  n.free();
});

test("daily mode ends in victory at the target height", () => {
  const s = new GameSession(R, { mode: "daily", seed: 2026 });
  playDrops(s, DAILY_TARGET_FLOORS + 5);
  assert.equal(s.state, "over");
  assert.equal(s.result.victory, true);
  assert.equal(s.result.reason, "target_reached");
  assert.equal(s.result.floors, DAILY_TARGET_FLOORS);
  s.free();
});
