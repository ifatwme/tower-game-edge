# Changelog

All notable changes to **Pastel Skyline** are documented in this file.

## [1.0.0] - 2026-11-27

### Added
- **Stateless Physics & Verification Engine (`server/game_physics.py`, `shared/constants.json`):**
  - 32-bit deterministic Mulberry32 PRNG synchronized bit-for-bit across Python and JavaScript.
  - Exact 3D AABB slicing with volume conservation, Perfect Snap + `3×` combo footprint recovery, Cantilever Truss center-of-mass statics, Sky Terraces, Glass Atriums (`2×`), and altitude crosswinds.
  - Rigid-body falling debris simulation under gravity (`24 u/s²`) with ground bounce restitution (`0.25`).
  - Deterministic UTC Daily Challenge derivation and full run replay verifier (`verify_run`).
- **Self-Hosted Stateless Edge Server (`server/edge_server.py`):**
  - Thread-safe in-memory `AssetCache` with SHA-256 `ETag`, `304 Not Modified`, negotiated `gzip`, `X-Edge-Cache`, `Server-Timing`, and strict CSP headers.
  - Endpoints: `/api/health`, `/api/edge/info`, `/api/challenge/daily`, `/api/verify-run` (HMAC-SHA256 sealed), `OPTIONS` preflight, and percent-decoded traversal protection.
- **3D Pastel Frontend (`web/`):**
  - Neutral light-gray (`#ECEEF0`) architectural plinth stage with orthonormal 3D camera projection, `Q`/`E` orbit, dynamic painter's-algorithm depth sorting, pastel daylight shading, procedural Web Audio marimba synth, Edge Telemetry drawer, and full in-game Keyboard & Physics Manual (`H`).
- **Cloud Release Build Pipeline & CI (`scripts/build.py`, `.github/workflows/ci.yml`):**
  - Generates checksum-verified `dist/` archives for Self-Hosted Edge (`tar.gz`), Cloudflare Workers (`zip`), and Static CDN (`zip`), plus full test coverage and documentation.
