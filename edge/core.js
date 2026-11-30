// Stateless edge-function core: one HTTP request per player action, no memory between requests.
//
// The complete game (rules + Rapier world snapshot) travels with the player as a signed, compressed token.
// Each request verifies the token, resumes the world bit-for-bit, applies the action, simulates until the
// next decision point (the next crane, or game over) and returns the motion plus a new token.
//
// Runtime-neutral: only Web APIs (crypto.subtle, CompressionStream, TextEncoder) — runs in edge-function
// runtimes and in Node.js 22 (tests, local preview).

import { MAX_REWIND_TICKS, MODES, SNAPSHOT_EVERY, TICK_RATE } from "../shared/constants.js";
import { seedFromString } from "../shared/kinematics.js";
import { GameSession } from "../server/session.js";

export const TOKEN_VERSION = 1;
export const TOKEN_MAX_AGE_MS = 30 * 60 * 1000; // a game idle for 30 min is abandoned
const MAX_CATCHUP_STEPS = 4 * TICK_RATE; // while the player aims, the tower may still be settling
const MAX_SIM_TICKS = 40 * TICK_RATE; // hard cap per request (a drop resolves in a few seconds)
const MAX_TOKEN_CHARS = 400_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

// ── encoding helpers ─────────────────────────────────────────────────────────

export function b64urlEncode(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(str) {
  const s = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function pipeBytes(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

const hasCompression = typeof CompressionStream === "function" && typeof DecompressionStream === "function";

async function compress(bytes) {
  return hasCompression ? pipeBytes(bytes, new CompressionStream("gzip")) : bytes;
}

async function decompress(bytes, compressed) {
  if (!compressed) return bytes;
  if (!hasCompression) throw new Error("compressed token but no DecompressionStream");
  return pipeBytes(bytes, new DecompressionStream("gzip"));
}

// ── signing ──────────────────────────────────────────────────────────────────

export async function importKey(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("EDGE_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function hmacHex(key, text) {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time check of a hex HMAC over `text`. */
export async function verifyHex(key, text, hex) {
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const sig = new Uint8Array(32);
  for (let i = 0; i < 32; i++) sig[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.verify("HMAC", key, sig, enc.encode(text));
}

// ── game tokens ──────────────────────────────────────────────────────────────
// layout before compression: u32 json length | json | Rapier world snapshot

export async function sealGame(key, meta, session) {
  const { fields, world } = session.exportState();
  const json = enc.encode(JSON.stringify({ v: TOKEN_VERSION, meta, fields }));
  const raw = new Uint8Array(4 + json.length + world.length);
  new DataView(raw.buffer).setUint32(0, json.length);
  raw.set(json, 4);
  raw.set(world, 4 + json.length);
  const body = `${hasCompression ? "z" : "r"}${b64urlEncode(await compress(raw))}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return `${body}.${b64urlEncode(sig)}`;
}

/** Verify and unpack a game token. Returns {meta, fields, world} or null. */
export async function openGame(key, token) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_CHARS) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 2) return null;
  const body = token.slice(0, dot);
  let sig;
  try {
    sig = b64urlDecode(token.slice(dot + 1));
  } catch {
    return null;
  }
  if (!(await crypto.subtle.verify("HMAC", key, sig, enc.encode(body)))) return null;
  const raw = await decompress(b64urlDecode(body.slice(1)), body[0] === "z");
  const n = new DataView(raw.buffer, raw.byteOffset).getUint32(0);
  const head = JSON.parse(dec.decode(raw.subarray(4, 4 + n)));
  if (head.v !== TOKEN_VERSION) return null;
  return { meta: head.meta, fields: head.fields, world: raw.slice(4 + n) };
}

// ── simulation per request ───────────────────────────────────────────────────

function newRunId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return b64urlEncode(b);
}

function randomSeed() {
  return (crypto.getRandomValues(new Uint32Array(1))[0] % (2 ** 31 - 2)) + 1;
}

/** Edge tick that corresponds to wall-clock `now` for this game. */
export function tickAt(meta, now) {
  return meta.anchor.tick + Math.floor(((now - meta.anchor.wall) * TICK_RATE) / 1000);
}

/** Poses of moving bodies; sleeping ones are skipped after the first snapshot (the client keeps them). */
function snapshotOf(session, full) {
  const s = session.snapshot();
  if (!full) {
    s.b = s.b.filter(([id]) => {
      const rec = session.bodies.get(id);
      return rec && !rec.body.isSleeping();
    });
  }
  return s;
}

/**
 * Step until the next decision point. Collects events and snapshots at the normal snapshot rate.
 * Returns {events, snaps, steps}.
 */
function simulate(session, until) {
  const events = [...session.drainEvents()];
  const snaps = [snapshotOf(session, true)];
  let steps = 0;
  while (!until(session) && steps < MAX_SIM_TICKS) {
    session.step();
    steps += 1;
    events.push(...session.drainEvents());
    if (session.tick % SNAPSHOT_EVERY === 0 || session.state === "over") snaps.push(snapshotOf(session, false));
  }
  return { events, snaps, steps };
}

/**
 * New game. `player` is the verified player name (records are bound to it).
 * Returns {init, token, now:tick}.
 */
export async function startGame({ R, key, now, player, mode, assist, lagComp, net, seed: fixedSeed }) {
  mode = MODES.includes(mode) ? mode : "classic";
  const date = new Date(now).toISOString().slice(0, 10);
  // (fixedSeed: tests only; the worker never passes it)
  const seed = mode === "daily" ? seedFromString(`pastel-skyline:${date}`) : (fixedSeed ?? randomSeed());
  const session = new GameSession(R, { seed, mode, assist: assist === true, lagComp: lagComp !== false });
  try {
    const init = session.initMessage();
    init.date = date;
    init.net = net;
    session.drainEvents(); // the init message already contains the first crane
    const meta = { runId: newRunId(), player, drops: 0, net, anchor: { tick: session.tick, wall: now }, issued: now };
    return { init, token: await sealGame(key, meta, session), now: session.tick };
  } finally {
    session.free();
  }
}

/**
 * Apply a release requested at edge tick `tick` (what the player saw). Returns
 * {error, status} or {events, snaps, token|null, now, steps, rewindTicks, meta, result|null}.
 */
export async function dropBlock({ R, key, now, token, tick, lagComp }) {
  const g = await openGame(key, token);
  if (!g) return { status: 400, error: "invalid game token" };
  if (now - g.meta.anchor.wall > TOKEN_MAX_AGE_MS) return { status: 410, error: "game expired" };
  const session = GameSession.importState(R, g);
  try {
    if (session.state !== "swinging") return { status: 409, error: "nothing to release" };
    if (typeof lagComp === "boolean") session.setLagComp(lagComp);

    // 1. bring the world to "now": real steps while anything still moves, then a jump (the crane is
    //    kinematic, so its position at any tick is a pure function of the tick)
    const nowTick = Math.max(session.tick, tickAt(g.meta, now));
    const t0 = session.tick;
    const catchUp = simulate(
      session,
      (s) => s.tick >= nowTick || s.state !== "swinging" || s.isAtRest() || s.tick - t0 >= MAX_CATCHUP_STEPS,
    );
    if (session.state === "swinging") session.tick = Math.max(session.tick, nowTick);

    // 2. the release, rewound to what the player saw (bounded by MAX_REWIND_TICKS)
    let rewindTicks = 0;
    if (session.state === "swinging") {
      session.release(Number(tick));
      const ev = session.outbox.at(-1);
      rewindTicks = ev?.e === "release" ? ev.lag : 0;
    }

    // 3. simulate until the next crane hangs (or the game is over)
    const run = simulate(session, (s) => s.state === "swinging" || s.state === "over");
    const events = [...catchUp.events, ...run.events];
    const snaps = [...catchUp.snaps, ...run.snaps];
    const meta = { ...g.meta, drops: g.meta.drops + 1, anchor: { tick: nowTick, wall: now } };
    const over = session.state === "over";
    return {
      events,
      snaps,
      token: over ? null : await sealGame(key, meta, session),
      now: nowTick,
      steps: catchUp.steps + run.steps,
      rewindTicks,
      meta,
      result: over ? session.result : null,
      lagComp: session.lagComp,
    };
  } finally {
    session.free();
  }
}

export { MAX_REWIND_TICKS };
