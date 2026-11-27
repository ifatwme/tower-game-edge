import { SoundEngine } from "./audio.js";
import {
  CONSTANTS,
  evaluateDrop,
  getFloorSpec,
  loadConstants,
  makeFoundationSlab,
  stepDebris,
} from "./physics.js";
import { Renderer3D } from "./renderer3d.js";

const TOWER_OFFSETS = [
  { x: 0, z: 0 },
  { x: -6.2, z: -1.4 },
  { x: 6.2, z: 1.4 },
];

const BLOCK_TYPE_LABELS = {
  standard: { label: "Standard Floor", cls: "badge-standard" },
  terrace: { label: "Sky Terrace (+150)", cls: "badge-terrace" },
  cantilever: { label: "Cantilever Truss (CoM Hold)", cls: "badge-cantilever" },
  atrium: { label: "Glass Atrium (2× Score)", cls: "badge-atrium" },
};

class GameApp {
  constructor() {
    this.canvas = document.getElementById("game-canvas");
    this.renderer = new Renderer3D(this.canvas);
    this.audio = new SoundEngine();

    this.state = "TITLE"; // TITLE | PLAYING | PAUSED | GAME_OVER | VICTORY
    this.mode = "city_block"; // skyscraper | city_block | daily
    this.seed = Math.floor(Math.random() * 1_000_000) + 1;
    this.dailyChallenge = null;

    this.towers = [];
    this.activeTowerIdx = 0;
    this.movingSlab = null;
    this.activeFloorSpec = null;
    this.debris = [];
    this.dropsLog = [];

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.totalFloorsPlaced = 0;

    this.nudgeCharges = CONSTANTS.NUDGE_MAX_CHARGES;
    this.focusEnergy = 1.0;
    this.focusActive = false;

    this.slideDir = 1;
    this.slidePos = 0;
    this.helpOpen = false;
    this.edgeDrawerOpen = false;
    this.lastVerification = null;

    this._lastTime = performance.now();
    this._acc = 0;
    this._bindDom();
    this._bindEvents();
  }

  _bindDom() {
    this.elScore = document.getElementById("hud-score");
    this.elFloor = document.getElementById("hud-floor");
    this.elCombo = document.getElementById("hud-combo");
    this.elBlockBadge = document.getElementById("hud-block-type");
    this.elWind = document.getElementById("hud-wind");
    this.elFocusFill = document.getElementById("hud-focus-fill");
    this.elNudges = document.getElementById("hud-nudges");
    this.elModeBadge = document.getElementById("hud-mode-label");

    this.elTitleOverlay = document.getElementById("overlay-title");
    this.elPauseOverlay = document.getElementById("overlay-pause");
    this.elEndOverlay = document.getElementById("overlay-end");
    this.elHelpModal = document.getElementById("modal-help");

    this.elEndTitle = document.getElementById("end-title");
    this.elEndScore = document.getElementById("end-score");
    this.elEndFloors = document.getElementById("end-floors");
    this.elEndPerfects = document.getElementById("end-perfects");
    this.elEndCombo = document.getElementById("end-combo");
    this.elVerifyBadge = document.getElementById("verify-badge");
    this.elVerifyDetail = document.getElementById("verify-detail");

    this.elEdgePill = document.getElementById("edge-pill");
    this.elEdgePillText = document.getElementById("edge-pill-text");
    this.elEdgeDrawer = document.getElementById("edge-drawer");
    this.elEdgeInspectorBody = document.getElementById("edge-inspector-body");
    this.elDailySubtitle = document.getElementById("daily-subtitle");
  }

  _bindEvents() {
    window.addEventListener("resize", () => this.renderer.resize());

    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectMode(btn.getAttribute("data-mode"));
      });
    });

    document.getElementById("btn-start").addEventListener("click", () => this.startGame());
    document.getElementById("btn-resume").addEventListener("click", () => this.togglePause());
    document.getElementById("btn-restart-end").addEventListener("click", () => this.startGame());
    document.getElementById("btn-help-open").addEventListener("click", () => this.toggleHelp(true));
    document.getElementById("btn-help-title").addEventListener("click", () => this.toggleHelp(true));
    document.getElementById("btn-help-close").addEventListener("click", () => this.toggleHelp(false));
    document.getElementById("btn-mute").addEventListener("click", () => this._toggleMute());

    this.elEdgePill.addEventListener("click", () => {
      this.edgeDrawerOpen = !this.edgeDrawerOpen;
      this.elEdgeDrawer.classList.toggle("hidden", !this.edgeDrawerOpen);
      if (this.edgeDrawerOpen) {
        this.refreshEdgeInfo();
      }
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.helpOpen) return;
      if (this.state === "PLAYING") {
        this.dropCurrentSlab();
      }
    });

    window.addEventListener("keydown", (e) => this._onKeyDown(e));
    window.addEventListener("keyup", (e) => this._onKeyUp(e));
  }

  _toggleMute() {
    const muted = this.audio.toggleMute();
    const btn = document.getElementById("btn-mute");
    btn.textContent = muted ? "M: Muted" : "M: Sound";
  }

  toggleHelp(force) {
    this.helpOpen = typeof force === "boolean" ? force : !this.helpOpen;
    this.elHelpModal.classList.toggle("hidden", !this.helpOpen);
    if (this.helpOpen && this.state === "PLAYING") {
      this.state = "PAUSED";
      this._syncOverlays();
    }
  }

  togglePause() {
    if (this.helpOpen) return;
    if (this.state === "PLAYING") {
      this.state = "PAUSED";
    } else if (this.state === "PAUSED") {
      this.state = "PLAYING";
    }
    this._syncOverlays();
  }

  selectMode(mode) {
    this.mode = mode;
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-mode") === mode);
    });
    if (this.state === "TITLE") {
      this._setupPreviewScene();
    }
    this._updateHud();
  }

  _onKeyDown(e) {
    const key = e.key;
    if (key === "h" || key === "H" || key === "?") {
      e.preventDefault();
      this.toggleHelp();
      return;
    }

    if (key === "Escape") {
      if (this.helpOpen) {
        this.toggleHelp(false);
      } else if (this.edgeDrawerOpen) {
        this.edgeDrawerOpen = false;
        this.elEdgeDrawer.classList.add("hidden");
      } else if (this.state === "PLAYING" || this.state === "PAUSED") {
        this.togglePause();
      }
      return;
    }

    if (this.helpOpen) return;

    if (key === "1") this.selectMode("skyscraper");
    if (key === "2") this.selectMode("city_block");
    if (key === "3") this.selectMode("daily");
    if (key === "m" || key === "M") this._toggleMute();

    if (key === "q" || key === "Q") {
      this.renderer.orbit(-Math.PI * 0.25);
    } else if (key === "e" || key === "E") {
      this.renderer.orbit(Math.PI * 0.25);
    }

    if (key === "p" || key === "P") {
      if (this.state === "PLAYING" || this.state === "PAUSED") {
        this.togglePause();
      }
      return;
    }

    if (key === "r" || key === "R") {
      if (this.state !== "TITLE") {
        this.startGame();
      }
      return;
    }

    if (key === "Shift") {
      this.focusActive = true;
    }

    if (key === " " || key === "Enter") {
      e.preventDefault();
      if (this.state === "TITLE" || this.state === "GAME_OVER" || this.state === "VICTORY") {
        this.startGame();
      } else if (this.state === "PLAYING") {
        this.dropCurrentSlab();
      }
      return;
    }

    if (this.state === "PLAYING") {
      if (key === "ArrowLeft" || key === "a" || key === "A") {
        e.preventDefault();
        this._nudge(-1);
      } else if (key === "ArrowRight" || key === "d" || key === "D") {
        e.preventDefault();
        this._nudge(1);
      }
    }
  }

  _onKeyUp(e) {
    if (e.key === "Shift") {
      this.focusActive = false;
    }
  }

  _nudge(dir) {
    if (!this.movingSlab || this.nudgeCharges <= 0) return;
    this.nudgeCharges -= 1;
    if (this.activeFloorSpec.axis === "x") {
      this.slidePos = Math.max(
        -CONSTANTS.SLIDE_BOUND,
        Math.min(CONSTANTS.SLIDE_BOUND, this.slidePos + dir * CONSTANTS.NUDGE_DISTANCE)
      );
      this.movingSlab.x = this.slidePos;
    } else {
      this.slidePos = Math.max(
        -CONSTANTS.SLIDE_BOUND,
        Math.min(CONSTANTS.SLIDE_BOUND, this.slidePos + dir * CONSTANTS.NUDGE_DISTANCE)
      );
      this.movingSlab.z = this.slidePos;
    }
    this.audio.playNudge();
    this._updateHud();
  }

  _createTowersForMode() {
    if (this.mode === "city_block") {
      return CONSTANTS.CITY_BLOCK_TOWERS.map((target, idx) => ({
        index: idx,
        targetFloors: target,
        offsetX: TOWER_OFFSETS[idx].x,
        offsetZ: TOWER_OFFSETS[idx].z,
        active: idx === 0,
        slabs: [makeFoundationSlab(idx)],
      }));
    }
    const target = this.mode === "daily" ? 20 : 999;
    return [
      {
        index: 0,
        targetFloors: target,
        offsetX: 0,
        offsetZ: 0,
        active: true,
        slabs: [makeFoundationSlab(0)],
      },
    ];
  }

  _setupPreviewScene() {
    this.towers = this._createTowersForMode();
    this.activeTowerIdx = 0;
    this.movingSlab = null;
    this.activeFloorSpec = null;
    this.debris = [];
    this.renderer.setCameraTarget(0, 2.2, 0, this.mode === "city_block" ? 0.85 : 1.0);
    this.renderer.snapCamera();
  }

  async startGame() {
    if (this.mode === "daily") {
      await this.fetchDailyChallenge();
      this.seed = this.dailyChallenge ? this.dailyChallenge.seed : 20261127;
    } else {
      this.seed = Math.floor(Math.random() * 1_000_000) + 1;
    }

    this.towers = this._createTowersForMode();
    this.activeTowerIdx = 0;
    this.debris = [];
    this.dropsLog = [];
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.totalFloorsPlaced = 0;
    this.nudgeCharges = CONSTANTS.NUDGE_MAX_CHARGES;
    this.focusEnergy = 1.0;
    this.focusActive = false;
    this.lastVerification = null;

    this.state = "PLAYING";
    this._spawnNextSlab();
    this._syncOverlays();
    this._updateHud();
  }

  _spawnNextSlab() {
    const tower = this.towers[this.activeTowerIdx];
    const floorIndex = tower.slabs.length;
    const prev = tower.slabs[tower.slabs.length - 1];
    const spec = getFloorSpec(floorIndex, this.seed, this.mode, tower.index);

    this.activeFloorSpec = spec;
    this.slideDir = spec.start_sign;
    this.slidePos = -spec.start_sign * (CONSTANTS.SLIDE_BOUND * 0.78);

    this.movingSlab = {
      x: spec.axis === "x" ? this.slidePos : prev.x,
      z: spec.axis === "z" ? this.slidePos : prev.z,
      y: prev.y + prev.h,
      w: prev.w,
      d: prev.d,
      h: CONSTANTS.FLOOR_HEIGHT,
      floor_index: floorIndex,
      block_type: spec.block_type,
      color: spec.color,
    };

    const zoom = this.mode === "city_block" ? 0.92 : 1.0;
    this.renderer.setCameraTarget(
      tower.offsetX,
      Math.max(2.4, floorIndex * CONSTANTS.FLOOR_HEIGHT + 0.6),
      tower.offsetZ,
      zoom
    );
  }

  dropCurrentSlab() {
    if (!this.movingSlab || this.state !== "PLAYING") return;

    const tower = this.towers[this.activeTowerIdx];
    const prev = tower.slabs[tower.slabs.length - 1];
    const spec = this.activeFloorSpec;

    const dropX = Number(this.movingSlab.x.toFixed(6));
    const dropZ = Number(this.movingSlab.z.toFixed(6));
    this.movingSlab.x = dropX;
    this.movingSlab.z = dropZ;

    this.dropsLog.push({
      x: dropX,
      z: dropZ,
    });

    const res = evaluateDrop(prev, this.movingSlab, spec, this.combo);

    if (res.outcome === "missed") {
      this.debris.push({
        ...res.cut_debris,
        offsetX: tower.offsetX,
        offsetZ: tower.offsetZ,
      });
      this.movingSlab = null;
      this.audio.playMiss();
      this.renderer.addCallout(
        "STRUCTURAL MISS",
        tower.offsetX + prev.x,
        prev.y + 1.4,
        tower.offsetZ + prev.z,
        "#C85A5A"
      );
      this._finishGame(false);
      return;
    }

    tower.slabs.push(res.placed_slab);
    this.score += res.points;
    this.combo = res.combo;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.totalFloorsPlaced += 1;

    const wx = tower.offsetX + res.placed_slab.x;
    const wy = res.placed_slab.y + res.placed_slab.h;
    const wz = tower.offsetZ + res.placed_slab.z;

    if (res.outcome === "perfect") {
      this.perfectCount += 1;
      this.audio.playPerfect(this.combo, spec.block_type);
      this.renderer.spawnImpactParticles(wx, wy, wz, res.placed_slab.color, 14, 1.3);
      if (this.combo % 3 === 0 && this.nudgeCharges < CONSTANTS.NUDGE_MAX_CHARGES) {
        this.nudgeCharges += 1;
      }
      const label = res.expanded
        ? `EXPANDED! ×${this.combo}`
        : this.combo > 1
        ? `PERFECT ×${this.combo}`
        : "PERFECT";
      this.renderer.addCallout(label, wx, wy + 0.5, wz, "#2E7D63");
    } else if (res.outcome === "cantilever_held") {
      this.audio.playCantilever();
      this.renderer.spawnImpactParticles(wx, wy, wz, "#A5D4EC", 10, 1.0);
      this.renderer.addCallout("CANTILEVER HELD", wx, wy + 0.5, wz, "#3B6C8C");
    } else {
      this.audio.playSlice(spec.block_type);
      this.renderer.spawnImpactParticles(wx, wy, wz, res.placed_slab.color, 8, 0.9);
      if (res.cut_debris) {
        this.debris.push({
          ...res.cut_debris,
          offsetX: tower.offsetX,
          offsetZ: tower.offsetZ,
        });
      }
    }

    // Check tower completion for City Block / Daily Edge modes
    const floorsOnTower = tower.slabs.length - 1;
    if (this.mode === "city_block" && floorsOnTower >= tower.targetFloors) {
      this.score += 300;
      this.audio.playTowerComplete();
      this.renderer.addCallout("TOWER COMPLETE +300", wx, wy + 1.1, wz, "#2F3540");
      tower.active = false;
      if (this.activeTowerIdx + 1 < this.towers.length) {
        this.activeTowerIdx += 1;
        this.towers[this.activeTowerIdx].active = true;
        this.combo = 0;
        this._spawnNextSlab();
      } else {
        this.movingSlab = null;
        this._finishGame(true);
        return;
      }
    } else if (this.mode === "daily" && floorsOnTower >= tower.targetFloors) {
      this.score += 500;
      this.audio.playTowerComplete();
      this.movingSlab = null;
      this._finishGame(true);
      return;
    } else {
      this._spawnNextSlab();
    }

    this._updateHud();
  }

  _finishGame(victory) {
    this.state = victory ? "VICTORY" : "GAME_OVER";
    const midY = Math.max(
      3.5,
      this.towers.reduce((acc, t) => Math.max(acc, t.slabs.length * CONSTANTS.FLOOR_HEIGHT), 0) * 0.48
    );
    this.renderer.setCameraTarget(0, midY, 0, this.mode === "city_block" ? 0.64 : 0.78);
    this._syncOverlays();
    this._updateHud();
    this._verifyRunOnEdge();
  }

  _syncOverlays() {
    this.elTitleOverlay.classList.toggle("hidden", this.state !== "TITLE");
    this.elPauseOverlay.classList.toggle("hidden", this.state !== "PAUSED" || this.helpOpen);
    const showEnd = this.state === "GAME_OVER" || this.state === "VICTORY";
    this.elEndOverlay.classList.toggle("hidden", !showEnd);

    if (showEnd) {
      this.elEndTitle.textContent =
        this.state === "VICTORY" ? "District Skyline Complete" : "Tower Toppled";
      this.elEndScore.textContent = String(this.score);
      this.elEndFloors.textContent = String(this.totalFloorsPlaced);
      this.elEndPerfects.textContent = String(this.perfectCount);
      this.elEndCombo.textContent = `×${this.maxCombo}`;
    }
  }

  _updateHud() {
    this.elScore.textContent = String(this.score);
    const tower = this.towers[this.activeTowerIdx];
    const floorsOnTower = tower ? Math.max(0, tower.slabs.length - 1) : 0;
    if (this.mode === "city_block") {
      const target = tower ? tower.targetFloors : 8;
      this.elFloor.textContent = `T${this.activeTowerIdx + 1}/3 · ${floorsOnTower}/${target}`;
      this.elModeBadge.textContent = "City Block";
    } else if (this.mode === "daily") {
      this.elFloor.textContent = `${floorsOnTower}/20`;
      this.elModeBadge.textContent = this.dailyChallenge
        ? `Daily · ${this.dailyChallenge.district_name}`
        : "Daily Edge";
    } else {
      this.elFloor.textContent = `Floor ${floorsOnTower}`;
      this.elModeBadge.textContent = "Endless Skyscraper";
    }

    this.elCombo.textContent = `×${this.combo}`;
    this.elCombo.classList.toggle("combo-hot", this.combo >= 3);

    const bType = this.activeFloorSpec ? this.activeFloorSpec.block_type : "standard";
    const info = BLOCK_TYPE_LABELS[bType] || BLOCK_TYPE_LABELS.standard;
    this.elBlockBadge.textContent = info.label;
    this.elBlockBadge.className = `pill ${info.cls}`;

    const wind = this.activeFloorSpec ? this.activeFloorSpec.wind_bias : 0;
    if (Math.abs(wind) < 0.05) {
      this.elWind.textContent = "Wind: Calm";
    } else {
      const arrow = wind > 0 ? "→" : "←";
      this.elWind.textContent = `Wind: ${arrow} ${Math.abs(wind).toFixed(2)}`;
    }

    this.elFocusFill.style.width = `${Math.round(this.focusEnergy * 100)}%`;
    this.elNudges.textContent = `Nudges: ${"●".repeat(this.nudgeCharges)}${"○".repeat(
      CONSTANTS.NUDGE_MAX_CHARGES - this.nudgeCharges
    )}`;
  }

  _stepSimulation(dt) {
    if (this.state === "PLAYING" && this.movingSlab && this.activeFloorSpec) {
      const canFocus = this.focusActive && this.focusEnergy > 0.02;
      if (canFocus) {
        this.focusEnergy = Math.max(0, this.focusEnergy - CONSTANTS.FOCUS_DRAIN_RATE * dt);
      } else {
        this.focusEnergy = Math.min(1, this.focusEnergy + CONSTANTS.FOCUS_REGEN_RATE * dt);
      }
      const speedScale = canFocus ? CONSTANTS.FOCUS_SLOW_FACTOR : 1.0;

      // Smooth turn-around near rail bounds + altitude wind bias
      const distNorm = Math.min(1, Math.abs(this.slidePos) / CONSTANTS.SLIDE_BOUND);
      const edgeEase = 1.0 - 0.18 * distNorm * distNorm;
      const windPush = this.activeFloorSpec.wind_bias;
      const vel =
        (this.slideDir * this.activeFloorSpec.base_speed * edgeEase + windPush) * speedScale;

      this.slidePos += vel * dt;
      if (this.slidePos >= CONSTANTS.SLIDE_BOUND) {
        this.slidePos = CONSTANTS.SLIDE_BOUND;
        this.slideDir = -1;
      } else if (this.slidePos <= -CONSTANTS.SLIDE_BOUND) {
        this.slidePos = -CONSTANTS.SLIDE_BOUND;
        this.slideDir = 1;
      }

      if (this.activeFloorSpec.axis === "x") {
        this.movingSlab.x = this.slidePos;
      } else {
        this.movingSlab.z = this.slidePos;
      }
      this.elFocusFill.style.width = `${Math.round(this.focusEnergy * 100)}%`;
    }

    for (let i = 0; i < this.debris.length; i++) {
      this.debris[i] = stepDebris(this.debris[i], dt);
    }
    this.renderer.updateEffects(dt);
  }

  async refreshEdgeInfo() {
    try {
      const t0 = performance.now();
      const resp = await fetch("/api/edge/info");
      const rtt = Math.round(performance.now() - t0);
      const cache = resp.headers.get("X-Edge-Cache") || "BYPASS";
      const timing = resp.headers.get("Server-Timing") || "-";
      const data = await resp.json();

      this.elEdgePillText.textContent = `${data.node} · ${rtt}ms · ${cache}`;
      this.elEdgeInspectorBody.innerHTML = `
        <div><strong>Edge Node:</strong> ${data.node} (${data.region})</div>
        <div><strong>Runtime:</strong> ${data.runtime}</div>
        <div><strong>Stateless:</strong> ${data.stateless ? "Yes (Zero server session)" : "No"}</div>
        <div><strong>Cache:</strong> ${data.cache.entries} cached · ${data.cache.hits} hits / ${data.cache.misses} misses</div>
        <div><strong>Timing:</strong> ${timing} (RTT ${rtt}ms)</div>
        ${
          this.lastVerification
            ? `<div class="verify-sig"><strong>Last HMAC Seal:</strong> ${this.lastVerification.signature.slice(0, 24)}…</div>`
            : ""
        }
      `;
    } catch {
      this.elEdgePillText.textContent = "Offline / Local Canvas";
    }
  }

  async fetchDailyChallenge() {
    try {
      const resp = await fetch("/api/challenge/daily");
      if (resp.ok) {
        this.dailyChallenge = await resp.json();
        this.elDailySubtitle.textContent = `Today: ${this.dailyChallenge.district_name} (${this.dailyChallenge.wind_profile})`;
      }
    } catch {
      // Offline fallback keeps deterministic seed
    }
  }

  async _verifyRunOnEdge() {
    this.elVerifyBadge.textContent = "Verifying replay on edge…";
    this.elVerifyBadge.className = "verify-badge verify-pending";
    this.elVerifyDetail.textContent = "";

    try {
      const t0 = performance.now();
      const resp = await fetch("/api/verify-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seed: this.seed,
          mode: this.mode,
          claimed_score: this.score,
          drops: this.dropsLog,
        }),
      });
      const rtt = Math.round(performance.now() - t0);
      const data = await resp.json();
      this.lastVerification = data;

      if (resp.ok && data.verified) {
        this.elVerifyBadge.textContent = `Edge Verified · ${data.edge_node} (${rtt}ms)`;
        this.elVerifyBadge.className = "verify-badge verify-ok";
        this.elVerifyDetail.textContent = `HMAC-SHA256: ${data.signature.slice(0, 20)}… · ${data.reason}`;
      } else {
        this.elVerifyBadge.textContent = "Verification Mismatch";
        this.elVerifyBadge.className = "verify-badge verify-fail";
        this.elVerifyDetail.textContent = data.reason || data.error || "Unknown error";
      }
      if (this.edgeDrawerOpen) {
        this.refreshEdgeInfo();
      }
    } catch {
      this.elVerifyBadge.textContent = "Edge Verification Unavailable";
      this.elVerifyBadge.className = "verify-badge verify-fail";
    }
  }

  async init() {
    await loadConstants();
    this.renderer.resize();
    this._setupPreviewScene();
    this._syncOverlays();
    this._updateHud();
    this.refreshEdgeInfo();
    this.fetchDailyChallenge();

    const tick = (now) => {
      const frameDt = Math.min(0.05, Math.max(0, (now - this._lastTime) / 1000));
      this._lastTime = now;
      this._acc += frameDt;
      while (this._acc >= CONSTANTS.FIXED_DT) {
        this._stepSimulation(CONSTANTS.FIXED_DT);
        this._acc -= CONSTANTS.FIXED_DT;
      }
      this.renderer.render({
        towers: this.towers,
        activeTower: this.towers[this.activeTowerIdx],
        movingSlab: this.movingSlab,
        activeFloorSpec: this.activeFloorSpec,
        debris: this.debris,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

const app = new GameApp();
app.init();
