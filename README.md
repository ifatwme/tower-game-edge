# Pastel Skyline — Stateless 3D Edge City-Block Game

**Pastel Skyline** is a stateless, single-player 3D city-block stacking game built with zero external runtime dependencies. It runs natively on your own self-hosted edge server first and packages cleanly into upload-ready bundles for Cloudflare Workers, Docker hosts, and static CDNs.

---

## Documentation Index

| Document | Audience | Contents |
|---|---|---|
| [Player Guide](docs/PLAYER_GUIDE.md) | Players | Keyboard controls, HUD tour, block types, Focus & Air-Nudge tactics |
| [Game Design & Physics](docs/GAME_DESIGN_AND_PHYSICS.md) | Developers | 3D projection math, AABB slicing, cantilever statics, debris kinematics, theme palette |
| [Edge Architecture](docs/EDGE_ARCHITECTURE.md) | Systems / Edge Engineers | Stateless edge boundary, caching (`ETag`/`304`/`gzip`), HMAC-SHA256 replay verification |
| [Deployment & Build Guide](docs/DEPLOYMENT_AND_BUILD.md) | DevOps / Cloud Upload | Running `scripts/build.py`, verifying `SHA256SUMS.txt`, deploying `dist/` bundles |
| [Testing Guide](docs/TESTING.md) | QA / Contributors | Test matrix, physics fuzzing, concurrency load tests, CI workflow |
| [Changelog](CHANGELOG.md) | All | Version history and release notes |

---

## Key Features

- **Neutral Light-Gray & Pastel Aesthetic:** Matte `#ECEEF0` architectural canvas, `#E1E4E9` plinth with blueprint grid, 3-face directional pastel shading, recessed facade windows, and miniature plaza trees.
- **3 Game Modes:**
  1. **Skyscraper (`1`):** Endless single-tower precision climb.
  2. **City Block (`2`):** 3-tower district development (`8`, `12`, `16` floors) on one landscaped plaza.
  3. **Daily Edge (`3`):** Deterministic 20-floor daily challenge seeded statelessly from the UTC date.
- **Physical Mechanics & Architectural Block Types:**
  - **Planar AABB Slicing & Gravity:** Overhanging sections shear cleanly with exact volume conservation (`kept + cut == orig`) and tumble under `24.0 u/s²` gravity with ground bounce (`0.25` restitution).
  - **Perfect Snap & Combo Recovery:** Aligning within `±0.16` snaps without cutting; a `3×` Perfect combo expands narrowed slabs by `+0.24` (capped at `4.0`).
  - **Cantilever Truss:** Reinforced floor that holds overhanging geometry intact whenever the slab's center of mass sits within the supporting floor interval.
  - **Sky Terrace (every 5th floor):** Rooftop greenery and `+150` base points.
  - **Glass Atrium:** Translucent pastel floor yielding `2×` points at `1.12×` slide speed.
  - **Altitude Crosswind (floor 8+):** Deterministic crosswind drift bounded to `±0.85`.
- **Stateless Self-Hosted & Cloud Edge Parity:** Shared `shared/constants.json` drives both the browser 60 Hz simulation (`web/js/physics.js`) and server replay verification (`server/game_physics.py` / `deploy/cloudflare/worker.js`).

---

## Quickstart (Local Self-Hosted Edge Server)

Requires **Python 3.10+** (zero third-party packages):

```bash
python3 -m server.edge_server
```

Open **http://127.0.0.1:8787** in any modern browser.

Custom node identity, port, or secret:

```bash
HOST=0.0.0.0 PORT=8787 EDGE_NODE_ID=home-edge-01 EDGE_REGION=local-lan EDGE_HMAC_SECRET=your-secret python3 -m server.edge_server
```

---

## Keyboard Controls Summary

| Key | Action |
|---|---|
| `Space` / `Enter` | Start game / Drop current 3D floor (left click also drops) |
| `A` / `D` or `←` / `→` | Stabilizer Air-Nudge (`0.22` units, 3 charges; `+1` every `3×` Perfect) |
| `Shift` (hold) | Focus Slow-Mo (`45%` slide speed while Focus energy lasts) |
| `Q` / `E` | Orbit 3D camera around the city block (`±45°`) |
| `1` / `2` / `3` | Select Skyscraper / City Block / Daily Edge mode |
| `P` | Pause / Resume |
| `R` | Restart current run |
| `H` / `?` | Open in-game written Keyboard & Physics Guide |
| `M` | Mute / Unmute procedural Web Audio synth |
| `Esc` | Close modal/drawer or toggle pause |

---

## Testing & Final Cloud Build

Run the complete automated test suite:

```bash
make test
# or: python3 -m unittest discover -s tests -v
```

Generate the upload-ready cloud bundles in `dist/`:

```bash
make build
# or: python3 scripts/build.py
```

`dist/` produces three self-contained, checksum-verified packages:
- `dist/pastel-skyline-self-hosted.tar.gz` — Python edge server, `Dockerfile`, `docker-compose.yml`, and Caddy config
- `dist/pastel-skyline-cloudflare-worker.zip` — Cloudflare Worker + `wrangler.toml` + `public/` assets
- `dist/pastel-skyline-static-cdn.zip` — Static SPA + `shared/constants.json` + `_headers`

See [Deployment & Build Guide](docs/DEPLOYMENT_AND_BUILD.md) for step-by-step cloud upload commands.

---

## License

Released under the [MIT License](LICENSE).
