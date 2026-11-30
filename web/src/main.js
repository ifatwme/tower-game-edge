// Pastel Skyline browser client: input, HUD and rendering of the edge-simulated world.

import { BLOCK, BLOCK_TYPES, NETWORK_PROFILES, TICK_RATE } from "../../shared/constants.js";
import { ballisticAt, craneState, predictLanding } from "../../shared/kinematics.js";
import { Sfx } from "./audio.js";
import { EdgeLink } from "./net.js";
import { FunctionLink } from "./net-http.js";
import { Scene3D } from "./scene.js";

const $ = (id) => document.getElementById(id);
const fmtMs = (v) => (v === null || v === undefined ? "–" : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);
const fmtBytes = (b) => (b >= 1024 ? `${(b / 1024).toFixed(1)} KB/s` : `${Math.round(b)} B/s`);

class Game {
  constructor() {
    this.canvas = $("view");
    this.scene = new Scene3D(this.canvas);
    this.sfx = new Sfx();
    // the edge-function build marks its page: stateless HTTPS requests instead of a live WebSocket
    this.http = document.querySelector('meta[name="skyline-transport"]')?.content === "http";
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    this.link = this.http ? new FunctionLink() : new EdgeLink(`${proto}//${location.host}/ws`);
    if (this.http) this._relabelForFunction();

    this.ui = "connecting"; // connecting | title | playing | over
    this.mode = "classic";
    this.net = "edge";
    this.lagComp = true;
    this.assist = false;
    this.helpOpen = false;

    this._resetRun();
    this.lastFrame = performance.now();
    this.hudTimer = 0;
    this.statsHistory = [];
    this.lastStats = null;
    this.reconnectTimer = null;

    this.player = null;
    this._bindUi();
    this._bindLink();
    this._boot();
    requestAnimationFrame((t) => this._frame(t));
  }

  // ── player name (required: there is no guest play) ─────────────────────────

  async _boot() {
    const me = await this._fetchMe();
    if (me === "offline") {
      this._scheduleReconnect(() => this._boot());
      return;
    }
    if (!me) {
      this._showName();
      return;
    }
    this._setPlayer(me);
    this._connect();
  }

  async _fetchMe() {
    try {
      const r = await fetch("/api/me", { cache: "no-store" });
      if (!r.ok) return "offline";
      const me = await r.json();
      return me.name ? me : null;
    } catch {
      return "offline";
    }
  }

  _setPlayer(me) {
    this.player = { best: {}, ...me };
    $("player-name").textContent = me.name;
    const b = this.player.best?.[this.mode];
    $("player-best").textContent = b ? ` · best ${b.score} (${b.floors} floors)` : "";
  }

  _showName() {
    this.ui = "name";
    this._overlays();
    setTimeout(() => $("name-input").focus(), 50);
  }

  async _claimName(e) {
    e.preventDefault();
    const btn = $("name-btn");
    const err = $("name-error");
    err.textContent = "";
    btn.disabled = true;
    try {
      const r = await fetch("/api/player", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: $("name-input").value }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.status !== 201) {
        err.textContent = data.error || "Could not save the name. Try again.";
        return;
      }
      this.sfx.unlock();
      this._setPlayer({ name: data.name, best: {} });
      this.ui = "connecting";
      this._overlays();
      this._connect();
    } catch {
      err.textContent = "The edge node is unreachable. Try again in a moment.";
    } finally {
      btn.disabled = false;
    }
  }

  async _forget() {
    if (!confirm(`Delete "${this.player?.name}" and all of its records? You will pick a new name.`)) return;
    await fetch("/api/me/forget", { method: "POST" }).catch(() => {});
    this.player = null;
    this.forgetting = true;
    if (this.link.ws) this.link.ws.close();
    this._showName();
  }

  _resetRun() {
    this.run = {
      crane: null,
      spec: null,
      release: null, // {relTick, pos, vel, wind, id|null}
      sent: false,
      pressAt: 0,
      score: 0,
      floor: 0,
      combo: 0,
      lives: 3,
      target: null,
      topId: null,
      topY: 0.5,
      result: null,
      ranked: null,
      over: false,
    };
  }

  // ── connection ─────────────────────────────────────────────────────────────

  async _connect() {
    try {
      const w = await this.link.connect();
      $("offline").classList.add("hidden");
      $("edge-node").textContent = `${w.node} · ${w.region}`;
      $("edge-dot").className = "dot ok";
      this.link.send({ t: "cfg", net: this.net, lagComp: this.lagComp });
      if (this.ui === "connecting" || this.ui === "playing") this._showTitle();
      $("start-btn").disabled = false;
      $("start-btn").textContent = "Start building";
    } catch {
      // a refused upgrade is usually a missing/unknown name cookie: check before retrying
      const me = await this._fetchMe();
      if (me === null) this._showName();
      else this._scheduleReconnect();
    }
  }

  _scheduleReconnect(fn = () => this._connect()) {
    $("edge-dot").className = "dot bad";
    $("offline").classList.remove("hidden");
    $("start-btn").disabled = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(fn, 2000);
  }

  _bindLink() {
    const L = this.link;
    L.addEventListener("bye", (e) => (this.bye = e.detail));
    L.addEventListener("disconnected", (e) => {
      this.lastDisconnect = { ...e.detail, at: Date.now(), ui: this.ui };
      if (this.forgetting || this.ui === "name") {
        this.forgetting = false;
        return;
      }
      if (this.bye) {
        // closed by the edge for inactivity: say so, reconnect only when the player comes back
        const mins = this.bye.minutes;
        this.bye = null;
        this.scene.clearBodies();
        this._showTitle();
        $("start-btn").disabled = false;
        $("start-btn").textContent = "Reconnect & start";
        $("edge-dot").className = "dot bad";
        $("edge-node").textContent = `paused after ${mins} min without input`;
        return;
      }
      if (this.ui === "playing") this.ui = "connecting";
      this._scheduleReconnect();
    });
    L.addEventListener("init", (e) => this._onInit(e.detail));
    L.addEventListener("release", (e) => this._onRelease(e.detail));
    L.addEventListener("ranked", (e) => {
      const d = e.detail;
      this.run.ranked = d;
      if (this.player) {
        if (d.best) this.player.best = { ...(this.player.best ?? {}), [d.mode]: d.best };
        this._setPlayer(this.player);
      }
      this._rankLine();
      this._renderBoard($("over-board"), d.board, `All-time · ${d.mode === "daily" ? "Daily" : "Classic"}`);
    });
    L.addEventListener("stats", (e) => this._onStats(e.detail));
    L.addEventListener("edge-error", (e) => {
      const { status, error } = e.detail;
      if (status === 401) {
        this.player = null;
        this._showName();
        return;
      }
      this.scene.clearBodies();
      this._resetRun();
      this._showTitle();
      this._toast("The edge function did not answer", status === 410 ? "the game expired" : error);
    });
    L.addEventListener("cfg", (e) => {
      this.net = e.detail.net;
      this.lagComp = e.detail.lagComp;
      this._syncNetUi();
    });
  }

  // ── run lifecycle ──────────────────────────────────────────────────────────

  start() {
    if (!this.link.connected) {
      if (this.player && this.ui === "title") this._connect().then(() => this.link.connected && this.start());
      return;
    }
    this.sfx.unlock();
    this._resetRun();
    this.scene.clearBodies();
    this.link.send({
      t: "start",
      mode: this.mode,
      assist: this.assist,
      net: this.net,
      lagComp: this.lagComp,
    });
    this.ui = "playing";
    this._overlays();
  }

  _onInit(m) {
    this.scene.clearBodies();
    this._resetRun();
    this.run.lives = m.lives;
    this.run.target = m.target;
    this.run.mode = m.mode;
    for (const b of m.bodies) {
      this.scene.addBody(b);
      if (b.kind === "foundation") {
        this.run.topId = b.id;
        this.run.topY = b.pose[1] + b.size[1] / 2;
      }
    }
    this._setCrane(m.crane, m.spec);
    this.scene.focus(0, this.run.topY + 1.5, 0, this._radius());
    this._hud();
  }

  _setCrane(crane, spec) {
    this.run.crane = crane;
    this.run.spec = spec;
    this.run.release = null;
    this.run.sent = false;
    this.scene.setHanging(
      crane ? { kind: "floor", type: spec.type, color: spec.color, size: [BLOCK.width, BLOCK.height, BLOCK.depth] } : null,
    );
    this._hudSpec();
  }

  release() {
    const r = this.run;
    if (this.ui !== "playing" || !r.crane || r.sent) return;
    const tick = Math.round(this.link.renderTick);
    if (tick < r.crane.tick0) return;
    this.sfx.unlock();
    this.sfx.release();
    r.sent = true;
    r.pressAt = performance.now();
    this.link.send({ t: "release", tick });
    if (this.lagComp) {
      // The edge will apply this release at `tick`, so start the flight right away (prediction).
      const s = craneState(r.crane, tick);
      r.release = { relTick: tick, pos: s.pos, vel: s.vel, wind: [r.crane.windX, r.crane.windZ], id: null };
    }
    $("hint").textContent = this.lagComp ? "" : "Release sent… waiting for the edge";
  }

  /** Where the hanging block would land if released at `tick` (used by automated browser tests). */
  landingAt(tick = Math.round(this.link.renderTick)) {
    const r = this.run;
    const c = r.crane;
    const top = this.scene.bodies.get(r.topId);
    if (!c || !top) return null;
    const s = craneState(c, tick);
    const land = predictLanding(s.pos, s.vel, [c.windX, c.windZ], r.topY + BLOCK.height / 2);
    return land && { x: land.x, z: land.z, topX: top.position.x, topZ: top.position.z, tick };
  }

  _onRelease(ev) {
    const r = this.run;
    if (r.pressAt) {
      this.inputMs = performance.now() - r.pressAt;
      r.pressAt = 0;
    }
    this.rewindMs = (ev.lag * 1000) / TICK_RATE;
    r.release = { relTick: ev.relTick, pos: ev.pos, vel: ev.vel, wind: ev.wind, id: ev.id };
    const mesh = this.scene.addBody(ev.body);
    mesh.visible = false;
    $("hint").textContent = "";
  }

  /** Edge events, applied when the render timeline reaches their tick. */
  _apply(ev) {
    const r = this.run;
    switch (ev.e) {
      case "crane":
        this._setCrane(ev.crane, ev.spec);
        break;
      case "placed": {
        r.score = ev.score;
        r.floor = ev.floor;
        r.combo = ev.combo;
        r.topId = ev.id;
        const mesh = this.scene.bodies.get(ev.id);
        const p = mesh ? mesh.position : { x: 0, y: r.topY, z: 0 };
        r.topY = p.y + BLOCK.height / 2;
        const strength = Math.min(1.2, 0.5 + Math.abs(this.run.release?.vel?.[0] ?? 0));
        this.sfx.land(strength);
        this.scene.burst([p.x, p.y - BLOCK.height / 2, p.z], 0xffffff, 16, 0.8);
        if (ev.perfect) {
          this.sfx.perfect(ev.combo);
          this._toast(ev.combo > 1 ? `PERFECT ×${ev.combo}` : "PERFECT", `+${ev.points}`);
        } else {
          this._toast(`+${ev.points}`, `${Math.round(ev.offset * 100)} cm off centre`);
        }
        this.scene.focus(p.x * 0.5, r.topY + 1.5, p.z * 0.5, this._radius());
        this._hud();
        break;
      }
      case "miss":
        r.lives = ev.lives;
        r.combo = 0;
        this.sfx.miss();
        this._toast("Dropped!", ev.lives > 0 ? `${ev.lives} block${ev.lives === 1 ? "" : "s"} left` : "");
        this._hud();
        break;
      case "stability":
        this._stability(ev.ratio, ev.margin);
        break;
      case "statics_fail":
        this._toast("Overloaded!", `centre of mass left the support at floor ${ev.interface + 1}`);
        break;
      case "collapse":
        this.sfx.collapse();
        this.scene.shake(0.35);
        if (ev.e === "collapse" && !this.run.over) this._toast("Collapse!", "");
        this._stability(0, -1);
        break;
      case "freeze": {
        const m = this.scene.bodies.get(ev.id);
        if (m) this.scene.setPose(m, ev.pose);
        break;
      }
      case "remove":
        this.scene.removeBody(ev.id);
        break;
      case "over":
        r.over = true;
        r.result = ev.result;
        r.crane = null;
        setTimeout(() => this._showOver(), ev.result.victory ? 600 : 900);
        if (ev.result.victory) this.sfx.victory();
        break;
      default:
        break;
    }
  }

  _radius() {
    const narrow = window.innerWidth / window.innerHeight < 0.8;
    return narrow ? 11.5 : 9.5;
  }

  // ── per-frame ──────────────────────────────────────────────────────────────

  _frame(now) {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.link.connected) {
      for (const ev of this.link.update()) this._apply(ev);
      this._updateWorld();
    }
    this.hudTimer += dt;
    if (this.hudTimer > 0.25) {
      this.hudTimer = 0;
      this._hudEdge();
    }
    this.scene.render(dt);
    requestAnimationFrame((t) => this._frame(t));
  }

  _updateWorld() {
    const L = this.link;
    const rt = L.renderTick;
    const r = this.run;
    const rel = r.release;

    for (const [id, mesh] of this.scene.bodies) {
      if (rel && id === rel.id && !L.hasBodyAt(id, rt)) {
        // released block before its first edge snapshot: same discrete integrator as the edge
        if (rt >= rel.relTick) {
          const b = ballisticAt(rel.pos, rel.vel, rel.wind, rt - rel.relTick);
          mesh.position.set(b.pos[0], b.pos[1], b.pos[2]);
          mesh.quaternion.set(0, 0, 0, 1);
          mesh.visible = true;
        } else {
          mesh.visible = false;
        }
        continue;
      }
      const pose = L.poseAt(id, rt);
      if (pose) this.scene.setPose(mesh, pose);
      mesh.visible = true;
    }

    if (r.crane) {
      const c = r.crane;
      const pivot = c.pivot;
      if (!rel || rt < rel.relTick) {
        const s = craneState(c, Math.max(rt, c.tick0));
        this.scene.updateCrane(pivot, s.pos);
      } else {
        this.scene.updateCrane(pivot, null);
        // predicted flight before the edge confirmed the release: draw it with the hanging mesh
        if (rel.id === null && this.scene.hanging) {
          const b = ballisticAt(rel.pos, rel.vel, rel.wind, rt - rel.relTick);
          this.scene.hanging.visible = true;
          this.scene.hanging.position.set(b.pos[0], b.pos[1], b.pos[2]);
        }
      }
      this.scene.setMarker(this.assist && !rel ? L.predictionAt(rt) : null);
    } else {
      this.scene.setMarker(null);
      if (this.scene.hanging && rel && rel.id !== null) this.scene.hanging.visible = false;
    }
  }

  // ── HUD ────────────────────────────────────────────────────────────────────

  _hud() {
    const r = this.run;
    $("score").textContent = r.score;
    $("floor").textContent = r.target ? `${r.floor}/${r.target}` : r.floor;
    $("combo").textContent = r.combo > 1 ? `×${r.combo}` : "–";
    $("lives").textContent = "●".repeat(Math.max(0, r.lives)) + "○".repeat(Math.max(0, 3 - r.lives));
  }

  _hudSpec() {
    const s = this.run.spec;
    if (!s) return;
    $("type-text").textContent = BLOCK_TYPES[s.type].label;
    const w = Math.hypot(s.windX, s.windZ);
    if (w < 0.02) {
      $("wind-text").textContent = "calm";
      $("wind-arrow").textContent = "·";
      $("wind-arrow").style.transform = "";
    } else {
      $("wind-text").textContent = `${w.toFixed(2)} m/s²`;
      $("wind-arrow").textContent = "➜";
      // arrow in screen space: project the wind direction onto the camera's right vector
      $("wind-arrow").style.transform = `scaleX(${this.scene.windScreenSign(s.windX, s.windZ)})`;
    }
  }

  _stability(ratio, margin) {
    const fill = $("stab-fill");
    fill.style.width = `${Math.round(ratio * 100)}%`;
    fill.style.background = ratio > 0.45 ? "var(--good)" : ratio > 0.18 ? "var(--warn)" : "var(--bad)";
    $("stab-text").textContent = margin < 0 ? "failed" : `${Math.round(ratio * 100)}%`;
  }

  _hudEdge() {
    const L = this.link;
    if (!L.connected) return;
    const net = NETWORK_PROFILES[this.net];
    $("m-rtt").textContent = L.rtt === null ? "–" : `${Math.round(L.rtt)} ms${net.oneWayMs ? " *" : ""}`;
    $("m-input").textContent =
      this.inputMs === undefined
        ? "–"
        : `${Math.round(this.inputMs)} ms${this.rewindMs ? ` · ↺${Math.round(this.rewindMs)}` : ""}`;
    $("m-step").textContent = this.lastStats?.node.stepAvgMs ? `${this.lastStats.node.stepAvgMs.toFixed(3)} ms` : "–";
    $("m-stream").textContent =
      this.http && L.last
        ? `${L.last.frames} frames · ${(L.last.bytes / 1024).toFixed(1)} KB / drop`
        : this.http
          ? "on release"
          : `${Math.round(L.meter.snapsPerSec)}/s · ${fmtBytes(L.meter.bytesPerSec)}`;
    if (this.run.spec) this._hudSpec();
  }

  /** Edge-function build: the panel describes the last request instead of a long-running node. */
  _relabelForFunction() {
    const labels = {
      "n-sessions": "Games held in memory",
      "n-ticks": "Physics for last drop",
      "n-step": "Step avg (last drop)",
      "n-load": "Edge compute, last drop",
      "n-out": "Last response",
      "n-rtt": "Your RTT avg / p95",
      "n-rewind": "Lag-comp rewind avg",
      "n-totals": "Your games / floors / collapses",
    };
    for (const [id, text] of Object.entries(labels)) {
      const dt = $(id)?.previousElementSibling;
      if (dt) dt.textContent = text;
    }
  }

  _onStats(s) {
    this.lastStats = s;
    if (s.http) {
      const n = s.node;
      $("n-sessions").textContent = n.sessions;
      $("n-ticks").textContent = n.ticksPerSec;
      $("n-step").textContent = n.stepAvgMs ? `${n.stepAvgMs.toFixed(3)} ms` : "–";
      $("n-load").textContent = fmtMs(n.tickLoadPct);
      $("n-out").textContent = n.bytesOut >= 1024 ? `${(n.bytesOut / 1024).toFixed(1)} KB` : `${n.bytesOut} B`;
      $("n-rtt").textContent = `${fmtMs(n.rttAvgMs)} / ${fmtMs(n.rttP95Ms)}`;
      $("n-rewind").textContent = fmtMs(n.rewindAvgMs);
      $("n-totals").textContent = `${s.totals.games} / ${s.totals.placements} / ${s.totals.collapses}`;
      return;
    }
    this.statsHistory.push(s.node);
    if (this.statsHistory.length > 60) this.statsHistory.shift();
    const n = s.node;
    $("n-sessions").textContent = n.sessions;
    $("n-ticks").textContent = n.ticksPerSec;
    $("n-step").textContent = `${fmtMs(n.stepAvgMs)} / ${fmtMs(n.stepP95Ms)}`;
    $("n-load").textContent = `${n.tickLoadPct.toFixed(2)} %`;
    $("n-out").textContent = fmtBytes(n.bytesOut);
    $("n-rtt").textContent = `${fmtMs(n.rttAvgMs)} / ${fmtMs(n.rttP95Ms)}`;
    $("n-rewind").textContent = fmtMs(n.rewindAvgMs);
    $("n-totals").textContent = `${s.totals.games} / ${s.totals.placements} / ${s.totals.collapses}`;
    this._spark();
  }

  _spark() {
    const c = $("spark");
    if (!c || $("edge-drawer").classList.contains("hidden")) return;
    const g = c.getContext("2d");
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    const data = this.statsHistory.map((s) => s.tickLoadPct);
    const max = Math.max(1, ...data);
    g.strokeStyle = "#8fa8e5";
    g.lineWidth = 2;
    g.beginPath();
    data.forEach((v, i) => {
      const x = (i / 59) * w;
      const y = h - 4 - (v / max) * (h - 12);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    });
    g.stroke();
    g.fillStyle = "#6b7482";
    g.font = "11px system-ui";
    g.fillText(`tick-loop load, max ${max.toFixed(2)} %`, 4, 11);
  }

  _toast(main, sub = "") {
    const t = $("toast");
    t.innerHTML = "";
    t.append(document.createTextNode(main));
    if (sub) {
      const s = document.createElement("small");
      s.textContent = sub;
      t.append(s);
    }
    t.classList.add("show");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove("show"), 1100);
  }

  // ── overlays ───────────────────────────────────────────────────────────────

  _overlays() {
    $("name").classList.toggle("hidden", this.ui !== "name");
    $("title").classList.toggle("hidden", this.ui !== "title" && this.ui !== "connecting");
    $("over").classList.toggle("hidden", this.ui !== "over");
    $("help").classList.toggle("hidden", !this.helpOpen);
    $("hint").textContent = this.ui === "playing" ? "Space / click / tap to release · Q E or drag to orbit · H help" : "";
  }

  _showTitle() {
    this.ui = "title";
    this._overlays();
    this._loadBoards();
    if (this.player) this._setPlayer(this.player);
    this.scene.focus(0, 2.2, 0, 10.5);
  }

  _showOver() {
    const res = this.run.result;
    if (!res) return;
    this.ui = "over";
    const titles = {
      collapse: "Tower collapsed",
      out_of_blocks: "Out of blocks",
      target_reached: "Daily skyline complete!",
    };
    $("over-h").textContent = titles[res.reason] ?? "Game over";
    $("over-reason").textContent =
      res.reason === "collapse"
        ? "The centre of mass moved outside the support and gravity did the rest."
        : res.reason === "out_of_blocks"
          ? "Three floors missed the tower."
          : `All ${this.run.target} floors are standing.`;
    $("r-score").textContent = res.score;
    $("r-floors").textContent = res.floors;
    $("r-perfects").textContent = res.perfects;
    $("r-combo").textContent = res.maxCombo;
    $("r-verified").textContent = `Simulated and scored ${
      this.http ? `by the edge function (${this.link.welcome?.region ?? "edge"})` : `on edge node ${this.link.welcome?.node ?? ""}`
    }${
      res.assist ? " (assist on, unranked)" : ""
    }.`;
    this._rankLine();
    const h = Math.max(this.run.topY, 2);
    this.scene.focus(0, h * 0.5, 0, Math.max(10, h * 1.6));
    this._overlays();
  }

  _rankLine() {
    const d = this.run.ranked;
    const el = $("r-rank");
    if (!d) {
      el.textContent = "";
      return;
    }
    if (!d.ranked) {
      el.textContent = this.run.result?.assist ? "Assist runs are not ranked." : "";
      return;
    }
    el.textContent = `${d.personalBest ? "New record! " : ""}${this.player?.name ?? "You"}: #${d.rank} all-time (best ${d.best.score}).`;
  }

  async _loadBoards() {
    try {
      const [c, d] = await Promise.all(
        ["classic", "daily"].map((m) => fetch(`/api/leaderboard?mode=${m}`).then((r) => r.json())),
      );
      const el = $("title-board");
      el.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "boards";
      for (const [b, label] of [
        [c, "All-time · Classic"],
        [d, "All-time · Daily"],
      ]) {
        const div = document.createElement("div");
        this._renderBoard(div, b.entries.slice(0, 5), label);
        wrap.append(div);
      }
      el.append(wrap);
    } catch {
      /* leaderboard is optional */
    }
  }

  _renderBoard(el, entries, label) {
    el.innerHTML = "";
    const h = document.createElement("h4");
    h.textContent = label;
    el.append(h);
    const ol = document.createElement("ol");
    if (!entries || !entries.length) {
      const li = document.createElement("li");
      li.textContent = "No records yet: be the first";
      ol.append(li);
    } else {
      entries.forEach((e, i) => {
        const li = document.createElement("li");
        if (this.player && e.name === this.player.name) li.className = "me";
        const a = document.createElement("span");
        a.textContent = `${i + 1}. ${e.name} · ${e.floors} fl`;
        const b = document.createElement("b");
        b.textContent = e.score;
        li.append(a, b);
        ol.append(li);
      });
    }
    el.append(ol);
  }

  _syncNetUi() {
    for (const b of document.querySelectorAll("#net-seg button")) b.setAttribute("aria-checked", String(b.dataset.net === this.net));
    $("lagcomp").checked = this.lagComp;
  }

  setNet(net) {
    if (!NETWORK_PROFILES[net]) return;
    this.net = net;
    this._syncNetUi();
    this.link.send({ t: "cfg", net, lagComp: this.lagComp });
  }

  setLagComp(on) {
    this.lagComp = on;
    this._syncNetUi();
    this.link.send({ t: "cfg", net: this.net, lagComp: on });
  }

  setMode(mode) {
    this.mode = mode;
    if (this.player) this._setPlayer(this.player);
    for (const b of document.querySelectorAll(".mode")) b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  }

  // ── input ──────────────────────────────────────────────────────────────────

  _bindUi() {
    window.addEventListener("resize", () => this.scene.resize());
    $("start-btn").addEventListener("click", () => this.start());
    $("name-form").addEventListener("submit", (e) => this._claimName(e));
    $("forget-btn").addEventListener("click", () => this._forget());
    $("again-btn").addEventListener("click", () => this.start());
    $("menu-btn").addEventListener("click", () => this._showTitle());
    $("help-btn").addEventListener("click", () => this._help(true));
    $("help-close").addEventListener("click", () => this._help(false));
    $("assist").addEventListener("change", (e) => (this.assist = e.target.checked));
    $("lagcomp").addEventListener("change", (e) => this.setLagComp(e.target.checked));
    for (const b of document.querySelectorAll("#net-seg button")) b.addEventListener("click", () => this.setNet(b.dataset.net));
    for (const b of document.querySelectorAll(".mode")) b.addEventListener("click", () => this.setMode(b.dataset.mode));
    $("edge-more").addEventListener("click", () => {
      const d = $("edge-drawer");
      d.classList.toggle("hidden");
      $("edge-more").setAttribute("aria-expanded", String(!d.classList.contains("hidden")));
      this._spark();
    });

    // pointer: tap = release, drag = orbit, wheel = zoom
    let down = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      down = { x: e.clientX, y: e.clientY, moved: false };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!down) return;
      const dx = e.clientX - down.x;
      if (Math.abs(dx) > 6) down.moved = true;
      if (down.moved) {
        this.scene.orbit(-dx * 0.006);
        down.x = e.clientX;
      }
    });
    this.canvas.addEventListener("pointerup", () => {
      if (down && !down.moved) this.release();
      down = null;
    });
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.scene.zoom(e.deltaY > 0 ? 1.08 : 0.93);
      },
      { passive: false },
    );

    window.addEventListener("keydown", (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (this.ui === "name") return;
      const k = e.key.toLowerCase();
      if (this.helpOpen) {
        if (k === "escape" || k === "h" || k === "enter") this._help(false);
        return;
      }
      if (k === " " || k === "enter") {
        e.preventDefault();
        if (e.repeat) return;
        if (this.ui === "playing") this.release();
        else if (this.ui === "title" || this.ui === "over") this.start();
      } else if (k === "q") this.scene.orbit(0.25);
      else if (k === "e") this.scene.orbit(-0.25);
      else if (k === "h" || k === "?") this._help(true);
      else if (k === "m") this.sfx.toggleMute();
      else if (k === "n") {
        const order = Object.keys(NETWORK_PROFILES);
        this.setNet(order[(order.indexOf(this.net) + 1) % order.length]);
      } else if (k === "l") this.setLagComp(!this.lagComp);
      else if (k === "escape" && this.ui === "over") this._showTitle();
      else if (this.ui === "title" && (k === "1" || k === "2")) this.setMode(k === "1" ? "classic" : "daily");
    });
  }

  _help(open) {
    this.helpOpen = open;
    this._overlays();
  }
}

window.__game = new Game();
