// Link to the edge node: WebSocket protocol, clock alignment, snapshot buffer and edge-tick-ordered events.
//
// Timeline: the client draws the edge world at `renderTick`, slightly behind the newest snapshot it has
// received (an interpolation buffer). Snapshots are interpolated; events (new crane, placement, collapse,
// ...) are applied when the render timeline reaches the tick at which they happened on the edge, so
// sounds and score pop-ups line up with what is on screen.

import { TICK_RATE } from "../../shared/constants.js";

const KEEP_SNAPSHOT_TICKS = 3 * TICK_RATE;

export class EdgeLink extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.ws = null;
    this.connected = false;
    this.welcome = null;
    this.snapshots = []; // [{k, bodies: Map(id -> pose[7]), p}]
    this.events = []; // edge-tick-ordered queue
    this.offset = null; // edge tick - local tick, as seen at snapshot arrival
    this.jitter = 0;
    this.renderTick = 0;
    this.latestTick = -1;
    this.rtt = null;
    this.rttJitter = 0;
    this.meter = { snaps: 0, bytes: 0, snapsPerSec: 0, bytesPerSec: 0, t0: performance.now() };
    this._pingTimer = null;
  }

  static localTicks() {
    return (performance.now() / 1000) * TICK_RATE;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.connected = true;
        this._pingTimer = setInterval(() => this.send({ t: "ping", c: performance.now() }), 1000);
        this.send({ t: "ping", c: performance.now() });
      };
      ws.onmessage = (e) => {
        this.meter.bytes += e.data.length;
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg.t === "welcome") {
          this.welcome = msg;
          resolve(msg);
        }
        this._onMessage(msg);
      };
      ws.onclose = (e) => {
        this.connected = false;
        clearInterval(this._pingTimer);
        if (!opened) reject(new Error("edge node unreachable"));
        this.dispatchEvent(new CustomEvent("disconnected", { detail: { code: e.code, reason: e.reason } }));
      };
      ws.onerror = () => {};
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  resetTimeline() {
    this.snapshots = [];
    this.events = [];
    this.offset = null;
    this.latestTick = -1;
  }

  _onMessage(msg) {
    switch (msg.t) {
      case "s": {
        this.meter.snaps += 1;
        const bodies = new Map();
        for (const b of msg.b) bodies.set(b[0], b.slice(1));
        this.snapshots.push({ k: msg.k, bodies, p: msg.p ?? null });
        this.latestTick = Math.max(this.latestTick, msg.k);
        while (this.snapshots.length && this.snapshots[0].k < msg.k - KEEP_SNAPSHOT_TICKS) this.snapshots.shift();
        this._clockSample(msg.k);
        break;
      }
      case "ev":
        if (msg.e === "release") {
          // releases are applied immediately: the renderer replays them from msg.relTick
          this.dispatchEvent(new CustomEvent("release", { detail: msg }));
        } else {
          this.events.push(msg);
        }
        break;
      case "init":
        this.resetTimeline();
        this.latestTick = msg.k;
        this._clockSample(msg.k);
        this.dispatchEvent(new CustomEvent("init", { detail: msg }));
        break;
      case "ping":
        this.send({ t: "pong", s: msg.s });
        break;
      case "pong": {
        const rtt = performance.now() - msg.c;
        if (this.rtt !== null) this.rttJitter += (Math.abs(rtt - this.rtt) - this.rttJitter) * 0.2;
        this.rtt = rtt;
        this.dispatchEvent(new CustomEvent("rtt", { detail: rtt }));
        break;
      }
      default:
        this.dispatchEvent(new CustomEvent(msg.t, { detail: msg }));
        break;
    }
  }

  _clockSample(k) {
    const sample = k - EdgeLink.localTicks();
    if (this.offset === null || Math.abs(sample - this.offset) > 30) {
      this.offset = sample; // first sample or a big jump (tab was hidden): re-align
      this.jitter = 0;
      return;
    }
    const d = sample - this.offset;
    this.jitter += (Math.abs(d) - this.jitter) * 0.05;
    // move forward quickly when snapshots arrive earlier than expected, drift back slowly when late
    this.offset += d > 0 ? d * 0.15 : d * 0.03;
  }

  /** Interpolation buffer in ticks: two snapshot intervals plus measured jitter. */
  bufferTicks() {
    const snapEvery = this.welcome?.snapshotEvery ?? 2;
    return Math.min(14, 2 * snapEvery + 0.5 + 2.5 * this.jitter);
  }

  /** Advance the render timeline; call once per animation frame. Returns events now due. */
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
    if (this.offset !== null) {
      const target = EdgeLink.localTicks() + this.offset - this.bufferTicks();
      // never draw beyond the newest edge data
      this.renderTick = Math.min(target, this.latestTick);
    }
    const due = [];
    while (this.events.length && this.events[0].k <= this.renderTick) due.push(this.events.shift());
    return due;
  }

  /** Interpolated pose [x,y,z,qx,qy,qz,qw] of body `id` at the render tick, or null if not in snapshots. */
  poseAt(id, tick = this.renderTick) {
    const snaps = this.snapshots;
    let i = snaps.length - 1;
    while (i >= 0 && snaps[i].k > tick) i--;
    if (i < 0) return null;
    const a = snaps[i];
    const pa = a.bodies.get(id);
    if (!pa) return null;
    const b = snaps[i + 1];
    const pb = b ? b.bodies.get(id) : undefined;
    if (!pb) return pa;
    return lerpPose(pa, pb, (tick - a.k) / (b.k - a.k));
  }

  /** True once snapshots covering `tick` contain body `id`. */
  hasBodyAt(id, tick = this.renderTick) {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const s = this.snapshots[i];
      if (s.k <= tick) return s.bodies.has(id);
    }
    return false;
  }

  /** Assist prediction from the newest snapshot not after the render tick. */
  predictionAt(tick = this.renderTick) {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const s = this.snapshots[i];
      if (s.k <= tick) return s.p;
    }
    return null;
  }

  /** Display delay: how far behind the edge's present the screen is (one-way latency + buffer). */
  displayDelayMs() {
    if (this.rtt === null) return null;
    return this.rtt / 2 + (this.bufferTicks() / TICK_RATE) * 1000;
  }
}

function lerpPose(a, b, t) {
  const out = new Array(7);
  for (let i = 0; i < 3; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  // normalised lerp of the quaternion (shortest arc)
  const dot = a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6];
  const s = dot < 0 ? -1 : 1;
  let n = 0;
  for (let i = 3; i < 7; i++) {
    out[i] = a[i] + (s * b[i] - a[i]) * t;
    n += out[i] * out[i];
  }
  n = Math.sqrt(n) || 1;
  for (let i = 3; i < 7; i++) out[i] /= n;
  return out;
}
