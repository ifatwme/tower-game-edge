// Stateless link for the edge-function build: plain HTTPS requests instead of a WebSocket.
//
// The edge function holds no game in memory. Each release is one request carrying the signed game token;
// the response contains the whole simulated motion up to the next crane (snapshots + events, stamped
// with edge ticks) and the next token. The swinging crane needs no traffic at all: its motion is a pure
// function of the edge tick, which the client tracks with a clock offset measured on every response.
//
// The class keeps EdgeLink's interface (events, timeline, interpolation), so the game code is shared.

import { NETWORK_PROFILES, TICK_RATE } from "../../shared/constants.js";
import { EdgeLink } from "./net.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class FunctionLink extends EdgeLink {
  constructor() {
    super(null);
    this.transport = "http";
    this.token = null;
    this.net = "edge";
    this.lagComp = true;
    this.busy = false;
    this.last = null; // {computeMs, steps, frames, bytes, rewindTicks} of the latest drop
    this.totals = { games: 0, placements: 0, collapses: 0 };
    this.rewinds = [];
    this.firstSeen = new Map();
  }

  get oneWayMs() {
    return NETWORK_PROFILES[this.net]?.oneWayMs ?? 0;
  }

  /** JSON request with the optional simulated network distance applied in both directions. */
  async _call(path, body) {
    const extra = this.oneWayMs;
    if (extra) await sleep(extra);
    const t0 = performance.now();
    const res = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const text = await res.text();
    const rtt = performance.now() - t0;
    if (extra) await sleep(extra);
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { ok: res.ok, status: res.status, data, bytes: text.length, rtt: rtt + 2 * extra };
  }

  _rttSample(rtt) {
    if (this.rtt !== null) this.rttJitter += (Math.abs(rtt - this.rtt) - this.rttJitter) * 0.2;
    this.rtt = this.rtt === null ? rtt : this.rtt + (rtt - this.rtt) * 0.3;
    this.dispatchEvent(new CustomEvent("rtt", { detail: rtt }));
  }

  /** Align the local tick clock with the edge's: `edgeTick` was current when the edge answered. */
  _clock(edgeTick, rtt) {
    const sample = edgeTick + ((rtt / 2) * TICK_RATE) / 1000 - EdgeLink.localTicks();
    if (this.offset === null || Math.abs(sample - this.offset) > 30) this.offset = sample;
    else this.offset += (sample - this.offset) * 0.3;
  }

  async connect() {
    const r = await this._call("/api/edge/hello").catch(() => null);
    if (!r || !r.ok || !r.data) throw new Error("edge function unreachable");
    this.welcome = r.data;
    this.connected = true;
    this._rttSample(r.rtt);
    clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      if (!this.busy && document.visibilityState === "visible") {
        this._call("/api/edge/ping")
          .then((p) => p.ok && this._rttSample(p.rtt))
          .catch(() => {});
      }
    }, 2000);
    return r.data;
  }

  send(msg) {
    switch (msg.t) {
      case "cfg":
        if (typeof msg.net === "string" && NETWORK_PROFILES[msg.net]) this.net = msg.net;
        if (typeof msg.lagComp === "boolean") this.lagComp = msg.lagComp;
        this.dispatchEvent(new CustomEvent("cfg", { detail: { net: this.net, lagComp: this.lagComp } }));
        break;
      case "start":
        this._start(msg);
        break;
      case "release":
        this._release(msg.tick);
        break;
      default:
        break;
    }
  }

  async _start(msg) {
    if (typeof msg.net === "string" && NETWORK_PROFILES[msg.net]) this.net = msg.net;
    this.token = null;
    const r = await this._call("/api/edge/start", {
      mode: msg.mode,
      assist: msg.assist,
      lagComp: msg.lagComp,
      net: this.net,
    }).catch(() => null);
    if (!r || !r.ok) {
      this._fail(r);
      return;
    }
    this.totals.games += 1;
    this.token = r.data.token;
    this._rttSample(r.rtt);
    this.resetTimeline();
    this.firstSeen = new Map();
    this.offset = null;
    this._clock(r.data.now, r.rtt);
    this.latestTick = Infinity; // nothing to wait for: the crane is computed locally
    const init = r.data.init;
    // poses of the starting world (everything at rest)
    this.snapshots = [{ k: init.k, bodies: new Map(init.bodies.map((b) => [b.id, b.pose])), p: null }];
    for (const b of init.bodies) this.firstSeen.set(b.id, init.k);
    this.dispatchEvent(new CustomEvent("init", { detail: { ...init, t: "init" } }));
  }

  /** Snapshots skip sleeping bodies, so "has the edge simulated this body yet" is tracked separately. */
  hasBodyAt(id, tick = this.renderTick) {
    const k = this.firstSeen?.get(id);
    return k !== undefined && k <= tick;
  }

  async _release(tick) {
    if (!this.token || this.busy) return;
    this.busy = true;
    const token = this.token;
    this.token = null;
    const r = await this._call("/api/edge/drop", { token, tick, lagComp: this.lagComp }).catch(() => null);
    this.busy = false;
    if (!r || !r.ok) {
      this._fail(r);
      return;
    }
    const d = r.data;
    this.token = d.token;
    this._rttSample(r.rtt);
    this._clock(d.now, r.rtt);
    for (const s of d.snaps) {
      const bodies = new Map();
      for (const b of s.b) {
        bodies.set(b[0], b.slice(1));
        if (!this.firstSeen.has(b[0])) this.firstSeen.set(b[0], s.k);
      }
      this.snapshots.push({ k: s.k, bodies, p: s.p ?? null });
    }
    this.snapshots.sort((a, b) => a.k - b.k);
    for (const ev of d.events) {
      if (ev.e === "placed") this.totals.placements += 1;
      if (ev.e === "collapse") this.totals.collapses += 1;
      this._onMessage(ev); // release: immediately; the rest when the render timeline reaches them
    }
    this.events.sort((a, b) => a.k - b.k);
    this.rewinds.push((d.rewindTicks * 1000) / TICK_RATE);
    if (this.rewinds.length > 20) this.rewinds.shift();
    this.last = {
      computeMs: d.computeMs,
      steps: d.steps,
      frames: d.snaps.length,
      bytes: r.bytes,
      rewindTicks: d.rewindTicks,
    };
    this.meter.snaps += d.snaps.length;
    this.meter.bytes += r.bytes;
    if (d.ranked) this.dispatchEvent(new CustomEvent("ranked", { detail: d.ranked }));
    this._stats();
  }

  _stats() {
    const L = this.last;
    const perStep = L && L.steps ? L.computeMs / L.steps : 0;
    const rew = this.rewinds.length ? this.rewinds.reduce((a, b) => a + b, 0) / this.rewinds.length : 0;
    this.dispatchEvent(
      new CustomEvent("stats", {
        detail: {
          http: true,
          node: {
            sessions: "0 (state in token)",
            ticksPerSec: L ? `${L.steps} steps` : "–",
            stepAvgMs: perStep,
            stepP95Ms: perStep,
            tickLoadPct: L ? L.computeMs : 0,
            bytesOut: L ? L.bytes : 0,
            rttAvgMs: this.rtt,
            rttP95Ms: this.rtt === null ? null : this.rtt + 2 * this.rttJitter,
            rewindAvgMs: rew,
          },
          totals: this.totals,
          you: { rttMs: this.rtt, net: this.net },
        },
      }),
    );
  }

  _fail(r) {
    const status = r?.status ?? 0;
    this.dispatchEvent(new CustomEvent("edge-error", { detail: { status, error: r?.data?.error ?? "unreachable" } }));
  }

  update() {
    const now = performance.now();
    if (now - this.meter.t0 >= 1000) {
      const s = (now - this.meter.t0) / 1000;
      this.meter.snapsPerSec = this.meter.snaps / s;
      this.meter.bytesPerSec = this.meter.bytes / s;
      this.meter.snaps = 0;
      this.meter.bytes = 0;
      this.meter.t0 = now;
    }
    // the edge answered ahead of time: draw its present, no interpolation buffer needed
    if (this.offset !== null) this.renderTick = EdgeLink.localTicks() + this.offset;
    // keep a little history behind the render tick for interpolation
    while (this.snapshots.length > 2 && this.snapshots[1].k < this.renderTick - 2 * TICK_RATE) this.snapshots.shift();
    const due = [];
    while (this.events.length && this.events[0].k <= this.renderTick) due.push(this.events.shift());
    return due;
  }

  bufferTicks() {
    return 0;
  }

  displayDelayMs() {
    return this.rtt === null ? null : this.rtt / 2;
  }
}
