import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import WebSocket from "ws";

import { createEdgeNode, loadConfig } from "../server/index.js";

let edge;
let base;
let host;

before(async () => {
  edge = await createEdgeNode({ ...loadConfig({}), registrationsPerHour: 6, maxPerIp: 4 });
  const addr = await edge.listen(0, "127.0.0.1");
  host = `127.0.0.1:${addr.port}`;
  base = `http://${host}`;
});

after(async () => {
  await edge.close();
});

async function register(name) {
  const r = await fetch(`${base}/api/player`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ name }),
  });
  const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { status: r.status, body: await r.json(), cookie, raw: r.headers.get("set-cookie") };
}

function connect(cookie, origin = base) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}/ws`, { headers: { Cookie: cookie, Origin: origin } });
    const inbox = [];
    const waiters = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      inbox.push(m);
      for (const w of [...waiters]) {
        if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    ws.next = (pred, ms = 5000) =>
      new Promise((res, rej) => {
        const hit = inbox.find(pred);
        if (hit) return res(hit);
        const w = { pred, resolve: res };
        waiters.push(w);
        setTimeout(() => rej(new Error("timeout waiting for message")), ms);
      });
    ws.send2 = (o) => ws.send(JSON.stringify(o));
    ws.on("open", () => resolve(ws));
    ws.on("unexpected-response", (_req, res) => reject(Object.assign(new Error("rejected"), { status: res.statusCode })));
    ws.on("error", reject);
  });
}

test("serves the client with caching, compression and a strict CSP", async () => {
  const r = await fetch(`${base}/`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const etag = r.headers.get("etag");
  const again = await fetch(`${base}/`, { headers: { "If-None-Match": etag } });
  assert.equal(again.status, 304);
  assert.equal((await fetch(`${base}/src/main.js`)).status, 404, "sources are not served");
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test("health and live node stats", async () => {
  const h = await (await fetch(`${base}/api/health`)).json();
  assert.equal(h.status, "ok");
  const s = await (await fetch(`${base}/api/stats`)).json();
  assert.ok("now" in s && "totals" in s);
});

test("no guest play: the WebSocket requires a claimed name", async () => {
  await assert.rejects(connect(""), (e) => e.status === 401);
  assert.equal((await (await fetch(`${base}/api/me`)).json()).name, null);
});

test("claiming a name sets an HttpOnly, SameSite cookie and identifies the player", async () => {
  const r = await register("Ada Lovelace");
  assert.equal(r.status, 201);
  assert.match(r.raw, /HttpOnly/);
  assert.match(r.raw, /SameSite=Strict/);
  const me = await (await fetch(`${base}/api/me`, { headers: { Cookie: r.cookie } })).json();
  assert.equal(me.name, "Ada Lovelace");
  assert.deepEqual(me.best, { classic: null, daily: null });
  const dup = await register("ada lovelace");
  assert.equal(dup.status, 400);
});

test("cross-site name claims are refused", async () => {
  const r = await fetch(`${base}/api/player`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ name: "Mallory" }),
  });
  assert.equal(r.status, 403);
  const wrongType = await fetch(`${base}/api/player`, { method: "POST", body: "name=x", headers: { Origin: base } });
  assert.equal(wrongType.status, 415);
});

test("a game streams snapshots and events, and a release is applied", async () => {
  const { cookie } = await register("Grace Hopper");
  await assert.rejects(connect(cookie, "https://evil.example"), (e) => e.status === 403);
  const ws = await connect(cookie);
  const welcome = await ws.next((m) => m.t === "welcome");
  assert.equal(welcome.player, "Grace Hopper");
  ws.send2({ t: "start", mode: "classic", lagComp: true });
  const init = await ws.next((m) => m.t === "init");
  assert.equal(init.mode, "classic");
  assert.ok(init.crane && init.bodies.length === 1);
  const snap = await ws.next((m) => m.t === "s");
  assert.ok(snap.k >= init.k);
  ws.send2({ t: "release", tick: snap.k });
  const rel = await ws.next((m) => m.t === "ev" && m.e === "release");
  assert.equal(rel.relTick, snap.k, "applied at the tick the client saw");
  const moving = await ws.next((m) => m.t === "s" && m.b.length === 1);
  assert.equal(moving.b[0][0], rel.id);
  const placed = await ws.next((m) => m.t === "ev" && (m.e === "placed" || m.e === "miss"), 8000);
  assert.ok(placed);
  ws.send2({ t: "ping", c: 1 });
  assert.ok(await ws.next((m) => m.t === "pong"));
  const stats = await ws.next((m) => m.t === "stats", 3000);
  assert.ok(stats.node.ticksPerSec >= 0);
  ws.close();
});

test("network-distance profile delays the stream", async () => {
  const { cookie } = await register("Slow Link");
  const ws = await connect(cookie);
  await ws.next((m) => m.t === "welcome");
  ws.send2({ t: "cfg", net: "distant", lagComp: true });
  const cfg = await ws.next((m) => m.t === "cfg");
  assert.equal(cfg.net, "distant");
  const t0 = performance.now();
  ws.send2({ t: "ping", c: 2 });
  await ws.next((m) => m.t === "pong" && m.c === 2);
  assert.ok(performance.now() - t0 >= 230, "~240 ms added round trip");
  ws.close();
});

test("daily mode: same seed for everyone today", async () => {
  const seeds = [];
  for (const name of ["Daily One", "Daily Two"]) {
    const { cookie } = await register(name);
    const ws = await connect(cookie);
    await ws.next((m) => m.t === "welcome");
    ws.send2({ t: "start", mode: "daily" });
    const init = await ws.next((m) => m.t === "init");
    assert.equal(init.target, 25);
    seeds.push(init.seed);
    ws.close();
  }
  assert.equal(seeds[0], seeds[1]);
});

test("name claims are rate-limited per network", async () => {
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await register(`Spam Bot ${i}`)).status);
  assert.ok(statuses.includes(429));
});
