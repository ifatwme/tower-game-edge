// One player's game, simulated authoritatively on the edge node with the Rapier rigid-body engine.
//
// The session owns the physics world and the rules. The network layer feeds it inputs (release requests)
// and drains `outbox` (events) and `snapshot()` (body poses) to the client. Everything is deterministic for a
// given seed and input sequence, which the tests rely on.

import {
  BLOCK,
  BLOCK_TYPES,
  COLLAPSE_DROP,
  CRANE,
  DAILY_TARGET_FLOORS,
  DT,
  DYNAMIC_TOP_FLOORS,
  FOUNDATION,
  GRAVITY,
  LIVES,
  MAX_REWIND_TICKS,
  MISS_DROP,
  PERFECT_OFFSET,
  RESTITUTION,
  SETTLE,
  SUBSTEPS,
  TICK_RATE,
} from "../shared/constants.js";
import {
  ballisticAdvance,
  craneParams,
  craneState,
  floorSpec,
  placementScore,
  predictLanding,
} from "../shared/kinematics.js";
import { analyzeStack, stabilityRatio } from "./statics.js";

const MAX_DEBRIS = 12;
const COLLAPSE_SHOW_TICKS = 3 * TICK_RATE; // let the collapse play out before the game-over screen
const NEXT_CRANE_DELAY = Math.round(0.35 * TICK_RATE);

const r4 = (v) => Math.round(v * 1e4) / 1e4;

// plain fields that make up a game besides the physics world and the body table
const STATE_FIELDS = [
  "seed",
  "mode",
  "assist",
  "lagComp",
  "tick",
  "nextId",
  "floors",
  "state",
  "crane",
  "spec",
  "active",
  "quietTicks",
  "fallTicks",
  "waitTicks",
  "collapseTicks",
  "score",
  "combo",
  "maxCombo",
  "perfects",
  "lives",
  "misses",
  "result",
  "prediction",
];

export class GameSession {
  /**
   * @param {object} R initialised Rapier module
   * @param {{seed:number, mode:"classic"|"daily", assist?:boolean, lagComp?:boolean}} opts
   *   classic: endless tower. daily: DAILY_TARGET_FLOORS floors (the seed is derived from the date).
   */
  constructor(R, opts) {
    this.R = R;
    this.seed = opts.seed >>> 0;
    this.mode = opts.mode === "daily" ? "daily" : "classic";
    this.assist = Boolean(opts.assist);
    this.lagComp = opts.lagComp !== false;
    this.target = this.mode === "daily" ? DAILY_TARGET_FLOORS : Infinity;

    this.world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = DT;
    this.world.numSolverIterations = SUBSTEPS;

    this.tick = 0;
    this.nextId = 1;
    this.bodies = new Map(); // id -> record
    this.floors = []; // ids, index 0 = foundation
    this.outbox = [];

    this.state = "swinging"; // swinging | falling | waiting | collapsing | over
    this.crane = null;
    this.spec = null;
    this.active = null; // id of the falling block
    this.quietTicks = 0;
    this.fallTicks = 0;
    this.waitTicks = 0;
    this.collapseTicks = 0;

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.perfects = 0;
    this.lives = LIVES;
    this.misses = 0;
    this.result = null;
    this.stability = { margin: Infinity, ratio: 1, interface: -1 };
    this.prediction = null;

    // static ground plane (top surface at y = 0)
    const ground = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    this.world.createCollider(R.ColliderDesc.cuboid(30, 0.5, 30).setFriction(0.9), ground);

    const fid = this._addBody({
      kind: "foundation",
      fixed: true,
      pos: [0, FOUNDATION.height / 2, 0],
      size: [FOUNDATION.width, FOUNDATION.height, FOUNDATION.depth],
      density: 3,
      friction: 1,
      color: "#DDE1E7",
      type: "foundation",
    });
    this.bodies.get(fid).placedY = FOUNDATION.height / 2;
    this.floors.push(fid);
    this._spawnCrane();
  }

  // ── public API ─────────────────────────────────────────────────────────────

  /** Full description of the world for a freshly connected client. */
  initMessage() {
    return {
      t: "init",
      k: this.tick,
      seed: this.seed,
      mode: this.mode,
      assist: this.assist,
      lagComp: this.lagComp,
      target: Number.isFinite(this.target) ? this.target : null,
      lives: this.lives,
      bodies: [...this.bodies.values()].map((b) => this._describe(b)),
      crane: this.crane,
      spec: this.spec,
      floors: this.floors.length - 1,
    };
  }

  /**
   * Player pressed "release" while seeing the crane at edge tick `requestedTick`.
   * With lag compensation the edge applies the release at that tick (bounded rewind); without it the
   * release happens at the tick the input arrives. Returns false if there is nothing to release.
   */
  release(requestedTick) {
    if (this.state !== "swinging" || !this.crane) return false;
    const now = this.tick;
    let relTick = now;
    if (this.lagComp && Number.isFinite(requestedTick)) {
      relTick = Math.round(requestedTick);
      relTick = Math.min(now, Math.max(relTick, now - MAX_REWIND_TICKS, this.crane.tick0));
    }
    const s = craneState(this.crane, relTick);
    const wind = [this.crane.windX, this.crane.windZ];
    // The block has been in free fall since relTick: bring it to "now" with the engine's own integrator.
    const cur = ballisticAdvance(s.pos, s.vel, wind, now - relTick);
    const spec = this.spec;
    const id = this._addBody({
      kind: "floor",
      fixed: false,
      pos: cur.pos,
      vel: cur.vel,
      size: [BLOCK.width, BLOCK.height, BLOCK.depth],
      density: spec.density,
      friction: BLOCK_TYPES[spec.type].friction,
      color: spec.color,
      type: spec.type,
      floor: this.floors.length,
    });
    const rec = this.bodies.get(id);
    if (wind[0] || wind[1]) {
      const m = rec.body.mass();
      rec.body.addForce({ x: wind[0] * m, y: 0, z: wind[1] * m }, true);
    }
    this.active = id;
    this.state = "falling";
    this.quietTicks = 0;
    this.fallTicks = 0;
    this.prediction = null;
    this._emit("release", {
      id,
      relTick,
      lag: now - relTick,
      pos: s.pos.map(r4),
      vel: s.vel.map(r4),
      wind,
      body: this._describe(rec),
    });
    this.crane = null;
    return true;
  }

  setLagComp(on) {
    this.lagComp = Boolean(on);
  }

  /** Advance the simulation by one tick. Returns the physics step time in milliseconds. */
  step() {
    if (this.state === "over") return 0;
    const t0 = performance.now();
    this.world.step();
    this.tick += 1;
    const stepMs = performance.now() - t0;

    switch (this.state) {
      case "swinging":
        this._checkCollapse(); // a leaning top section can still give way after it settled
        if (this.state === "swinging" && this.assist) this._predict();
        break;
      case "falling":
        this.fallTicks += 1;
        this._checkCollapse();
        if (this.state === "falling") this._checkSettled();
        break;
      case "waiting":
        this._checkCollapse();
        if (this.state === "waiting" && --this.waitTicks <= 0) this._spawnCrane();
        break;
      case "collapsing":
        if (++this.collapseTicks >= COLLAPSE_SHOW_TICKS) this._finish(false, "collapse");
        break;
      default:
        break;
    }
    return stepMs;
  }

  /** Poses of all moving bodies (fixed bodies are sent once, in events). */
  snapshot() {
    const b = [];
    for (const rec of this.bodies.values()) {
      if (rec.fixed) continue;
      const p = rec.body.translation();
      const q = rec.body.rotation();
      b.push([rec.id, r4(p.x), r4(p.y), r4(p.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)]);
    }
    const msg = { t: "s", k: this.tick, b };
    if (this.prediction) msg.p = this.prediction;
    return msg;
  }

  drainEvents() {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  /** Deterministic fingerprint of the world (tests). */
  stateHash() {
    let h = 0x811c9dc5;
    const mix = (v) => {
      const s = v.toFixed(5);
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    };
    for (const rec of this.bodies.values()) {
      const p = rec.body.translation();
      mix(p.x);
      mix(p.y);
      mix(p.z);
    }
    mix(this.score);
    return h.toString(16);
  }

  free() {
    if (this.world) {
      this.world.free();
      this.world = null;
    }
  }

  // ── stateless resumption (edge-function build) ─────────────────────────────

  /**
   * Complete game state: the rules' fields as JSON plus the Rapier world as a binary snapshot (velocities,
   * contacts and sleep states included). `GameSession.importState` resumes it bit-for-bit.
   */
  exportState() {
    const fields = {};
    for (const k of STATE_FIELDS) fields[k] = this[k];
    fields.target = Number.isFinite(this.target) ? this.target : null;
    fields.stability = { ...this.stability, margin: Number.isFinite(this.stability.margin) ? this.stability.margin : null };
    fields.bodies = [...this.bodies.values()].map((r) => ({
      id: r.id,
      h: r.body.handle,
      kind: r.kind,
      fixed: r.fixed,
      size: r.size,
      color: r.color,
      type: r.type,
      floor: r.floor,
      placedY: r.placedY,
      mass: r.mass,
    }));
    return { fields, world: this.world.takeSnapshot() };
  }

  static importState(R, { fields, world }) {
    const s = Object.create(GameSession.prototype);
    s.R = R;
    for (const k of STATE_FIELDS) s[k] = fields[k];
    s.target = fields.target === null ? Infinity : fields.target;
    s.stability = { ...fields.stability, margin: fields.stability.margin ?? Infinity };
    s.outbox = [];
    s.world = R.World.restoreSnapshot(world);
    s.bodies = new Map();
    for (const b of fields.bodies) {
      const body = s.world.getRigidBody(b.h);
      if (!body) throw new Error("snapshot does not match its body list");
      const { h, ...rest } = b;
      s.bodies.set(b.id, { ...rest, body });
    }
    return s;
  }

  /** True when every moving body is asleep (nothing can change until the next input). */
  isAtRest() {
    for (const rec of this.bodies.values()) if (!rec.fixed && !rec.body.isSleeping()) return false;
    return true;
  }

  // ── internals ──────────────────────────────────────────────────────────────

  _addBody(o) {
    const R = this.R;
    const desc = (o.fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic())
      .setTranslation(o.pos[0], o.pos[1], o.pos[2])
      .setCanSleep(true);
    if (o.vel && !o.fixed) desc.setLinvel(o.vel[0], o.vel[1], o.vel[2]);
    const body = this.world.createRigidBody(desc);
    this.world.createCollider(
      R.ColliderDesc.cuboid(o.size[0] / 2, o.size[1] / 2, o.size[2] / 2)
        .setDensity(o.density)
        .setFriction(o.friction)
        .setRestitution(RESTITUTION),
      body,
    );
    const id = this.nextId++;
    this.bodies.set(id, {
      id,
      body,
      kind: o.kind,
      fixed: Boolean(o.fixed),
      size: o.size,
      color: o.color,
      type: o.type,
      floor: o.floor ?? 0,
      placedY: null,
      mass: body.mass(),
    });
    return id;
  }

  _describe(rec) {
    const p = rec.body.translation();
    const q = rec.body.rotation();
    return {
      id: rec.id,
      kind: rec.kind,
      type: rec.type,
      color: rec.color,
      size: rec.size,
      fixed: rec.fixed,
      floor: rec.floor,
      pose: [r4(p.x), r4(p.y), r4(p.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)],
    };
  }

  _emit(e, data) {
    this.outbox.push({ t: "ev", k: this.tick, e, ...data });
  }

  _top() {
    const rec = this.bodies.get(this.floors[this.floors.length - 1]);
    const p = rec.body.translation();
    return { x: p.x, z: p.z, y: p.y + rec.size[1] / 2, w: rec.size[0], d: rec.size[2] };
  }

  _spawnCrane() {
    const n = this.floors.length; // next floor number (foundation is 0)
    const spec = floorSpec(this.seed, n);
    const top = this._top();
    const pivot = [top.x, top.y + CRANE.clearance + BLOCK.height + spec.rope, top.z];
    this.spec = spec;
    this.crane = craneParams(spec, pivot, this.tick);
    this.state = "swinging";
    this._emit("crane", { crane: this.crane, spec, floor: n });
  }

  _stackForStatics(extra) {
    const list = this.floors.map((id) => {
      const rec = this.bodies.get(id);
      const p = rec.body.translation();
      return { x: p.x, z: p.z, w: rec.size[0], d: rec.size[2], mass: rec.mass };
    });
    if (extra) list.push(extra);
    return list;
  }

  _predict() {
    const s = craneState(this.crane, this.tick);
    const top = this._top();
    const land = predictLanding(s.pos, s.vel, [this.crane.windX, this.crane.windZ], top.y + BLOCK.height / 2);
    if (!land) {
      this.prediction = null;
      return;
    }
    const mass = BLOCK.width * BLOCK.height * BLOCK.depth * this.spec.density;
    const a = analyzeStack(
      this._stackForStatics({ x: land.x, z: land.z, w: BLOCK.width, d: BLOCK.depth, mass }),
    );
    const offset = Math.hypot(land.x - top.x, land.z - top.z);
    this.prediction = [r4(land.x), r4(top.y), r4(land.z), r4(a.margin), r4(offset)];
  }

  _dynamicBodies() {
    const out = [];
    for (const rec of this.bodies.values()) if (!rec.fixed) out.push(rec);
    return out;
  }

  _checkCollapse() {
    for (let i = 1; i < this.floors.length; i++) {
      const rec = this.bodies.get(this.floors[i]);
      if (rec.body.translation().y < rec.placedY - COLLAPSE_DROP) {
        this._startCollapse(i);
        return;
      }
    }
  }

  _startCollapse(fromFloor) {
    // everything from the failed floor up is now loose rubble
    for (let i = 1; i < this.floors.length; i++) {
      const rec = this.bodies.get(this.floors[i]);
      if (rec.fixed && i >= fromFloor) this._setFixed(rec, false);
    }
    this.state = "collapsing";
    this.collapseTicks = 0;
    this.combo = 0;
    this._emit("collapse", { floor: fromFloor });
  }

  _checkSettled() {
    let quiet = true;
    for (const rec of this._dynamicBodies()) {
      if (rec.body.isSleeping()) continue;
      const v = rec.body.linvel();
      const w = rec.body.angvel();
      if (Math.hypot(v.x, v.y, v.z) > SETTLE.linear || Math.hypot(w.x, w.y, w.z) > SETTLE.angular) {
        quiet = false;
        break;
      }
    }
    this.quietTicks = quiet ? this.quietTicks + 1 : 0;
    if (this.quietTicks >= SETTLE.ticks || this.fallTicks >= SETTLE.timeoutTicks) this._resolveDrop();
  }

  _resolveDrop() {
    const rec = this.bodies.get(this.active);
    this.active = null;
    rec.body.resetForces(true);
    const below = this._top();
    const p = rec.body.translation();
    const expectedY = below.y + BLOCK.height / 2;
    // a floor counts only if it rests on the tower's top floor: right height AND overlapping it
    // (a block resting on rubble beside the tower at the same height is still a miss)
    const onTop =
      Math.abs(p.y - expectedY) < MISS_DROP &&
      Math.abs(p.x - below.x) < (BLOCK.width + below.w) / 2 &&
      Math.abs(p.z - below.z) < (BLOCK.depth + below.d) / 2;

    if (!onTop) {
      // fell past the tower: rubble on the plaza
      rec.kind = "debris";
      this.lives -= 1;
      this.misses += 1;
      this.combo = 0;
      this._emit("miss", { id: rec.id, lives: this.lives });
      this._trimDebris();
      if (this.lives <= 0) {
        this._finish(false, "out_of_blocks");
        return;
      }
    } else {
      const offset = Math.hypot(p.x - below.x, p.z - below.z);
      const perfect = offset <= PERFECT_OFFSET;
      this.combo = perfect ? this.combo + 1 : 0;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      if (perfect) this.perfects += 1;
      let points = placementScore(offset, this.combo, this.floors.length, rec.type);
      if (this.assist) points = Math.round(points / 2);
      this.score += points;
      rec.placedY = p.y;
      this.floors.push(rec.id);
      this._emit("placed", {
        id: rec.id,
        floor: this.floors.length - 1,
        offset: r4(offset),
        perfect,
        combo: this.combo,
        points,
        score: this.score,
      });
      this._freezeLowFloors();
      if (this._runStatics()) return;
      if (this.floors.length - 1 >= this.target) {
        this._finish(true, "target_reached");
        return;
      }
    }
    this.state = "waiting";
    this.waitTicks = NEXT_CRANE_DELAY;
  }

  /** Floors well below the top are cured concrete: fixed bodies, so tall towers stay numerically stable. */
  _freezeLowFloors() {
    const limit = this.floors.length - DYNAMIC_TOP_FLOORS;
    for (let i = 1; i < limit; i++) {
      const rec = this.bodies.get(this.floors[i]);
      if (!rec.fixed) this._setFixed(rec, true);
    }
  }

  /** Statics over the whole tower (including frozen floors). Returns true if a collapse started. */
  _runStatics() {
    const a = analyzeStack(this._stackForStatics());
    this.stability = {
      margin: a.margin,
      ratio: stabilityRatio(a.margin, BLOCK.width / 2),
      interface: a.interface,
    };
    this._emit("stability", {
      margin: r4(Number.isFinite(a.margin) ? a.margin : 9),
      ratio: r4(this.stability.ratio),
      interface: a.interface,
    });
    if (a.margin < 0) {
      // centre of mass above interface i is outside its support: release those floors to the physics
      for (let i = a.interface + 1; i < this.floors.length; i++) {
        const rec = this.bodies.get(this.floors[i]);
        if (rec.fixed) this._setFixed(rec, false);
      }
      this._emit("statics_fail", { interface: a.interface, margin: r4(a.margin) });
      this._startCollapse(a.interface + 1);
      return true;
    }
    return false;
  }

  _setFixed(rec, fixed) {
    const R = this.R;
    rec.fixed = fixed;
    rec.body.setBodyType(fixed ? R.RigidBodyType.Fixed : R.RigidBodyType.Dynamic, true);
    if (!fixed) rec.body.wakeUp();
    this._emit(fixed ? "freeze" : "unfreeze", { id: rec.id, pose: this._describe(rec).pose });
  }

  _trimDebris() {
    const debris = [...this.bodies.values()].filter((b) => b.kind === "debris");
    while (debris.length > MAX_DEBRIS) {
      const old = debris.shift();
      this.world.removeRigidBody(old.body);
      this.bodies.delete(old.id);
      this._emit("remove", { id: old.id });
    }
  }

  _finish(victory, reason) {
    this.state = "over";
    this.crane = null;
    this.prediction = null;
    this.result = {
      victory,
      reason,
      score: this.score,
      floors: this.floors.length - 1,
      perfects: this.perfects,
      maxCombo: this.maxCombo,
      misses: this.misses,
      mode: this.mode,
      assist: this.assist,
      seed: this.seed,
      ticks: this.tick,
    };
    this._emit("over", { result: this.result });
  }
}
