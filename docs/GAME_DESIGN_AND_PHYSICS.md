# Game Design & Physics Specification

This document specifies the exact mathematical, physical, and visual design of **Pastel Skyline**. All numerical constants live in [shared/constants.json](../shared/constants.json) and are enforced across `server/game_physics.py`, `web/js/physics.js`, and `deploy/cloudflare/worker.js`.

---

## 1. World Coordinate System & Architectural Units

- **Y-up right-handed space:**
  - `x`: Horizontal East-West axis (sliding axis on odd floors: `floor_index % 2 == 1`).
  - `z`: Horizontal North-South axis (sliding axis on even floors: `floor_index % 2 == 0`).
  - `y`: Vertical elevation above the city plinth (`y = 0` is ground level; floor `0` foundation spans `y ∈ [0, 0.72]`).
- **Standard Dimensions:**
  - `INITIAL_SIZE = 4.0` (4.0 × 4.0 square floor footprint)
  - `FLOOR_HEIGHT = 0.72`
  - `SLIDE_BOUND = 5.6` (rail travel limit on either side of the tower center)
  - City Block tower plaza centers: `(0, 0)`, `(-6.2, -1.4)`, `(6.2, 1.4)` with target heights `[8, 12, 16]` floors.

---

## 2. Orthonormal 3D Camera Projection & Painter's Sort

`web/js/renderer3d.js` projects 3D world coordinates `(wx, wy, wz)` using an orthonormal camera basis `(R, U, V)` parameterized by orbit `yaw` around Y and fixed elevation `pitch = 0.48 rad`:

1. Relative displacement from camera target: `(dx, dy, dz) = (wx - camX, wy - camY, wz - camZ)`.
2. Rotate by `yaw` around Y, then `pitch` around X:
   - `cx = dx * cos(yaw) - dz * sin(yaw)`
   - `rzTmp = dx * sin(yaw) + dz * cos(yaw)`
   - `cyScreen = dy * cos(pitch) - rzTmp * sin(pitch)`
   - `depth = -(rzTmp * cos(pitch) + dy * sin(pitch))` (strictly positive for farther geometry)
3. Perspective foreshortening:
   - `persp = 1.0 / max(0.25, 1.0 + depth * 0.014)`
   - `screenX = width * 0.5 + cx * baseScale * persp`
   - `screenY = height * 0.54 - cyScreen * baseScale * persp`
4. **Backface Culling:** Vector from world point toward camera is `toCam = (sin(yaw)*cos(pitch), sin(pitch), cos(yaw)*cos(pitch))`. A face with rotated outward normal `rn` is drawn if `dot(rn, toCam) > -0.02` (or `isTop`).
5. **Painter's Algorithm:** All tower slabs, the active moving slab, and tumbling debris are sorted back-to-front by `depth` descending, breaking near-ties (`|Δdepth| <= 0.35`) by `elevation` ascending.

---

## 3. Deterministic PRNG & Per-Floor Specification

Both Python (`server/game_physics.py`) and JavaScript (`web/js/prng.js`) implement 32-bit **Mulberry32** with exact `0xFFFFFFFF` / `Math.imul` wrap-around:

```text
floor_seed = (seed ^ imul(floor_index + 1, 0x9E3779B1) ^ imul(tower_index + 1, 0x85EBCA6B)) >>> 0
```

Deriving a dedicated RNG per `(seed, floor_index, tower_index)` guarantees order-independence across client and edge verification. Each floor draws `(r_type, r_wind, r_color)`:

| Block Type | Trigger Rule | Kinematics & Scoring |
|---|---|---|
| **Standard** | Default | Base `100` pts, `1.0×` speed |
| **Sky Terrace** | `floor_index % 5 == 0` | Base `150` pts, `1.0×` speed, rooftop planters |
| **Cantilever Truss** | `floor_index >= 4` and `r_type < 0.16` | Base `100` pts (`+40` if held), `1.04×` speed, steel truss bracing |
| **Glass Atrium** | `floor_index >= 3` and `0.16 <= r_type < 0.34` | `2×` score multiplier, `1.12×` speed, translucent glass sheen |

Base slide speed increases linearly up to a hard cap:

```text
base_speed = min(MAX_SLIDE_SPEED, BASE_SLIDE_SPEED + floor_index * SPEED_PER_FLOOR) * speed_mult
```

where `BASE_SLIDE_SPEED = 2.7`, `SPEED_PER_FLOOR = 0.09`, and `MAX_SLIDE_SPEED = 6.4`.

---

## 4. Collision, AABB Slicing & Structural Statics

Given `prev_slab` and `moving_slab` along active `axis ∈ {"x", "z"}`:

- `delta = curr_center - prev_center`
- `overlap_min = max(curr_min, prev_min)`
- `overlap_max = min(curr_max, prev_max)`
- `overlap_size = overlap_max - overlap_min`

Evaluation follows four ordered physical branches:

1. **Perfect Snap (`|delta| <= 0.16`):**
   - Snaps center to `prev_center` with zero material loss.
   - `combo += 1`; points = `(base_points + 50 * combo) * score_mult`.
   - If `combo >= 3` and `curr_size < INITIAL_SIZE`, expands active dimension by `+0.24` capped at `4.0`.
2. **Cantilever Statics (`block_type == "cantilever"` and `prev_min <= curr_center <= prev_max` and `overlap_size >= 0.35`):**
   - Because the slab's center of mass falls inside the supporting floor interval `[prev_min, prev_max]`, static equilibrium holds and the entire overhang stays locked intact (`+40` structural bonus).
3. **Structural Failure (`overlap_size < 0.35`):**
   - Remaining footprint is below `MIN_FOOTPRINT = 0.35`; the entire slab detaches as falling debris with outward velocity and torque proportional to `delta`. Run ends.
4. **Planar Slice (`overlap_size >= 0.35`):**
   - `kept_size = overlap_size`, `kept_center = (overlap_min + overlap_max) / 2`.
   - `cut_size = curr_size - kept_size` (exact volume conservation: `kept_size + cut_size == curr_size`).
   - Overhanging piece spawns at `cut_center` on the `sign = ±1` side with outward velocity `sign * (1.2 + 2.4 * overhang_ratio)` and angular velocity `sign * (1.8 + 4.2 * overhang_ratio)` around the perpendicular horizontal axis (`rot_axis = "z"` for X-axis slices, `"x"` for Z-axis slices), tilting cleanly away from the tower without interpenetrating.

---

## 5. Falling Debris Kinematics & Altitude Wind

### Debris Rigid-Body Step (`FIXED_DT = 1/60 s`)
- Vertical acceleration: `vy -= 24.0 * dt`, `y += vy * dt`.
- Horizontal & angular integration: `x += vx * dt`, `z += vz * dt`, `angle += angular_vel * dt`.
- Ground impact (`y <= 0`): clamps `y = 0`, reverses vertical velocity with `DEBRIS_RESTITUTION = 0.25`, damps horizontal velocity by `0.72×` and angular velocity by `0.68×`, and settles below `|vy| < 0.45`.

### Altitude Crosswind (`floor_index >= 8`)
- `altitude_factor = min(1.0, (floor_index - 7) / 14.0)`
- `wind_bias = clamp((r_wind * 2 - 1) * 0.85 * altitude_factor, -0.85, 0.85)`
- Adds horizontal drift to slider velocity and renders animated pastel wind ribbons in the sky.

---

## 6. Visual Theme Tokens

| Role | Hex | Usage |
|---|---|---|
| Backdrop | `#ECEEF0` | Neutral light-gray viewport & distant skyline haze |
| Plinth | `#E1E4E9` | City-block base platform |
| Grid Lines | `#D3D8DF` | Subtle 2-unit architectural blueprint grid |
| Primary Ink | `#2F3540` | Crisp HUD typography, keycaps, subtle edge outlines |
| Muted Slate | `#6B7482` | Secondary labels and telemetry metadata |
| Pastels | `#F3B3B3`, `#F5C7A3`, `#F6E2A5`, `#AEE0C7`, `#A5D4EC`, `#B4C3EE`, `#D1B8EC`, `#EEBBD4` | Floor slabs, plaza trees, impact particles |
