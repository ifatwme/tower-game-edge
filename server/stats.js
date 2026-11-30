// Node-level real-time metrics: what this edge node is processing right now.

export class NodeStats {
  constructor() {
    this.startedAt = Date.now();
    this.windowMs = 1000;
    this._reset();
    this.last = this._empty();
    this.totals = { games: 0, placements: 0, collapses: 0, perfects: 0, releases: 0 };
    this.history = []; // last 60 one-second samples
  }

  _empty() {
    return {
      sessions: 0,
      ticksPerSec: 0,
      stepAvgMs: 0,
      stepP95Ms: 0,
      tickLoadPct: 0,
      msgsIn: 0,
      msgsOut: 0,
      bytesOut: 0,
      events: 0,
      rttAvgMs: null,
      rttP95Ms: null,
      rewindAvgMs: null,
    };
  }

  _reset() {
    this.stepTimes = [];
    this.loopBusyMs = 0;
    this.msgsIn = 0;
    this.msgsOut = 0;
    this.bytesOut = 0;
    this.events = 0;
    this.rewinds = [];
  }

  recordStep(ms) {
    this.stepTimes.push(ms);
  }
  recordLoop(ms) {
    this.loopBusyMs += ms;
  }
  recordIn() {
    this.msgsIn += 1;
  }
  recordOut(bytes) {
    this.msgsOut += 1;
    this.bytesOut += bytes;
  }
  recordEvent(name) {
    this.events += 1;
    if (name === "placed") this.totals.placements += 1;
    else if (name === "collapse") this.totals.collapses += 1;
    else if (name === "release") this.totals.releases += 1;
  }
  recordRewind(ms) {
    this.rewinds.push(ms);
  }

  /** Close the current one-second window. `rtts` = latest RTT of every live session. */
  roll(sessionCount, rtts) {
    const s = [...this.stepTimes].sort((a, b) => a - b);
    const r = rtts.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const p95 = (a) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : null);
    this.last = {
      sessions: sessionCount,
      ticksPerSec: s.length,
      stepAvgMs: round3(avg(s) ?? 0),
      stepP95Ms: round3(p95(s) ?? 0),
      tickLoadPct: round3((this.loopBusyMs / this.windowMs) * 100),
      msgsIn: this.msgsIn,
      msgsOut: this.msgsOut,
      bytesOut: this.bytesOut,
      events: this.events,
      rttAvgMs: r.length ? round3(avg(r)) : null,
      rttP95Ms: r.length ? round3(p95(r)) : null,
      rewindAvgMs: this.rewinds.length ? round3(avg(this.rewinds)) : null,
    };
    this.history.push({ t: Date.now(), ...this.last });
    if (this.history.length > 60) this.history.shift();
    this._reset();
  }

  snapshot() {
    return {
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      now: this.last,
      totals: this.totals,
      history: this.history.map((h) => ({
        t: h.t,
        sessions: h.sessions,
        stepAvgMs: h.stepAvgMs,
        tickLoadPct: h.tickLoadPct,
        bytesOut: h.bytesOut,
        rttAvgMs: h.rttAvgMs,
      })),
    };
  }
}

function round3(v) {
  return v === null ? null : Math.round(v * 1000) / 1000;
}
