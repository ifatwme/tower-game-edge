// The built edge-function file, run in a Web-API-only sandbox, against a real origin (records) server.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import R from "@dimforge/rapier3d-deterministic-compat";

import { importKey, openGame, tickAt } from "../edge/core.js";
import { createEdgeNode, loadConfig } from "../server/index.js";
import { GameSession } from "../server/session.js";
import { serveWorker } from "../scripts/edge-local.mjs";
import { bestReleaseTick } from "./helpers/bot.js";

const SECRET = "integration-secret-integration-secret-42";
const dir = mkdtempSync(join(tmpdir(), "skyline-edge-"));
const bundle = join(dir, "edge.js");
let origin;
let edge;
let base;
let key;

before(async () => {
  await R.init();
  key = await importKey(SECRET);
  origin = await createEdgeNode({ ...loadConfig({}), edgeSecret: SECRET, registrationsPerHour: 50 });
  const o = await origin.listen(0, "127.0.0.1");
  const built = spawnSync(process.execPath, ["scripts/build-edge.mjs"], {
    env: { ...process.env, ORIGIN_URL: `http://127.0.0.1:${o.port}`, EDGE_SECRET: SECRET, OUT: bundle },
    encoding: "utf8",
  });
  assert.equal(built.status, 0, built.stderr);
  edge = await serveWorker(bundle, 0);
  base = `http://127.0.0.1:${edge.server.address().port}`;
});

after(async () => {
  edge?.server.close();
  await origin?.close();
  rmSync(dir, { recursive: true, force: true });
});

function client() {
  let cookie = "";
  return async (path, body) => {
    const headers = { Origin: base };
    if (cookie) headers.Cookie = cookie;
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Release at the best moment within the next 2.5 s for `aim`, waiting in real time like a player. */
async function drop(call, token, aim) {
  const g = await openGame(key, token);
  const session = GameSession.importState(R, g);
  const target = bestReleaseTick(session, aim, 150);
  session.free();
  while (tickAt(g.meta, Date.now()) < target) await sleep(5);
  return call("/api/edge/drop", { token, tick: target });
}

test("the bundle serves the client and marks the page for the stateless transport", async () => {
  const call = client();
  const page = await fetch(base + "/").then((r) => r.text());
  assert.match(page, /name="skyline-transport" content="http"/);
  const js = await fetch(base + "/dist/app.js");
  assert.equal(js.status, 200);
  assert.ok((await js.text()).length > 100_000);
  const hello = await call("/api/edge/hello");
  assert.equal(hello.data.transport, "http");
  assert.equal(hello.data.region, "local");
});

test("no guest play: starting a game needs a name claimed through the origin", async () => {
  const call = client();
  assert.equal((await call("/api/edge/start", { mode: "classic" })).status, 401);
  const reg = await call("/api/player", { name: `Edge ${Date.now() % 1e5}` });
  assert.equal(reg.status, 201);
  assert.equal((await call("/api/me")).data.name, reg.data.name);
  const s = await call("/api/edge/start", { mode: "classic" });
  assert.equal(s.status, 200);
  assert.ok(s.data.token && s.data.init.crane);
});

test("a game simulated by the edge function is recorded under the player's name", async () => {
  const call = client();
  const name = `Lean ${Date.now() % 1e5}`;
  await call("/api/player", { name });
  let token = (await call("/api/edge/start", { mode: "classic" })).data.token;
  let last = null;
  let placed = 0;
  for (let i = 0; i < 30 && token; i++) {
    const r = await drop(call, token, [0.12, 0.05]); // a deliberately leaning tower
    assert.equal(r.status, 200, JSON.stringify(r.data));
    placed += r.data.events.filter((e) => e.e === "placed").length;
    assert.ok(r.data.steps > 0 && r.data.snaps.length > 0);
    token = r.data.token;
    last = r.data;
  }
  assert.equal(token, null, "the leaning tower should have come down");
  assert.ok(placed >= 2);
  assert.equal(last.ranked.ranked, true, JSON.stringify(last.ranked));
  assert.ok(last.ranked.board.some((e) => e.name === name));
  const me = await call("/api/me");
  assert.equal(me.data.best.classic.score, last.events.find((e) => e.e === "over").result.score);
});

test("replaying an earlier game state (to retry a drop) gets the run refused", async () => {
  const call = client();
  await call("/api/player", { name: `Retry ${Date.now() % 1e5}` });
  const t0 = (await call("/api/edge/start", { mode: "classic" })).data.token;
  const r1 = await drop(call, t0, [0, 0]);
  await drop(call, t0, [0.05, 0]); // second attempt at drop 1
  await edge.worker.settled();
  let token = r1.data.token;
  let last = null;
  for (let i = 0; i < 30 && token; i++) {
    const r = await drop(call, token, [0.12, 0.05]);
    token = r.data.token;
    last = r.data;
  }
  assert.equal(last.ranked.ranked, false);
  assert.match(last.ranked.error, /replayed/);
});

test("the origin ignores unsigned or forged edge reports", async () => {
  const url = `http://127.0.0.1:${origin.server.address().port}/api/edge/run`;
  const body = JSON.stringify({ runId: "x", player: "Nobody", drops: 1, result: { mode: "classic", score: 99999 } });
  const plain = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  assert.equal(plain.status, 403);
  const forged = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Edge-Ts": String(Date.now()), "X-Edge-Sig": "0".repeat(64) },
    body,
  });
  assert.equal(forged.status, 403);
});
