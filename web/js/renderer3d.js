import { CONSTANTS } from "./physics.js";

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function shadeHex(hex, factor, coolShift = 0) {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return `rgb(${clamp(r * factor - coolShift)}, ${clamp(g * factor)}, ${clamp(
    b * factor + coolShift
  )})`;
}

function rotateAroundAxis(px, py, pz, axis, angle) {
  if (!angle) return { x: px, y: py, z: pz };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === "z") {
    return { x: px * c - py * s, y: px * s + py * c, z: pz };
  }
  return { x: px, y: py * c - pz * s, z: py * s + pz * c };
}

export class Renderer3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.width = 1280;
    this.height = 720;
    this.dpr = 1;

    this.yaw = Math.PI * 0.25;
    this.targetYaw = Math.PI * 0.25;
    this.pitch = 0.48;
    this.camX = 0;
    this.camY = 2.6;
    this.camZ = 0;
    this.targetCamX = 0;
    this.targetCamY = 2.6;
    this.targetCamZ = 0;
    this.zoom = 1.0;
    this.targetZoom = 1.0;

    this.particles = [];
    this.callouts = [];
    this.windPhase = 0;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(320, rect.width || window.innerWidth);
    this.height = Math.max(320, rect.height || window.innerHeight);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  orbit(deltaYaw) {
    this.targetYaw += deltaYaw;
  }

  setCameraTarget(x, y, z, zoom = 1.0) {
    this.targetCamX = x;
    this.targetCamY = y;
    this.targetCamZ = z;
    this.targetZoom = zoom;
  }

  snapCamera() {
    this.yaw = this.targetYaw;
    this.camX = this.targetCamX;
    this.camY = this.targetCamY;
    this.camZ = this.targetCamZ;
    this.zoom = this.targetZoom;
  }

  spawnImpactParticles(x, y, z, color, count = 12, spread = 1.2) {
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = (0.7 + Math.random() * 1.4) * spread;
      this.particles.push({
        x,
        y,
        z,
        vx: Math.cos(a) * spd,
        vy: 1.2 + Math.random() * 2.2,
        vz: Math.sin(a) * spd,
        life: 0.55 + Math.random() * 0.35,
        maxLife: 0.9,
        size: 3 + Math.random() * 4,
        color,
      });
    }
  }

  addCallout(text, x, y, z, accent = "#2F3540") {
    this.callouts.push({
      text,
      x,
      y,
      z,
      accent,
      life: 1.15,
      maxLife: 1.15,
    });
  }

  updateEffects(dt) {
    this.yaw += (this.targetYaw - this.yaw) * Math.min(1, dt * 8);
    this.camX += (this.targetCamX - this.camX) * Math.min(1, dt * 6);
    this.camY += (this.targetCamY - this.camY) * Math.min(1, dt * 5);
    this.camZ += (this.targetCamZ - this.camZ) * Math.min(1, dt * 6);
    this.zoom += (this.targetZoom - this.zoom) * Math.min(1, dt * 4);
    this.windPhase += dt * 2.2;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.vy -= 9.5 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.02, p.y + p.vy * dt);
      p.z += p.vz * dt;
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
      }
    }

    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i];
      c.y += dt * 0.95;
      c.life -= dt;
      if (c.life <= 0) {
        this.callouts.splice(i, 1);
      }
    }
  }

  project(wx, wy, wz) {
    const dx = wx - this.camX;
    const dy = wy - this.camY;
    const dz = wz - this.camZ;

    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);

    // Camera-space rotation: yaw around Y, pitch around X
    const rx = dx * cy - dz * sy;
    const rzTmp = dx * sy + dz * cy;
    const ry = dy * cp - rzTmp * sp;
    const rz = dy * sp + rzTmp * cp;

    const baseScale = Math.min(this.width, this.height) * 0.056 * this.zoom;
    const persp = 1.0 / (1.0 + rz * 0.014);
    const screenX = this.width * 0.5 + rx * baseScale * persp;
    const screenY = this.height * 0.54 - ry * baseScale * persp;
    return { x: screenX, y: screenY, depth: rz, scale: baseScale * persp };
  }

  _drawPoly(pts, fill, stroke = null, lineWidth = 1) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = "round";
      ctx.stroke();
    }
  }

  _drawDistantSkyline() {
    const ctx = this.ctx;
    const baseY = this.height * 0.86;
    const silhouettes = [
      { x: 0.06, w: 0.055, h: 0.22 },
      { x: 0.12, w: 0.045, h: 0.31 },
      { x: 0.17, w: 0.06, h: 0.18 },
      { x: 0.77, w: 0.055, h: 0.24 },
      { x: 0.83, w: 0.065, h: 0.34 },
      { x: 0.905, w: 0.05, h: 0.2 },
    ];
    ctx.save();
    ctx.fillStyle = "rgba(209, 214, 222, 0.45)";
    for (const b of silhouettes) {
      const bx = b.x * this.width;
      const bw = b.w * this.width;
      const bh = b.h * this.height;
      ctx.fillRect(bx, baseY - bh, bw, bh);
    }
    ctx.restore();
  }

  _drawPlinthAndGrid(towers) {
    const ctx = this.ctx;
    const minX = -11.5;
    const maxX = 11.5;
    const minZ = -8.5;
    const maxZ = 8.5;

    const c0 = this.project(minX, 0, minZ);
    const c1 = this.project(maxX, 0, minZ);
    const c2 = this.project(maxX, 0, maxZ);
    const c3 = this.project(minX, 0, maxZ);
    this._drawPoly([c0, c1, c2, c3], CONSTANTS.THEME.plinth, "#CFD5DD", 1.2);

    ctx.save();
    ctx.strokeStyle = CONSTANTS.THEME.grid;
    ctx.lineWidth = 1;
    for (let gx = -10; gx <= 10; gx += 2) {
      const a = this.project(gx, 0.004, minZ);
      const b = this.project(gx, 0.004, maxZ);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (let gz = -8; gz <= 8; gz += 2) {
      const a = this.project(minX, 0.004, gz);
      const b = this.project(maxX, 0.004, gz);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();

    // City lot pads and miniature pastel trees
    for (const t of towers) {
      const ox = t.offsetX;
      const oz = t.offsetZ;
      const padHalf = 2.65;
      const p0 = this.project(ox - padHalf, 0.01, oz - padHalf);
      const p1 = this.project(ox + padHalf, 0.01, oz - padHalf);
      const p2 = this.project(ox + padHalf, 0.01, oz + padHalf);
      const p3 = this.project(ox - padHalf, 0.01, oz + padHalf);
      const padFill = t.active ? "#EAECEF" : "#E4E7EC";
      const padStroke = t.active ? "#A5B4C8" : "#CFD5DD";
      this._drawPoly([p0, p1, p2, p3], padFill, padStroke, t.active ? 1.5 : 1);

      // Decorative miniature pastel trees on plaza corners
      const treeCoords = [
        [ox - 2.35, oz + 2.3],
        [ox + 2.35, oz - 2.3],
      ];
      for (const [tx, tz] of treeCoords) {
        const trunkBase = this.project(tx, 0.01, tz);
        const canopyPos = this.project(tx, 0.42, tz);
        const r = Math.max(4, canopyPos.scale * 0.24);
        ctx.save();
        ctx.strokeStyle = "#B7ACA0";
        ctx.lineWidth = Math.max(1.5, r * 0.28);
        ctx.beginPath();
        ctx.moveTo(trunkBase.x, trunkBase.y);
        ctx.lineTo(canopyPos.x, canopyPos.y);
        ctx.stroke();

        ctx.fillStyle = "#AEE0C7";
        ctx.beginPath();
        ctx.arc(canopyPos.x, canopyPos.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#8DC5AA";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  _drawBox3D(box) {
    const {
      x,
      y,
      z,
      w,
      h,
      d,
      color,
      blockType = "standard",
      rotAxis = "z",
      angle = 0,
      alpha = 1.0,
      isMoving = false,
    } = box;

    const hw = w * 0.5;
    const hh = h * 0.5;
    const hd = d * 0.5;
    const cyCenter = y + hh;

    const localCorners = [
      [-hw, -hh, -hd], // 0: min x, bottom, min z
      [hw, -hh, -hd],  // 1: max x, bottom, min z
      [hw, -hh, hd],   // 2: max x, bottom, max z
      [-hw, -hh, hd],  // 3: min x, bottom, max z
      [-hw, hh, -hd],  // 4: min x, top, min z
      [hw, hh, -hd],   // 5: max x, top, min z
      [hw, hh, hd],    // 6: max x, top, max z
      [-hw, hh, hd],   // 7: min x, top, max z
    ];

    const worldCorners = localCorners.map(([lx, ly, lz]) => {
      const r = rotateAroundAxis(lx, ly, lz, rotAxis, angle);
      return { x: x + r.x, y: cyCenter + r.y, z: z + r.z };
    });

    const projected = worldCorners.map((c) => this.project(c.x, c.y, c.z));

    const faces = [
      { idx: [4, 5, 6, 7], nx: 0, ny: 1, nz: 0, shade: 1.04, cool: -2, isTop: true },
      { idx: [3, 2, 6, 7], nx: 0, ny: 0, nz: 1, shade: 0.92, cool: 4, isSide: true },
      { idx: [0, 1, 5, 4], nx: 0, ny: 0, nz: -1, shade: 0.88, cool: 6, isSide: true },
      { idx: [1, 2, 6, 5], nx: 1, ny: 0, nz: 0, shade: 0.82, cool: 8, isSide: true },
      { idx: [0, 3, 7, 4], nx: -1, ny: 0, nz: 0, shade: 0.85, cool: 5, isSide: true },
    ];

    const camForwardX = Math.sin(this.yaw) * Math.cos(this.pitch);
    const camForwardY = -Math.sin(this.pitch);
    const camForwardZ = Math.cos(this.yaw) * Math.cos(this.pitch);

    const visibleFaces = [];
    for (const f of faces) {
      const rn = rotateAroundAxis(f.nx, f.ny, f.nz, rotAxis, angle);
      // Face points toward camera when dot(normal, camToScene) < 0
      const dot = rn.x * -camForwardX + rn.y * -camForwardY + rn.z * -camForwardZ;
      if (dot > -0.02 || f.isTop) {
        const avgDepth =
          f.idx.reduce((acc, idx) => acc + projected[idx].depth, 0) / f.idx.length;
        visibleFaces.push({ ...f, avgDepth });
      }
    }

    // Back-to-front per-face draw (top last)
    visibleFaces.sort((a, b) => {
      if (a.isTop !== b.isTop) return a.isTop ? 1 : -1;
      return b.avgDepth - a.avgDepth;
    });

    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha * (blockType === "atrium" ? 0.88 : 1.0);

    const outline = isMoving ? "rgba(47, 53, 64, 0.35)" : "rgba(47, 53, 64, 0.16)";

    for (const f of visibleFaces) {
      const pts = f.idx.map((i) => projected[i]);
      let fill = shadeHex(color, f.shade, f.cool);
      if (blockType === "cantilever" && f.isSide) {
        fill = shadeHex("#BFC7D3", f.shade + 0.05, f.cool);
      }
      this._drawPoly(pts, fill, outline, 1);

      if (f.isSide && h >= 0.4 && w >= 0.55 && d >= 0.55) {
        this._drawFacadeDetails(pts, blockType, color);
      }

      if (f.isTop && blockType === "terrace" && !isMoving && w >= 0.7 && d >= 0.7) {
        this._drawTerraceDetails(x, y + h, z, w, d);
      }
    }

    ctx.restore();
  }

  _drawFacadeDetails(pts, blockType, baseColor) {
    const ctx = this.ctx;
    // pts: [bottom-left, bottom-right, top-right, top-left]
    const lerpPt = (a, b, t) => ({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    });

    if (blockType === "cantilever") {
      ctx.save();
      ctx.strokeStyle = "rgba(47, 53, 64, 0.28)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.moveTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (blockType === "atrium") {
      const g0 = lerpPt(pts[0], pts[1], 0.16);
      const g1 = lerpPt(pts[0], pts[1], 0.36);
      const g2 = lerpPt(pts[3], pts[2], 0.56);
      const g3 = lerpPt(pts[3], pts[2], 0.36);
      this._drawPoly([g0, g1, g2, g3], "rgba(255, 255, 255, 0.28)");
      return;
    }

    // Standard / Terrace architectural windows
    const faceWidthPx = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const cols = Math.max(1, Math.min(4, Math.floor(faceWidthPx / 22)));
    const winFill = shadeHex(baseColor, 0.62, 12);

    for (let c = 0; c < cols; c++) {
      const u0 = (c + 0.22) / cols;
      const u1 = (c + 0.78) / cols;
      const b0 = lerpPt(pts[0], pts[1], u0);
      const b1 = lerpPt(pts[0], pts[1], u1);
      const t0 = lerpPt(pts[3], pts[2], u0);
      const t1 = lerpPt(pts[3], pts[2], u1);
      const q0 = lerpPt(b0, t0, 0.26);
      const q1 = lerpPt(b1, t1, 0.26);
      const q2 = lerpPt(b1, t1, 0.74);
      const q3 = lerpPt(b0, t0, 0.74);
      this._drawPoly([q0, q1, q2, q3], winFill);
    }
  }

  _drawTerraceDetails(x, yTop, z, w, d) {
    const ctx = this.ctx;
    const spots = [
      [x - w * 0.28, z - d * 0.24],
      [x + w * 0.28, z + d * 0.24],
    ];
    for (const [sx, sz] of spots) {
      const p = this.project(sx, yTop + 0.08, sz);
      const r = Math.max(2.5, p.scale * 0.12);
      ctx.save();
      ctx.fillStyle = "#95D1B3";
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _drawAlignmentGuide(prevSlab, movingSlab, offsetX, offsetZ) {
    if (!prevSlab || !movingSlab) return;
    const yTop = prevSlab.y + prevSlab.h + 0.012;
    const minX = Math.max(
      prevSlab.x - prevSlab.w * 0.5,
      movingSlab.x - movingSlab.w * 0.5
    );
    const maxX = Math.min(
      prevSlab.x + prevSlab.w * 0.5,
      movingSlab.x + movingSlab.w * 0.5
    );
    const minZ = Math.max(
      prevSlab.z - prevSlab.d * 0.5,
      movingSlab.z - movingSlab.d * 0.5
    );
    const maxZ = Math.min(
      prevSlab.z + prevSlab.d * 0.5,
      movingSlab.z + movingSlab.d * 0.5
    );

    if (maxX <= minX || maxZ <= minZ) return;

    const p0 = this.project(offsetX + minX, yTop, offsetZ + minZ);
    const p1 = this.project(offsetX + maxX, yTop, offsetZ + minZ);
    const p2 = this.project(offsetX + maxX, yTop, offsetZ + maxZ);
    const p3 = this.project(offsetX + minX, yTop, offsetZ + maxZ);
    this._drawPoly(
      [p0, p1, p2, p3],
      "rgba(165, 212, 236, 0.34)",
      "rgba(47, 53, 64, 0.38)",
      1.2
    );
  }

  _drawWindRibbons(windBias, targetY) {
    if (Math.abs(windBias) < 0.05) return;
    const ctx = this.ctx;
    const dir = Math.sign(windBias);
    const strength = Math.abs(windBias) / CONSTANTS.MAX_WIND_BIAS;
    ctx.save();
    ctx.strokeStyle = `rgba(120, 152, 178, ${0.22 + strength * 0.28})`;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    for (let i = 0; i < 4; i++) {
      const y = targetY + (i - 1.5) * 0.9;
      const offset = ((this.windPhase * dir * (1.2 + strength) + i * 2.1) % 10) - 5;
      const a = this.project(offset - dir * 1.4, y, -3 + i * 1.8);
      const b = this.project(offset + dir * 1.4, y, -3 + i * 1.8);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  render(scene) {
    const ctx = this.ctx;
    ctx.fillStyle = CONSTANTS.THEME.background;
    ctx.fillRect(0, 0, this.width, this.height);

    this._drawDistantSkyline();
    this._drawPlinthAndGrid(scene.towers);

    // Collect all 3D boxes across towers, active moving block, and tumbling debris
    const boxes = [];
    for (const tower of scene.towers) {
      for (const s of tower.slabs) {
        const wx = tower.offsetX + s.x;
        const wz = tower.offsetZ + s.z;
        const p = this.project(wx, s.y + s.h * 0.5, wz);
        boxes.push({
          x: wx,
          y: s.y,
          z: wz,
          w: s.w,
          h: s.h,
          d: s.d,
          color: s.color,
          blockType: s.block_type,
          rotAxis: "z",
          angle: 0,
          depth: p.depth,
          elevation: s.y,
          isMoving: false,
        });
      }
    }

    if (scene.movingSlab && scene.activeTower) {
      const t = scene.activeTower;
      const m = scene.movingSlab;
      const wx = t.offsetX + m.x;
      const wz = t.offsetZ + m.z;
      const p = this.project(wx, m.y + m.h * 0.5, wz);
      boxes.push({
        x: wx,
        y: m.y,
        z: wz,
        w: m.w,
        h: m.h,
        d: m.d,
        color: m.color,
        blockType: m.block_type,
        rotAxis: "z",
        angle: 0,
        depth: p.depth,
        elevation: m.y,
        isMoving: true,
      });
    }

    for (const deb of scene.debris) {
      const wx = (deb.offsetX || 0) + deb.x;
      const wz = (deb.offsetZ || 0) + deb.z;
      const p = this.project(wx, deb.y + deb.h * 0.5, wz);
      boxes.push({
        x: wx,
        y: deb.y,
        z: wz,
        w: deb.w,
        h: deb.h,
        d: deb.d,
        color: deb.color,
        blockType: deb.block_type,
        rotAxis: deb.rot_axis || "z",
        angle: deb.angle || 0,
        depth: p.depth,
        elevation: deb.y,
        isMoving: false,
      });
    }

    // Painter's algorithm: draw farthest depth first, lower floor before higher floor at equal depth
    boxes.sort((a, b) => {
      const depthDiff = b.depth - a.depth;
      if (Math.abs(depthDiff) > 0.35) return depthDiff;
      return a.elevation - b.elevation;
    });

    for (const b of boxes) {
      this._drawBox3D(b);
    }

    if (scene.movingSlab && scene.activeTower) {
      const topSlab = scene.activeTower.slabs[scene.activeTower.slabs.length - 1];
      this._drawAlignmentGuide(
        topSlab,
        scene.movingSlab,
        scene.activeTower.offsetX,
        scene.activeTower.offsetZ
      );
    }

    if (scene.activeFloorSpec && scene.activeTower) {
      this._drawWindRibbons(
        scene.activeFloorSpec.wind_bias,
        scene.activeTower.slabs.length * CONSTANTS.FLOOR_HEIGHT + 1.0
      );
    }

    // Draw particles
    for (const p of this.particles) {
      const sp = this.project(p.x, p.y, p.z);
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, p.size * (p.life / p.maxLife), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Draw floating callouts
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "600 15px system-ui, -apple-system, sans-serif";
    for (const c of this.callouts) {
      const sp = this.project(c.x, c.y, c.z);
      ctx.globalAlpha = Math.min(1, c.life / 0.45);
      ctx.fillStyle = c.accent;
      ctx.fillText(c.text, sp.x, sp.y);
    }
    ctx.restore();
  }
}
