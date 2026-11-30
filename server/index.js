// Pastel Skyline edge node: serves the game, runs every player's physics world at 60 Hz and streams it
// back over WebSocket. Standard library + `ws` + the Rapier physics engine; no database, no cloud services.

import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import R from "@dimforge/rapier3d-deterministic-compat";
import { WebSocketServer } from "ws";

import { DT, MODES, NETWORK_PROFILES, SNAPSHOT_EVERY, TICK_RATE } from "../shared/constants.js";
import { seedFromString } from "../shared/kinematics.js";
import { Records } from "./records.js";
import { GameSession } from "./session.js";
import { NodeStats } from "./stats.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WEB_DIR = join(ROOT, "web");

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join("; ");

const COOKIE = "skyline_player";

function readCookie(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        resolve(null);
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".map": "application/json; charset=utf-8",
};

export function loadConfig(env = process.env) {
  return {
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 8787),
    nodeId: env.EDGE_NODE_ID ?? "edge-node-01",
    region: env.EDGE_REGION ?? "local",
    dataDir: env.DATA_DIR || null,
    maxSessions: Number(env.MAX_SESSIONS ?? 60),
    maxPerIp: Number(env.MAX_SESSIONS_PER_IP ?? 4),
    trustProxy: env.TRUST_PROXY === "1",
    cookieSecure: env.COOKIE_SECURE === "1",
    idleSec: Number(env.IDLE_TIMEOUT_SEC ?? 180), // no input, not in a game
    idleGameSec: Number(env.IDLE_GAME_TIMEOUT_SEC ?? 600), // no input during a game
    registrationsPerHour: Number(env.REGISTRATIONS_PER_IP_PER_HOUR ?? 5),
    // shared with the edge-function build (edge/worker.js); unset = edge-function endpoints disabled
    edgeSecret: env.EDGE_SHARED_SECRET && env.EDGE_SHARED_SECRET.length >= 32 ? env.EDGE_SHARED_SECRET : null,
  };
}

/** Static assets, read once at start-up with a strong ETag and a pre-compressed copy. */
class StaticFiles {
  static PUBLIC = new Set(["/index.html", "/styles.css", "/favicon.svg"]);

  constructor(dir) {
    this.dir = dir;
    this.cache = new Map();
  }

  get(urlPath) {
    let p = decodeURIComponent(urlPath.split("?")[0]);
    if (p === "/") p = "/index.html";
    // only the shipped client is public (not the sources under web/src)
    if (!StaticFiles.PUBLIC.has(p) && !p.startsWith("/dist/")) return null;
    if (this.cache.has(p)) return this.cache.get(p);
    const full = normalize(join(this.dir, p));
    if (!full.startsWith(this.dir + "/")) return null;
    let st;
    try {
      st = statSync(full);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    const raw = readFileSync(full);
    const ext = extname(full);
    const asset = {
      raw,
      gz: gzipSync(raw, { level: 9 }),
      etag: `"${createHash("sha256").update(raw).digest("hex").slice(0, 20)}"`,
      type: MIME[ext] ?? "application/octet-stream",
      cache: ext === ".html" ? "no-cache" : "public, max-age=300, must-revalidate",
    };
    this.cache.set(p, asset);
    return asset;
  }
}

/** One WebSocket connection = one player (one session at a time). */
class Client {
  constructor(node, ws, ip, player) {
    this.node = node;
    this.ws = ws;
    this.ip = ip;
    this.player = player; // {id, name}: every game belongs to a named player
    this.session = null;
    this.profile = "edge";
    this.delayMs = 0;
    this.rtt = null;
    this.lastActive = Date.now();
    this.msgWindowStart = Date.now();
    this.msgCount = 0;
    this.strikes = 0;
    this.closed = false;
  }

  send(obj) {
    if (this.closed) return;
    const str = JSON.stringify(obj);
    this.node.stats.recordOut(str.length);
    if (this.delayMs > 0) {
      setTimeout(() => this._rawSend(str), this.delayMs);
    } else {
      this._rawSend(str);
    }
  }

  _rawSend(str) {
    if (!this.closed && this.ws.readyState === this.ws.OPEN) this.ws.send(str);
  }

  onMessage(data) {
    this.node.stats.recordIn();
    const now = Date.now();
    if (now - this.msgWindowStart > 1000) {
      if (this.msgCount > 60) this.strikes += 1;
      this.msgWindowStart = now;
      this.msgCount = 0;
    }
    this.msgCount += 1;
    if (this.strikes >= 3) {
      this.ws.close(1008, "rate limit");
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== "string") return;
    // Simulated network distance: inbound messages are delayed as well.
    if (this.delayMs > 0) setTimeout(() => this.handle(msg), this.delayMs);
    else this.handle(msg);
  }

  handle(msg) {
    if (this.closed) return;
    switch (msg.t) {
      case "start":
        this.lastActive = Date.now();
        this.start(msg);
        break;
      case "release":
        this.lastActive = Date.now();
        if (this.session) {
          const before = this.session.tick;
          if (this.session.release(Number(msg.tick))) {
            const ev = this.session.outbox.at(-1);
            this.node.stats.recordRewind(((before - ev.relTick) * 1000) / TICK_RATE);
            this.flushEvents();
          }
        }
        break;
      case "cfg":
        this.lastActive = Date.now();
        this.configure(msg);
        break;
      case "ping":
        this.send({ t: "pong", c: msg.c, k: this.session ? this.session.tick : null });
        break;
      case "pong":
        if (Number.isFinite(msg.s)) this.rtt = performance.now() - msg.s;
        break;
      default:
        break;
    }
  }

  configure(msg) {
    if (typeof msg.net === "string" && NETWORK_PROFILES[msg.net]) {
      this.profile = msg.net;
      this.delayMs = NETWORK_PROFILES[msg.net].oneWayMs;
    }
    if (typeof msg.lagComp === "boolean" && this.session) this.session.setLagComp(msg.lagComp);
    this.send({
      t: "cfg",
      net: this.profile,
      lagComp: this.session ? this.session.lagComp : msg.lagComp !== false,
    });
  }

  start(msg) {
    const mode = MODES.includes(msg.mode) ? msg.mode : "classic";
    if (typeof msg.net === "string" && NETWORK_PROFILES[msg.net]) {
      this.profile = msg.net;
      this.delayMs = NETWORK_PROFILES[msg.net].oneWayMs;
    }
    this.endSession();
    const date = new Date().toISOString().slice(0, 10);
    const seed = mode === "daily" ? seedFromString(`pastel-skyline:${date}`) : randomInt(1, 2 ** 31 - 1);
    this.session = new GameSession(R, {
      seed,
      mode,
      assist: msg.assist === true,
      lagComp: msg.lagComp !== false,
    });
    this.node.stats.totals.games += 1;
    const init = this.session.initMessage();
    init.net = this.profile;
    init.date = date;
    this.session.drainEvents(); // the init message already contains the first crane
    this.send(init);
  }

  /** Called by the node loop after stepping. */
  afterStep() {
    const s = this.session;
    if (!s) return;
    this.flushEvents();
    // the final snapshot is always sent: the client's render timeline must reach the last event's tick
    if (s.tick % SNAPSHOT_EVERY === 0 || s.state === "over") this.send(s.snapshot());
    if (s.state === "over") {
      const saved = this.node.records.saveRun(this.player.id, s.result, { lagComp: s.lagComp, net: this.profile });
      if (s.result.perfects) this.node.stats.totals.perfects += s.result.perfects;
      this.send({ t: "ranked", mode: s.mode, ...saved, board: this.node.records.board(s.mode, 10) });
      this.endSession();
    }
  }

  flushEvents() {
    if (!this.session) return;
    for (const ev of this.session.drainEvents()) {
      this.node.stats.recordEvent(ev.e);
      this.send(ev);
    }
  }

  endSession() {
    if (this.session) {
      this.session.free();
      this.session = null;
    }
  }

  close() {
    this.closed = true;
    this.endSession();
  }
}

export async function createEdgeNode(config = loadConfig()) {
  await R.init();
  const stats = new NodeStats();
  const records = new Records(config.dataDir ? join(config.dataDir, "records.sqlite") : ":memory:");
  const files = new StaticFiles(WEB_DIR);
  const clients = new Set();
  const node = { config, stats, records, clients };
  const registrations = new Map(); // ip -> timestamps of recent name claims (rate limit)
  const edgeRuns = new Map(); // runId -> {seen:Set(drop numbers), tainted, done, exp} (edge-function games)

  const baseHeaders = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "X-Edge-Node": config.nodeId,
    "X-Edge-Region": config.region,
  };

  function sendJson(res, status, obj, extra = {}) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      ...baseHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body),
      ...extra,
    });
    res.end(res.req.method === "HEAD" ? undefined : body);
  }

  function playerFromRequest(req) {
    return records.authenticate(readCookie(req.headers.cookie, COOKIE));
  }

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // non-browser clients; browsers always send Origin on POST
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  function cookieHeader(req, value, maxAge) {
    const https = config.cookieSecure || (config.trustProxy && req.headers["x-forwarded-proto"] === "https");
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${https ? "; Secure" : ""}`;
  }

  /** Request signed by the edge-function build with the shared secret (fresh within 5 minutes). */
  function edgeSigned(req, body = "") {
    if (!config.edgeSecret) return false;
    const ts = req.headers["x-edge-ts"];
    if (typeof ts !== "string" || !(Math.abs(Date.now() - Number(ts)) < 300e3)) return false;
    const ip = req.headers["x-edge-client-ip"] ?? "";
    const expect = createHmac("sha256", config.edgeSecret)
      .update(`${ts}.${ip}.${req.method}.${req.url}.${body}`)
      .digest();
    const got = Buffer.from(String(req.headers["x-edge-sig"] ?? ""), "hex");
    return got.length === expect.length && timingSafeEqual(got, expect);
  }

  function edgeRun(runId) {
    const now = Date.now();
    for (const [id, r] of edgeRuns) if (r.exp < now) edgeRuns.delete(id);
    let run = edgeRuns.get(runId);
    if (!run) {
      if (edgeRuns.size >= 20000) return null;
      run = { seen: new Set(), tainted: false, done: false, exp: now + 6 * 3600e3 };
      edgeRuns.set(runId, run);
    }
    return run;
  }

  /**
   * Reports from the edge-function build. Each drop of a game is reported once; a drop number seen twice
   * means an earlier game state was replayed (to retry a drop), and the run is not recorded.
   */
  async function handleEdgeReport(req, res, url) {
    const body = await readBody(req, 8192);
    if (body === null) return sendJson(res, 413, { error: "request too large" });
    if (!edgeSigned(req, body)) return sendJson(res, 403, { error: "forbidden" });
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      return sendJson(res, 400, { error: "malformed JSON" });
    }
    if (typeof msg.runId !== "string" || msg.runId.length > 40) return sendJson(res, 400, { error: "bad run" });
    const run = edgeRun(msg.runId);
    if (!run) return sendJson(res, 503, { error: "busy" });
    if (url.pathname === "/api/edge/drop-log") {
      const n = Number(msg.n);
      if (run.seen.has(n) || run.done) run.tainted = true;
      run.seen.add(n);
      return sendJson(res, 200, { ok: true });
    }
    // /api/edge/run: a finished game
    const r = msg.result;
    const ok =
      r && MODES.includes(r.mode) && [r.score, r.floors, r.perfects, r.maxCombo, r.seed].every(Number.isSafeInteger);
    if (!ok) return sendJson(res, 400, { error: "bad result" });
    const fail = (error) => sendJson(res, 200, { t: "ranked", mode: r.mode, ranked: false, rank: null, error, board: records.board(r.mode, 10) });
    const player = playerFromRequest(req);
    if (!player || player.name !== msg.player) return fail("This game was started under a different name.");
    if (run.done) return fail("This game was already recorded.");
    if (run.seen.has(Number(msg.drops))) run.tainted = true;
    run.done = true;
    if (run.tainted) return fail("An earlier game state was replayed, so this run was not recorded.");
    const saved = records.saveRun(player.id, r, { lagComp: msg.lagComp !== false, net: String(msg.net ?? "edge").slice(0, 16) });
    stats.totals.games += 1;
    if (r.perfects) stats.totals.perfects += r.perfects;
    return sendJson(res, 200, { t: "ranked", mode: r.mode, ...saved, board: records.board(r.mode, 10) });
  }

  async function handlePost(req, res, url) {
    if (url.pathname === "/api/edge/run" || url.pathname === "/api/edge/drop-log") return handleEdgeReport(req, res, url);
    if (!sameOrigin(req)) return sendJson(res, 403, { error: "forbidden" });
    if (url.pathname === "/api/player") {
      if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
        return sendJson(res, 415, { error: "expected application/json" });
      }
      const body = await readBody(req, 1024);
      if (body === null) return sendJson(res, 413, { error: "request too large" });
      let name;
      try {
        name = JSON.parse(body).name;
      } catch {
        return sendJson(res, 400, { error: "malformed JSON" });
      }
      // proxied by the edge-function build: the signed header carries the player's address
      const ip = edgeSigned(req, body) ? `edge:${req.headers["x-edge-client-ip"]}` : clientIp(req);
      const now = Date.now();
      const recent = (registrations.get(ip) ?? []).filter((t) => now - t < 3600e3);
      if (recent.length >= config.registrationsPerHour) {
        return sendJson(res, 429, { error: "Too many new names from your network. Try again later." });
      }
      const r = records.register(name);
      if (r.error) return sendJson(res, 400, { error: r.error });
      recent.push(now);
      registrations.set(ip, recent);
      return sendJson(res, 201, { name: r.player.name }, { "Set-Cookie": cookieHeader(req, r.token, 63072000) });
    }
    if (url.pathname === "/api/me/forget") {
      const player = playerFromRequest(req);
      if (!player) return sendJson(res, 401, { error: "no player" });
      records.forget(player.id);
      for (const c of clients) if (c.player.id === player.id) c.ws.close(1000, "forgotten");
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": cookieHeader(req, "", 0) });
    }
    return sendJson(res, 404, { error: "not found" });
  }

  const server = createHttpServer((req, res) => {
    const url = new URL(req.url, "http://edge.local");
    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      handlePost(req, res, url).catch(() => sendJson(res, 500, { error: "internal error" }));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "method not allowed" }, { Allow: "GET, HEAD" });
      return;
    }
    switch (url.pathname) {
      case "/api/health":
        sendJson(res, 200, { status: "ok", node: config.nodeId, region: config.region });
        return;
      case "/api/stats":
        sendJson(res, 200, { node: config.nodeId, region: config.region, ...stats.snapshot() });
        return;
      case "/api/leaderboard": {
        const mode = MODES.includes(url.searchParams.get("mode")) ? url.searchParams.get("mode") : "classic";
        sendJson(res, 200, { mode, entries: records.board(mode) });
        return;
      }
      case "/api/me": {
        const player = playerFromRequest(req);
        if (!player) {
          sendJson(res, 200, { name: null }); // not an error: the client shows the name screen
          return;
        }
        sendJson(res, 200, {
          name: player.name,
          best: Object.fromEntries(MODES.map((m) => [m, records.bestOf(player.id, m)])),
        });
        return;
      }
      default:
        break;
    }
    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const asset = files.get(url.pathname);
    if (!asset) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const headers = {
      ...baseHeaders,
      "Content-Type": asset.type,
      "Cache-Control": asset.cache,
      ETag: asset.etag,
      Vary: "Accept-Encoding",
    };
    if (req.headers["if-none-match"] === asset.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] ?? "");
    const body = gz ? asset.gz : asset.raw;
    if (gz) headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });

  function clientIp(req) {
    if (config.trustProxy) {
      const real = req.headers["x-real-ip"];
      if (typeof real === "string" && real) return real;
    }
    return req.socket.remoteAddress ?? "?";
  }

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://edge.local");
    const reject = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (url.pathname !== "/ws") return reject(404, "Not Found");
    const origin = req.headers.origin;
    if (origin) {
      let host;
      try {
        host = new URL(origin).host;
      } catch {
        host = null;
      }
      if (host !== req.headers.host) return reject(403, "Forbidden");
    }
    const player = playerFromRequest(req);
    if (!player) return reject(401, "Unauthorized"); // no guest play: claim a name first
    const ip = clientIp(req);
    if (clients.size >= config.maxSessions) return reject(503, "Service Unavailable");
    let perIp = 0;
    for (const c of clients) if (c.ip === ip) perIp += 1;
    if (perIp >= config.maxPerIp) return reject(429, "Too Many Requests");

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = new Client(node, ws, ip, player);
      clients.add(client);
      ws.on("message", (data) => client.onMessage(data));
      ws.on("close", () => {
        client.close();
        clients.delete(client);
      });
      ws.on("error", () => ws.terminate());
      client.send({
        t: "welcome",
        node: config.nodeId,
        region: config.region,
        player: player.name,
        tickRate: TICK_RATE,
        snapshotEvery: SNAPSHOT_EVERY,
        profiles: NETWORK_PROFILES,
      });
    });
  });

  // ── fixed-rate simulation loop ────────────────────────────────────────────
  const tickMs = DT * 1000;
  let epoch = performance.now();
  let ticksDone = 0;
  let timer = null;
  let running = true;

  function loop() {
    if (!running) return;
    const now = performance.now();
    let due = Math.floor((now - epoch) / tickMs) - ticksDone;
    if (due > 5) {
      // fell far behind (paused process): skip instead of fast-forwarding everyone
      ticksDone += due - 5;
      due = 5;
    }
    const busy0 = performance.now();
    for (let i = 0; i < due; i++) {
      ticksDone += 1;
      for (const c of clients) {
        if (!c.session) continue;
        stats.recordStep(c.session.step());
        c.afterStep();
      }
    }
    stats.recordLoop(performance.now() - busy0);
    const next = epoch + (ticksDone + 1) * tickMs;
    timer = setTimeout(loop, Math.max(0, next - performance.now()));
  }
  timer = setTimeout(loop, tickMs);

  // once per second: roll stats, ping clients, push live telemetry, enforce idle timeout
  const secTimer = setInterval(() => {
    stats.roll(
      [...clients].filter((c) => c.session).length,
      [...clients].map((c) => c.rtt),
    );
    const snap = stats.last;
    const now = Date.now();
    for (const c of clients) {
      if (c.closing) continue;
      const limit = (c.session ? config.idleGameSec : config.idleSec) * 1000;
      if (now - c.lastActive > limit) {
        // tell the player why before closing (the close frame reason alone is easy to miss)
        c.send({ t: "bye", reason: "idle", minutes: Math.round(limit / 60000) });
        setTimeout(() => c.ws.close(1000, "idle"), c.delayMs + 50);
        c.closing = true;
        continue;
      }
      c.send({ t: "ping", s: performance.now() });
      c.send({
        t: "stats",
        node: snap,
        totals: stats.totals,
        you: { rttMs: c.rtt === null ? null : Math.round(c.rtt * 10) / 10, net: c.profile },
      });
    }
  }, 1000);

  async function listen(port = config.port, host = config.host) {
    await new Promise((ok) => server.listen(port, host, ok));
    return server.address();
  }

  async function close() {
    running = false;
    clearTimeout(timer);
    clearInterval(secTimer);
    for (const c of clients) {
      c.ws.terminate();
      c.close();
    }
    clients.clear();
    records.close();
    await new Promise((ok) => {
      wss.close(() => server.close(() => ok()));
      server.closeAllConnections?.();
    });
  }

  return { server, listen, close, node, resetClock: () => ((epoch = performance.now()), (ticksDone = 0)) };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  const edge = await createEdgeNode(config);
  const addr = await edge.listen();
  console.log(`Pastel Skyline edge node ${config.nodeId} (${config.region}) on http://${addr.address}:${addr.port}`);
  const stop = async () => {
    await edge.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
