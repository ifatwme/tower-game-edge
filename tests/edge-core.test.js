import assert from "node:assert/strict";
import { before, test } from "node:test";

import R from "@dimforge/rapier3d-deterministic-compat";

import { TICK_RATE } from "../shared/constants.js";
import { dropBlock, importKey, openGame, sealGame, startGame, tickAt } from "../edge/core.js";
import { GameSession } from "../server/session.js";
import { bestReleaseTick, centeringAim, playDrops } from "./helpers/bot.js";

const SECRET = "test-secret-test-secret-test-secret-0123";
let key;

before(async () => {
  await R.init();
  key = await importKey(SECRET);
});

/** Wall-clock time at which the game's edge clock reads `tick`. */
const wallAt = (meta, tick) => meta.anchor.wall + Math.ceil(((tick - meta.anchor.tick) * 1000) / TICK_RATE);

/** Play a whole game through tokens only, like the browser does against the edge function. */
async function playViaTokens(seed, maxDrops, aimFn = centeringAim) {
  let t = 1_800_000_000_000;
  const s = await startGame({ R, key, now: t, player: "Tester", mode: "classic", net: "edge", seed });
  let token = s.token;
  const log = [];
  for (let i = 0; i < maxDrops && token; i++) {
    const g = await openGame(key, token);
    const session = GameSession.importState(R, g);
    const aim = aimFn(session);
    const target = bestReleaseTick(session, aim);
    session.free();
    t = Math.max(t, wallAt(g.meta, target));
    const r = await dropBlock({ R, key, now: t, token, tick: tickAt(g.meta, t) });
    assert.ok(!r.error, r.error);
    log.push(r);
    token = r.token;
    t += 500;
  }
  return log;
}

test("a session exported mid-game resumes bit-for-bit", () => {
  const a = new GameSession(R, { seed: 11, mode: "classic" });
  playDrops(a, 6);
  const b = GameSession.importState(R, structuredClone(a.exportState()));
  for (let i = 0; i < 600; i++) {
    a.step();
    b.step();
  }
  assert.equal(b.stateHash(), a.stateHash());
  assert.equal(b.score, a.score);
  a.free();
  b.free();
});

test("a game played entirely through signed tokens builds a tower and is deterministic", async () => {
  const one = await playViaTokens(5, 8);
  const two = await playViaTokens(5, 8);
  const placed = one.flatMap((r) => r.events.filter((e) => e.e === "placed"));
  assert.ok(placed.length >= 7, `placed ${placed.length}`);
  assert.deepEqual(
    one.map((r) => r.events.map((e) => [e.e, e.k, e.score ?? null])),
    two.map((r) => r.events.map((e) => [e.e, e.k, e.score ?? null])),
  );
  // every response ends at a decision point: next crane hanging, with snapshots for the motion
  for (const r of one) {
    assert.ok(r.token);
    assert.equal(r.events.at(-1).e, "crane");
    assert.ok(r.snaps.length > 10);
  }
});

test("sloppy play ends the game and returns the final result without a token", async () => {
  const log = await playViaTokens(9, 40, () => [0.45, 0]);
  const last = log.at(-1);
  assert.equal(last.token, null);
  assert.ok(last.result && last.result.floors >= 0);
  assert.equal(last.events.at(-1).e, "over");
});

test("tampered, foreign and expired tokens are rejected", async () => {
  const now = 1_800_000_000_000;
  const s = await startGame({ R, key, now, player: "Tester", mode: "classic", net: "edge" });
  const flipped = s.token.slice(0, 40) + (s.token[40] === "A" ? "B" : "A") + s.token.slice(41);
  assert.equal((await dropBlock({ R, key, now, token: flipped, tick: 0 })).status, 400);
  const other = await importKey("another-secret-another-secret-another-1");
  assert.equal((await dropBlock({ R, key: other, now, token: s.token, tick: 0 })).status, 400);
  assert.equal((await dropBlock({ R, key, now: now + 31 * 60_000, token: s.token, tick: 0 })).status, 410);
  assert.equal((await dropBlock({ R, key, now, token: "x.y", tick: 0 })).status, 400);
});

test("a release cannot be rewound further than the lag-compensation window", async () => {
  const now = 1_800_000_000_000;
  const s = await startGame({ R, key, now, player: "Tester", mode: "classic", net: "edge" });
  const r = await dropBlock({ R, key, now: now + 10_000, token: s.token, tick: 0 }); // claims 10 s ago
  const rel = r.events.find((e) => e.e === "release");
  assert.equal(rel.relTick, r.now - 30);
  assert.equal(r.rewindTicks, 30);
});

test("tokens stay small enough to send with every drop", async () => {
  const log = await playViaTokens(3, 12);
  const sizes = log.map((r) => r.token?.length ?? 0);
  assert.ok(Math.max(...sizes) < 40_000, `max token ${Math.max(...sizes)} chars`);
});
