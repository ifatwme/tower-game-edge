import assert from "node:assert/strict";
import { test } from "node:test";

import { Records, hashToken, validateName } from "../server/records.js";

const result = (o = {}) => ({
  mode: "classic",
  score: 100,
  floors: 5,
  perfects: 1,
  maxCombo: 1,
  reason: "collapse",
  seed: 1,
  assist: false,
  victory: false,
  building: null,
  shape: [],
  ...o,
});
const meta = { lagComp: true, net: "edge" };

test("name validation", () => {
  assert.ok(validateName("ab").error);
  assert.ok(validateName("a".repeat(17)).error);
  assert.ok(validateName("<script>").error);
  assert.ok(validateName(" admin ").error, "reserved");
  assert.ok(validateName("Guest").error, "no guest names");
  assert.ok(validateName("bitchface").error, "blocked words");
  assert.equal(validateName("  Sky   Builder ").name, "Sky Builder");
  assert.equal(validateName("Fatemeh_92").name, "Fatemeh_92");
  assert.ok(validateName("فاطمه").name, "non-latin letters are fine");
});

test("names are unique case-insensitively and across look-alikes", () => {
  const r = new Records();
  assert.ok(r.register("Tester").player);
  assert.ok(r.register("tester").error);
  assert.ok(r.register("T3ster").error);
  assert.ok(r.register("Te_ster").error);
  r.close();
});

test("tokens authenticate, only their hash is stored", () => {
  const r = new Records();
  const { player, token } = r.register("Builder");
  assert.equal(r.authenticate(token).id, player.id);
  assert.equal(r.authenticate("x".repeat(43)), null);
  assert.equal(r.authenticate(undefined), null);
  const row = r.db.prepare("SELECT token_hash FROM players WHERE id = ?").get(player.id);
  assert.equal(row.token_hash, hashToken(token));
  assert.notEqual(row.token_hash, token);
  r.close();
});

test("best run per player, ranked all-time", () => {
  const r = new Records();
  const a = r.register("Alpha").player;
  const b = r.register("Bravo").player;
  r.saveRun(a.id, result({ score: 300 }), meta);
  r.saveRun(a.id, result({ score: 120 }), meta);
  const sb = r.saveRun(b.id, result({ score: 200 }), meta);
  assert.equal(sb.rank, 2);
  assert.equal(sb.personalBest, true);
  const board = r.board("classic");
  assert.deepEqual(board.map((e) => [e.name, e.score]), [
    ["Alpha", 300],
    ["Bravo", 200],
  ]);
  const again = r.saveRun(b.id, result({ score: 150 }), meta);
  assert.equal(again.personalBest, false);
  assert.equal(again.best.score, 200);
  r.close();
});

test("boards are per mode", () => {
  const r = new Records();
  const a = r.register("Alpha").player;
  r.saveRun(a.id, result({ score: 300 }), meta);
  r.saveRun(a.id, result({ mode: "daily", score: 900 }), meta);
  assert.equal(r.board("classic")[0].score, 300);
  assert.equal(r.board("daily")[0].score, 900);
  assert.equal(r.bestOf(a.id, "daily").score, 900);
  r.close();
});

test("assist runs and empty runs are not saved", () => {
  const r = new Records();
  const a = r.register("Alpha").player;
  assert.equal(r.saveRun(a.id, result({ assist: true }), meta).ranked, false);
  assert.equal(r.saveRun(a.id, result({ floors: 0 }), meta).ranked, false);
  assert.equal(r.board("classic").length, 0);
  r.close();
});

test("forget deletes the player and all records; moderation can rename and remove", () => {
  const r = new Records();
  const a = r.register("Alpha").player;
  r.saveRun(a.id, result({ score: 300 }), meta);
  r.saveRun(a.id, result({ mode: "daily", score: 500, victory: true }), meta);
  r.forget(a.id);
  assert.equal(r.board("classic").length, 0);
  assert.equal(r.board("daily").length, 0);
  assert.ok(r.register("Alpha").player, "name is free again");

  r.register("Rude Name");
  assert.ok(r.rename("rude name", "Nice Name").ok);
  assert.ok(r.remove("Nice Name").ok);
  assert.ok(r.remove("Nobody").error);
  r.close();
});
