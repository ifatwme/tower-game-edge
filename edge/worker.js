// Pastel Skyline — edge-function build (service-worker syntax: addEventListener("fetch", ...)).
//
// One bundled file serves the game client, simulates every drop with the Rapier physics engine at the
// edge location nearest to the player, and keeps nothing in memory between requests: the game state
// travels with the player as a signed token (see edge/core.js).
//
// Player names and all-time records live on the origin server (the Node.js edge node of this repo).
// The function proxies those few API calls to it and submits finished runs, signed with a shared secret.
//
// Build-time configuration (scripts/build-edge.mjs): ORIGIN_URL, EDGE_SECRET, EDGE_NODE_ID.

import R from "@dimforge/rapier3d-deterministic-compat";

import { MODES, NETWORK_PROFILES, SNAPSHOT_EVERY, TICK_RATE } from "../shared/constants.js";
import { dropBlock, hmacHex, importKey, startGame } from "./core.js";
import appJs from "../web/dist/app.js";
import favicon from "../web/favicon.svg";
import indexHtml from "../web/index.html";
import stylesCss from "../web/styles.css";

/* global __EDGE_CONFIG__ */
const CONFIG = __EDGE_CONFIG__;
const ORIGIN = CONFIG.origin.replace(/\/+$/, "");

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

const BASE_HEADERS = {
  "Content-Security-Policy": CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Edge-Node": CONFIG.node,
};

// the client picks the stateless HTTP transport when it finds this marker
const HTML = indexHtml.replace("<head>", '<head>\n    <meta name="skyline-transport" content="http" />');
const ASSETS = {
  "/": [HTML, "text/html; charset=utf-8", "no-cache"],
  "/index.html": [HTML, "text/html; charset=utf-8", "no-cache"],
  "/styles.css": [stylesCss, "text/css; charset=utf-8", "public, max-age=300"],
  "/favicon.svg": [favicon, "image/svg+xml", "public, max-age=86400"],
  "/dist/app.js": [appJs.replace(/\n\/\/# sourceMappingURL=.*$/m, ""), "text/javascript; charset=utf-8", "public, max-age=300"],
};

// Module-level state survives between requests only while the runtime keeps this instance warm; it is a
// cache (compiled physics engine, imported key), never game state.
let ready = null;
function init() {
  ready ??= Promise.all([R.init(), importKey(CONFIG.secret)]).then(([, key]) => ({ key }));
  return ready;
}

function json(status, obj, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function location(request) {
  // best effort: runtimes that describe the serving location expose it on the request
  const cf = request.cf;
  if (cf && (cf.colo || cf.country)) return [cf.colo, cf.country].filter(Boolean).join(" · ");
  return request.headers.get("x-edge-location") || request.headers.get("x-vercel-id")?.split("::")[0] || "edge";
}

function clientIp(request) {
  const h = request.headers;
  return (
    h.get("cf-connecting-ip") ||
    h.get("true-client-ip") ||
    h.get("x-real-ip") ||
    (h.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/** Call the origin's API, signed so it can trust the forwarded client IP and the function's reports. */
async function originFetch(key, request, path, { method = "GET", body = null } = {}) {
  const ts = String(Date.now());
  const ip = clientIp(request);
  const headers = {
    "X-Edge-Ts": ts,
    "X-Edge-Client-Ip": ip,
    "X-Edge-Sig": await hmacHex(key, `${ts}.${ip}.${method}.${path}.${body ?? ""}`),
    Accept: "application/json",
  };
  const cookie = request.headers.get("cookie");
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers["Content-Type"] = "application/json";
  return fetch(ORIGIN + path, { method, headers, body });
}

/** Pass an origin response through (status, JSON body and the name cookie). */
async function relay(res) {
  const extra = {};
  const cookie = res.headers.get("set-cookie");
  if (cookie) extra["Set-Cookie"] = cookie;
  return new Response(await res.text(), {
    status: res.status,
    headers: { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

async function readJson(request, limit) {
  const text = await request.text();
  if (text.length > limit) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function handleStart(request, key) {
  const body = await readJson(request, 2048);
  if (!body) return json(400, { error: "malformed request" });
  // no guest play: the origin vouches for the player's name
  const me = await originFetch(key, request, "/api/me").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!me) return json(503, { error: "records server unreachable" });
  if (!me.name) return json(401, { error: "claim a name first" });
  const net = typeof body.net === "string" && NETWORK_PROFILES[body.net] ? body.net : "edge";
  const t0 = performance.now();
  const s = await startGame({
    R,
    key,
    now: Date.now(),
    player: me.name,
    mode: MODES.includes(body.mode) ? body.mode : "classic",
    assist: body.assist === true,
    lagComp: body.lagComp !== false,
    net,
  });
  return json(200, { ...s, player: me.name, computeMs: performance.now() - t0 });
}

async function handleDrop(request, key, event) {
  const body = await readJson(request, 500_000);
  if (!body || typeof body.token !== "string") return json(400, { error: "malformed request" });
  const t0 = performance.now();
  const r = await dropBlock({
    R,
    key,
    now: Date.now(),
    token: body.token,
    tick: Number(body.tick),
    lagComp: typeof body.lagComp === "boolean" ? body.lagComp : undefined,
  });
  const computeMs = performance.now() - t0;
  if (r.error) return json(r.status, { error: r.error });

  let ranked = null;
  if (r.result) {
    // finished: submit the edge-simulated result (the client never holds a submittable result)
    const payload = JSON.stringify({
      runId: r.meta.runId,
      player: r.meta.player,
      drops: r.meta.drops,
      result: r.result,
      lagComp: r.lagComp,
      net: r.meta.net,
      ts: Date.now(),
    });
    ranked = await originFetch(key, request, "/api/edge/run", { method: "POST", body: payload })
      .then((res) => res.json())
      .catch(() => ({ ranked: false, error: "records server unreachable" }));
  } else {
    // report the drop so the origin can refuse runs whose state was replayed (one result per drop)
    const payload = JSON.stringify({ runId: r.meta.runId, n: r.meta.drops, ts: Date.now() });
    const log = originFetch(key, request, "/api/edge/drop-log", { method: "POST", body: payload }).catch(() => {});
    if (event && typeof event.waitUntil === "function") event.waitUntil(log);
    else await log;
  }
  return json(200, {
    events: r.events,
    snaps: r.snaps,
    token: r.token,
    now: r.now,
    steps: r.steps,
    rewindTicks: r.rewindTicks,
    computeMs,
    ranked,
  });
}

export async function handle(request, event) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  try {
    if (method === "GET" || method === "HEAD") {
      const asset = ASSETS[path];
      if (asset) {
        return new Response(method === "HEAD" ? null : asset[0], {
          headers: { ...BASE_HEADERS, "Content-Type": asset[1], "Cache-Control": asset[2] },
        });
      }
    }
    if (!path.startsWith("/api/")) return json(404, { error: "not found" });
    if (method === "POST" && !sameOrigin(request)) return json(403, { error: "forbidden" });

    const { key } = await init();
    switch (`${method} ${path}`) {
      case "GET /api/health":
        return json(200, { status: "ok", node: CONFIG.node, transport: "http" });
      case "GET /api/edge/hello":
        return json(200, {
          t: "welcome",
          node: CONFIG.node,
          region: location(request),
          transport: "http",
          tickRate: TICK_RATE,
          snapshotEvery: SNAPSHOT_EVERY,
          profiles: NETWORK_PROFILES,
        });
      case "GET /api/edge/ping":
        return json(200, { t: Date.now() });
      case "POST /api/edge/start":
        return await handleStart(request, key);
      case "POST /api/edge/drop":
        return await handleDrop(request, key, event);
      // names and records: answered by the origin
      case "GET /api/me":
        return relay(await originFetch(key, request, "/api/me"));
      case "GET /api/leaderboard": {
        const mode = MODES.includes(url.searchParams.get("mode")) ? url.searchParams.get("mode") : "classic";
        return relay(await originFetch(key, request, `/api/leaderboard?mode=${mode}`));
      }
      case "POST /api/player":
      case "POST /api/me/forget": {
        const body = await request.text();
        if (body.length > 1024) return json(413, { error: "request too large" });
        return relay(await originFetch(key, request, path, { method: "POST", body }));
      }
      default:
        return json(404, { error: "not found" });
    }
  } catch (err) {
    return json(502, { error: "edge function error", detail: String(err?.message ?? err).slice(0, 200) });
  }
}

addEventListener("fetch", (event) => {
  event.respondWith(handle(event.request, event));
});
