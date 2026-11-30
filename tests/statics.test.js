import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeStack, stabilityRatio } from "../server/statics.js";

const floor = (x, z = 0, mass = 1, w = 1.4, d = 1.4) => ({ x, z, w, d, mass });

test("a centred stack is stable with the full half-width as margin", () => {
  const a = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0), floor(0)]);
  assert.ok(Math.abs(a.margin - 0.7) < 1e-9);
  assert.equal(stabilityRatio(a.margin, 0.7), 1);
});

test("the centre of mass above an interface must stay inside its contact area", () => {
  // each floor shifted 0.3 m further: the top three floors' centre of mass is beyond floor 1's edge
  const a = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0.3), floor(0.6), floor(0.9), floor(1.2)]);
  assert.ok(a.margin < 0, `margin ${a.margin}`);
  assert.ok(a.interface >= 1);
});

test("a mild lean is stable and reports a reduced margin", () => {
  const a = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0.1), floor(0.2), floor(0.3)]);
  assert.ok(a.margin > 0 && a.margin < 0.7);
});

test("mass matters: a heavy top floor pulls the centre of mass outward", () => {
  const light = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0.5, 0, 0.55)]);
  const heavy = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0.5, 0, 1.7)]);
  assert.equal(light.margin, heavy.margin, "single floor on top: only its own position matters");
  const lightTwo = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0.3), floor(0.6, 0, 0.55)]);
  const heavyTwo = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0), floor(0.3), floor(0.6, 0, 1.7)]);
  assert.ok(heavyTwo.margin < lightTwo.margin);
});

test("floors without any contact report a negative margin", () => {
  const a = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(3)]);
  assert.ok(a.margin < 0);
});

test("lean along z is detected as well", () => {
  const a = analyzeStack([floor(0, 0, 4, 1.9, 1.9), floor(0, 0), floor(0, 0.8), floor(0, 1.6)]);
  assert.ok(a.margin < 0);
});
