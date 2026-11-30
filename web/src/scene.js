// three.js view of the edge world: pastel city plaza, the tower, the crane and effects.
// Purely presentational: every body pose comes from edge snapshots (or the shared kinematics).

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { BLOCK, THEME } from "../../shared/constants.js";

// crane mast stands behind the tower as seen from the default camera angle
const MAST = { x: 0, z: -3.0, seg: 0.5, width: 0.34 };

function canvasTexture(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xf1ebf2, 18, 62);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);

    this.azimuth = 0.62;
    this.elevation = 0.36;
    this.radius = 9.5;
    this.target = new THREE.Vector3(0, 1.6, 0);
    this.targetGoal = this.target.clone();
    this.radiusGoal = this.radius;
    this.shakeAmt = 0;

    this.bodies = new Map(); // id -> Object3D
    this.materials = new Map();
    this.particles = [];
    // everything simulated by the edge lives in `root` (the tower's frame)
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this._initLights();
    this._initTextures();
    this._initGeometry();
    this._initEnvironment();
    this._initCrane();
    this._initMarker();
    this.resize();
  }

  // ── setup ──────────────────────────────────────────────────────────────────

  _initLights() {
    this.scene.add(new THREE.HemisphereLight(0xf7fbff, 0xf1dfd2, 1.25));
    const sun = new THREE.DirectionalLight(0xfff1e0, 2.1);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    const cam = sun.shadow.camera;
    cam.left = -7;
    cam.right = 7;
    cam.top = 7;
    cam.bottom = -7;
    cam.near = 1;
    cam.far = 40;
    sun.shadow.radius = 4;
    this.scene.add(sun, sun.target);
    this.sun = sun;
  }

  _initTextures() {
    this.texRibbon = canvasTexture(256, 64, (g, w, h) => {
      g.fillStyle = "#e9f2f8";
      g.fillRect(0, 0, w, h);
      const grd = g.createLinearGradient(0, 0, 0, h);
      grd.addColorStop(0, "rgba(255,255,255,0.65)");
      grd.addColorStop(1, "rgba(150,175,200,0.35)");
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "rgba(90,105,125,0.55)";
      for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 3, h);
    });
    this.texRibbon.wrapS = THREE.RepeatWrapping;
    this.texPunched = canvasTexture(256, 64, (g, w, h) => {
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#9fb3c6";
      for (let x = 10; x < w; x += 42) g.fillRect(x, 16, 22, 30);
    });
    this.texTiles = canvasTexture(512, 512, (g, w, h) => {
      g.fillStyle = THEME.plaza;
      g.fillRect(0, 0, w, h);
      g.strokeStyle = "rgba(180,165,150,0.35)";
      g.lineWidth = 2;
      for (let i = 0; i <= w; i += 64) {
        g.beginPath();
        g.moveTo(i, 0);
        g.lineTo(i, h);
        g.moveTo(0, i);
        g.lineTo(w, i);
        g.stroke();
      }
    });
    this.texTiles.wrapS = this.texTiles.wrapT = THREE.RepeatWrapping;
    this.texTiles.repeat.set(10, 10);
  }

  _initGeometry() {
    const { width: w, height: h, depth: d } = BLOCK;
    this.geoBlock = new RoundedBoxGeometry(w, h, d, 3, 0.035);
    this.geoRibbon = new THREE.BoxGeometry(w + 0.012, h * 0.44, d + 0.012);
    this.geoSlab = new RoundedBoxGeometry(w + 0.04, 0.06, d + 0.04, 2, 0.02);
    this.geoBush = new THREE.IcosahedronGeometry(0.16, 1);
  }

  _mat(key, make) {
    if (!this.materials.has(key)) this.materials.set(key, make());
    return this.materials.get(key);
  }

  _initEnvironment() {
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(80, 64),
      new THREE.MeshStandardMaterial({ color: THEME.ground, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const plaza = new THREE.Mesh(
      new THREE.CircleGeometry(7, 64),
      new THREE.MeshStandardMaterial({ map: this.texTiles, roughness: 0.95 }),
    );
    plaza.rotation.x = -Math.PI / 2;
    plaza.position.y = 0.003;
    plaza.receiveShadow = true;
    this.scene.add(plaza);

    // trees around the plaza
    const trunkMat = new THREE.MeshStandardMaterial({ color: "#c9a98f", roughness: 1 });
    const leafMats = ["#bfe3c3", "#cfe8b9", "#b7dccd"].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true }),
    );
    const trunkGeo = new THREE.CylinderGeometry(0.05, 0.07, 0.5, 6);
    const crownGeo = new THREE.IcosahedronGeometry(0.42, 0);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.2;
      const r = 5.2 + (i % 3) * 0.7;
      const t = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.25;
      const crown = new THREE.Mesh(crownGeo, leafMats[i % 3]);
      crown.position.y = 0.75;
      crown.scale.setScalar(0.8 + ((i * 37) % 10) / 25);
      trunk.castShadow = crown.castShadow = true;
      t.add(trunk, crown);
      t.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      if (Math.abs(t.position.x - MAST.x) < 1 && Math.abs(t.position.z - MAST.z) < 1.5) continue;
      this.scene.add(t);
    }

    // distant pastel city
    const cityGeo = new THREE.BoxGeometry(1, 1, 1);
    cityGeo.translate(0, 0.5, 0);
    const cityMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
    const count = 70;
    const city = new THREE.InstancedMesh(cityGeo, cityMat, count);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < count; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 16 + rnd() * 22;
      const w = 1.2 + rnd() * 2;
      const hgt = 1.2 + rnd() * rnd() * 8;
      m.compose(
        new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI),
        new THREE.Vector3(w, hgt, w * (0.7 + rnd() * 0.6)),
      );
      city.setMatrixAt(i, m);
      col.set(THEME.pastels[i % THEME.pastels.length]).lerp(new THREE.Color("#f3eef0"), 0.3);
      city.setColorAt(i, col);
    }
    city.receiveShadow = true;
    this.scene.add(city);
  }

  _initCrane() {
    const mat = new THREE.MeshStandardMaterial({ color: THEME.crane, roughness: 0.6, metalness: 0.1 });
    const s = MAST.width;
    const t = 0.035;
    const parts = [];
    for (const [x, z] of [
      [-s / 2, -s / 2],
      [s / 2, -s / 2],
      [-s / 2, s / 2],
      [s / 2, s / 2],
    ]) {
      const g = new THREE.BoxGeometry(t, MAST.seg, t);
      g.translate(x, MAST.seg / 2, z);
      parts.push(g);
    }
    // diagonal braces on each face
    const diag = Math.hypot(s, MAST.seg);
    const ang = Math.atan2(MAST.seg, s);
    for (let f = 0; f < 4; f++) {
      const g = new THREE.BoxGeometry(diag, t * 0.7, t * 0.7);
      g.rotateZ(f % 2 ? ang : -ang);
      g.translate(0, MAST.seg / 2, s / 2);
      g.rotateY((f * Math.PI) / 2);
      parts.push(g);
    }
    this.mastSegGeo = mergeGeometries(parts);
    this.mast = new THREE.InstancedMesh(this.mastSegGeo, mat, 200);
    this.mast.castShadow = true;
    this.mast.count = 0;
    this.root.add(this.mast);

    this.jib = new THREE.Group();
    const jibLen = 5.8;
    const jibGeo = new THREE.BoxGeometry(0.22, 0.22, jibLen);
    jibGeo.translate(0, 0, jibLen / 2 - 1.6);
    const jib = new THREE.Mesh(jibGeo, mat);
    jib.castShadow = true;
    const cw = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.5), new THREE.MeshStandardMaterial({ color: "#c9cbd6" }));
    cw.position.set(0, -0.12, -1.35);
    cw.castShadow = true;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.3, 0.34), new THREE.MeshStandardMaterial({ color: "#f7f1e4" }));
    cab.position.set(0.26, -0.22, 0.05);
    const top = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 4), mat);
    top.position.set(0, 0.45, 0);
    this.jib.add(jib, cw, cab, top);
    this.root.add(this.jib);

    this.trolley = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.1, 0.3), new THREE.MeshStandardMaterial({ color: "#8e95a6" }));
    this.root.add(this.trolley);
    const ropeGeo = new THREE.CylinderGeometry(0.009, 0.009, 1, 5);
    ropeGeo.translate(0, -0.5, 0);
    this.rope = new THREE.Mesh(ropeGeo, new THREE.MeshStandardMaterial({ color: "#5d6473" }));
    this.root.add(this.rope);
    this.hook = new THREE.Mesh(new THREE.BoxGeometry(BLOCK.width * 0.6, 0.05, 0.06), new THREE.MeshStandardMaterial({ color: "#6d7484" }));
    this.root.add(this.hook);
    this.hanging = null;
    this.craneTop = 6;
  }

  _initMarker() {
    const g = new THREE.Group();
    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-BLOCK.width / 2, 0, -BLOCK.depth / 2),
        new THREE.Vector3(BLOCK.width / 2, 0, -BLOCK.depth / 2),
        new THREE.Vector3(BLOCK.width / 2, 0, BLOCK.depth / 2),
        new THREE.Vector3(-BLOCK.width / 2, 0, BLOCK.depth / 2),
      ]),
      new THREE.LineBasicMaterial({ color: 0x2e7d63, transparent: true, opacity: 0.9 }),
    );
    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(0.06, 20),
      new THREE.MeshBasicMaterial({ color: 0x2e7d63, transparent: true, opacity: 0.9 }),
    );
    dot.rotation.x = -Math.PI / 2;
    g.add(outline, dot);
    g.visible = false;
    this.marker = g;
    this.markerParts = [outline.material, dot.material];
    this.root.add(g);
  }

  // ── bodies ─────────────────────────────────────────────────────────────────

  makeBlockMesh(desc) {
    const g = new THREE.Group();
    const type = desc.type;
    if (desc.kind === "foundation") {
      const [w, h, d] = desc.size;
      const base = new THREE.Mesh(
        new RoundedBoxGeometry(w, h, d, 3, 0.04),
        this._mat(`found:${desc.color}`, () =>
          new THREE.MeshStandardMaterial({ color: new THREE.Color(desc.color).lerp(new THREE.Color("#e4e6ea"), 0.55), roughness: 0.9 }),
        ),
      );
      const step = new THREE.Mesh(
        new RoundedBoxGeometry(w + 0.5, 0.12, d + 0.5, 2, 0.03),
        new THREE.MeshStandardMaterial({ color: "#e6e2dc", roughness: 0.95 }),
      );
      step.position.y = -h / 2 + 0.06;
      base.castShadow = base.receiveShadow = step.receiveShadow = true;
      g.add(base, step);
      return g;
    }
    const glass = type === "glass";
    // floor plate at the bottom of every storey: reads as a building floor slab
    const slab = new THREE.Mesh(
      this.geoSlab,
      this._mat("slab", () => new THREE.MeshStandardMaterial({ color: "#f6f3ee", roughness: 0.7 })),
    );
    slab.position.y = -BLOCK.height / 2 + 0.03;
    slab.castShadow = true;
    slab.receiveShadow = true;
    g.add(slab);
    const body = new THREE.Mesh(
      this.geoBlock,
      this._mat(`body:${desc.color}:${glass}`, () =>
        glass
          ? new THREE.MeshStandardMaterial({ color: desc.color, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.72 })
          : new THREE.MeshStandardMaterial({ color: desc.color, roughness: 0.62 }),
      ),
    );
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    if (!glass) {
      const ribbon = new THREE.Mesh(
        this.geoRibbon,
        this._mat(`ribbon:${type}`, () =>
          new THREE.MeshStandardMaterial({
            map: type === "concrete" ? this.texPunched : this.texRibbon,
            roughness: 0.3,
            metalness: 0.05,
          }),
        ),
      );
      ribbon.position.y = 0.01;
      ribbon.receiveShadow = true;
      g.add(ribbon);
    } else {
      const frame = new THREE.Mesh(
        this.geoSlab,
        this._mat("glassframe", () => new THREE.MeshStandardMaterial({ color: "#f4f7fa", roughness: 0.5 })),
      );
      frame.position.y = BLOCK.height / 2 - 0.035;
      frame.castShadow = true;
      g.add(frame);
    }
    if (type === "garden") {
      const leaf = this._mat("bush", () => new THREE.MeshStandardMaterial({ color: "#9fd4a7", roughness: 0.9, flatShading: true }));
      for (const [x, z, s] of [
        [-0.35, -0.3, 1],
        [0.32, -0.25, 0.8],
        [0.05, 0.3, 1.15],
        [-0.38, 0.35, 0.7],
      ]) {
        const b = new THREE.Mesh(this.geoBush, leaf);
        b.position.set(x, BLOCK.height / 2 + 0.1 * s, z);
        b.scale.setScalar(s);
        b.castShadow = true;
        g.add(b);
      }
    }
    return g;
  }

  addBody(desc) {
    this.removeBody(desc.id);
    const mesh = this.makeBlockMesh(desc);
    mesh.userData.desc = desc;
    this.setPose(mesh, desc.pose);
    this.bodies.set(desc.id, mesh);
    this.root.add(mesh);
    return mesh;
  }

  removeBody(id) {
    const m = this.bodies.get(id);
    if (m) {
      this.root.remove(m);
      this.bodies.delete(id);
    }
  }

  clearBodies() {
    for (const id of [...this.bodies.keys()]) this.removeBody(id);
    this.setHanging(null);
  }

  setPose(obj, pose) {
    obj.position.set(pose[0], pose[1], pose[2]);
    if (pose.length >= 7) obj.quaternion.set(pose[3], pose[4], pose[5], pose[6]);
  }

  // ── crane ──────────────────────────────────────────────────────────────────

  setHanging(desc) {
    if (this.hanging) this.root.remove(this.hanging);
    this.hanging = desc ? this.makeBlockMesh(desc) : null;
    if (this.hanging) this.root.add(this.hanging);
  }

  /** pivot: trolley position; blockPos: hanging block centre or null (empty hook pulled up). */
  updateCrane(pivot, blockPos) {
    const jibY = pivot[1] + 0.35;
    if (Math.abs(jibY - this.craneTop) > 1e-3) {
      this.craneTop = jibY;
      const n = Math.min(200, Math.ceil(jibY / MAST.seg));
      const m = new THREE.Matrix4();
      for (let i = 0; i < n; i++) {
        m.makeTranslation(MAST.x, i * MAST.seg, MAST.z);
        this.mast.setMatrixAt(i, m);
      }
      this.mast.count = n;
      this.mast.instanceMatrix.needsUpdate = true;
      // three.js computes an InstancedMesh's bounding sphere once and culls with it: refresh it after
      // the mast grows, or the whole mast is culled as soon as the camera rises with the tower
      this.mast.computeBoundingSphere();
    }
    this.jib.position.set(MAST.x, n2(jibY), MAST.z);
    this.jib.rotation.y = Math.atan2(pivot[0] - MAST.x, pivot[2] - MAST.z);
    this.trolley.position.set(pivot[0], pivot[1] + 0.2, pivot[2]);
    const hookY = blockPos ? blockPos[1] + BLOCK.height / 2 : pivot[1] - 0.6;
    const hx = blockPos ? blockPos[0] : pivot[0];
    const hz = blockPos ? blockPos[2] : pivot[2];
    const dx = hx - pivot[0];
    const dy = hookY - pivot[1];
    const dz = hz - pivot[2];
    const len = Math.hypot(dx, dy, dz);
    this.rope.position.set(pivot[0], pivot[1], pivot[2]);
    this.rope.scale.set(1, len, 1);
    this.rope.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(dx, dy, dz).normalize());
    this.hook.position.set(hx, hookY + 0.025, hz);
    if (this.hanging) {
      this.hanging.visible = Boolean(blockPos);
      if (blockPos) this.hanging.position.set(blockPos[0], blockPos[1], blockPos[2]);
    }
  }

  setMarker(pred) {
    if (!pred) {
      this.marker.visible = false;
      return;
    }
    const [x, topY, z, margin] = pred;
    this.marker.visible = true;
    this.marker.position.set(x, topY + 0.012, z);
    const c = margin > 0.25 ? 0x2e7d63 : margin > 0.08 ? 0xc79a2c : 0xc85a5a;
    for (const m of this.markerParts) m.color.setHex(c);
  }

  // ── effects / camera ───────────────────────────────────────────────────────

  burst(pos, color, count = 18, power = 1) {
    const geo = new THREE.BufferGeometry();
    const n = count;
    const p = new Float32Array(n * 3);
    const v = [];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = BLOCK.width * 0.55;
      p[i * 3] = pos[0] + Math.cos(a) * r;
      p[i * 3 + 1] = pos[1];
      p[i * 3 + 2] = pos[2] + Math.sin(a) * r;
      v.push([Math.cos(a) * (0.6 + Math.random()) * power, (0.4 + Math.random()) * power, Math.sin(a) * (0.6 + Math.random()) * power]);
    }
    geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
    const mat = new THREE.PointsMaterial({ color, size: 0.07, transparent: true, opacity: 0.9, depthWrite: false });
    const pts = new THREE.Points(geo, mat);
    this.root.add(pts);
    this.particles.push({ pts, v, life: 0.9, age: 0 });
  }

  shake(amount) {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
  }

  /** Camera target in the active plot's frame. */
  focus(x, y, z, radius = null) {
    this.targetGoal.set(x, y, z);
    this.root.updateMatrixWorld();
    this.root.localToWorld(this.targetGoal);
    if (radius !== null) this.radiusGoal = radius;
  }

  /** Camera target in world coordinates (city overview). */
  focusWorld(x, y, z, radius = null) {
    this.targetGoal.set(x, y, z);
    if (radius !== null) this.radiusGoal = radius;
  }

  /** +1 if a wind along local (x, z) blows to the right of the screen, -1 if to the left. */
  windScreenSign(wx, wz) {
    const v = new THREE.Vector3(wx, 0, wz).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.root.rotation.y);
    const right = new THREE.Vector3(Math.cos(this.azimuth), 0, -Math.sin(this.azimuth));
    return v.dot(right) >= 0 ? 1 : -1;
  }


  orbit(delta) {
    this.azimuth += delta;
    if (this.azimuthGoal !== undefined) this.azimuthGoal += delta;
  }

  zoom(factor) {
    this.radiusGoal = Math.max(5, Math.min(40, this.radiusGoal * factor));
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the tower in frame on narrow (portrait) screens
    this.camera.fov = w / h < 0.8 ? 58 : 42;
    this.camera.updateProjectionMatrix();
  }

  render(dt) {
    const k = 1 - Math.exp(-dt * 3.2);
    this.target.lerp(this.targetGoal, k);
    if (this.azimuthGoal !== undefined) {
      let d = this.azimuthGoal - this.azimuth;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.azimuth += d * (1 - Math.exp(-dt * 2.2));
      if (Math.abs(d) < 0.002) this.azimuthGoal = undefined;
    }
    this.radius += (this.radiusGoal - this.radius) * k;
    const t = this.target;
    const cosE = Math.cos(this.elevation);
    this.camera.position.set(
      t.x + Math.sin(this.azimuth) * cosE * this.radius,
      t.y + Math.sin(this.elevation) * this.radius,
      t.z + Math.cos(this.azimuth) * cosE * this.radius,
    );
    if (this.shakeAmt > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeAmt;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeAmt;
      this.shakeAmt *= Math.exp(-dt * 6);
    }
    this.camera.lookAt(t);

    this.sun.position.set(t.x + 5, t.y + 9, t.z + 4);
    this.sun.target.position.copy(t);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const P = this.particles[i];
      P.age += dt;
      const arr = P.pts.geometry.attributes.position.array;
      for (let j = 0; j < P.v.length; j++) {
        P.v[j][1] -= 2.5 * dt;
        arr[j * 3] += P.v[j][0] * dt;
        arr[j * 3 + 1] += P.v[j][1] * dt;
        arr[j * 3 + 2] += P.v[j][2] * dt;
      }
      P.pts.geometry.attributes.position.needsUpdate = true;
      P.pts.material.opacity = Math.max(0, 0.9 * (1 - P.age / P.life));
      if (P.age >= P.life) {
        this.root.remove(P.pts);
        P.pts.geometry.dispose();
        P.pts.material.dispose();
        this.particles.splice(i, 1);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}

function n2(v) {
  return Math.round(v * 1000) / 1000;
}
