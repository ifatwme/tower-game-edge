# Pastel Skyline — Stateless 3D City-Block Edge Game

A stateless, single-player 3D pastel city-block stacking game built with zero external runtime dependencies. Designed to run locally on your own self-hosted edge server first and deploy cleanly to cloud edge providers such as Cloudflare Workers.

## Features
- **Neutral Light-Gray & Pastel Aesthetic:** Matte `#ECEEF0` background, architectural plinth grid, 3-face directional pastel shading, recessed facade windows, and miniature plaza trees.
- **3 Game Modes:**
  1. **Skyscraper:** Endless single-tower precision climb.
  2. **City Block:** Build a 3-tower district (`8`, `12`, `16` floors) on one landscaped plaza.
  3. **Daily Edge:** Deterministic 20-floor daily challenge seeded statelessly by UTC date.
- **Physical Interactions & Block Types:**
  - **Planar AABB Slicing & Gravity:** Overhanging sections shear cleanly with conserved volume and tumble under `24 u/s²` gravity with ground bounce.
  - **Perfect Snap & Combo Recovery:** Aligning within `±0.16` locks seamlessly; 3× Perfect combos expand narrow slabs back toward full width.
  - **Cantilever Truss:** Holds overhang intact as long as the slab's center of mass sits over the supporting floor.
  - **Sky Terrace (every 5th floor):** Rooftop greenery and `+150` base score.
  - **Glass Atrium:** Translucent pastel floor with `2×` score multiplier.
  - **Altitude Crosswind (floor 8+):** Deterministic wind drift affecting slide velocity.
- **Self-Hosted Stateless Edge Server:** Built-in in-memory `ETag` + `gzip` cache, `304 Not Modified`, `Server-Timing`, `X-Edge-Cache`, and HMAC-SHA256 replay verification (`POST /api/verify-run`).

## Quickstart (Self-Hosted Local Edge Server)

```bash
python3 -m server.edge_server
```
Then open **http://127.0.0.1:8787** in your browser.

Custom node identity or port:
```bash
HOST=0.0.0.0 PORT=8787 EDGE_NODE_ID=my-server-01 EDGE_REGION=home-lan python3 -m server.edge_server
```

## Keyboard Controls (Also Built Into In-Game `H` Guide)

| Key | Action |
|---|---|
| `Space` / `Enter` | Start game / Drop current 3D floor |
| `A` / `D` or `←` / `→` | Stabilizer Air-Nudge (3 charges; +1 every 3× Perfect) |
| `Shift` (hold) | Focus Slow-Mo (45% slide speed while energy lasts) |
| `Q` / `E` | Orbit 3D camera around the city block |
| `1` / `2` / `3` | Select Skyscraper / City Block / Daily Edge mode |
| `P` | Pause / Resume |
| `R` | Restart run |
| `H` / `?` | Open written Keyboard & Physics Guide |
| `M` | Toggle procedural Web Audio synth |
| `Esc` | Close modal or pause |

## Running the Test Suite

```bash
python3 -m unittest discover -s tests -v
```

## Architecture & Cloud Edge Deployment
See [docs/EDGE_ARCHITECTURE.md](docs/EDGE_ARCHITECTURE.md) for details on the stateless edge architecture, Docker setup, Caddy reverse proxy, and Cloudflare Workers deployment (`deploy/cloudflare/`).
