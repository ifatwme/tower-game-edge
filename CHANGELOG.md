# Changelog

## 2.1.0

- **Edge-function build**: `npm run build:edge` produces one self-contained JavaScript file
  (service-worker syntax) with the client, the Rapier engine and a stateless game server. Each drop is
  one request; the complete game, including a binary Rapier world snapshot, travels as a signed token and
  resumes bit-for-bit. Names and records stay on the Node.js server, which accepts signed runs and refuses
  runs in which an earlier state was replayed. See `docs/EDGE_FUNCTION.md`.
- `scripts/edge-local.mjs` runs a built bundle locally in a Web-API-only sandbox.
- Fix: the crane mast disappeared after the first floors (stale bounding sphere, frustum culling).

## 2.0.0

A rebuild around real physics simulated on the edge node.

- **Edge-authoritative physics**: every game is a Rapier rigid-body world on the edge node at 60 Hz,
  streamed to the browser at 30 snapshots per second with interpolation.
- **Crane gameplay**: floors hang from a pendulum crane and are released onto the tower; no slicing.
  They fly ballistically, land, slide and can tip the tower. Difficulty grows with height (shorter rope,
  wider swing, wind, trolley travel).
- **Statics**: a structural check on every placement; a tower whose centre of mass leaves its support
  collapses through the physics engine.
- **Lag compensation** with bounded rewind, client-side flight prediction using the engine's own
  integrator, and a **network-distance switch** (+80 / +240 ms) to feel edge versus distant servers.
- **Live telemetry** for the player and for the node; optional edge-computed landing prediction (assist).
- **Players and records**: a public name is required to play; runs are scored by the edge and kept in
  SQLite; all-time boards per mode.
- **WebGL rendering** with three.js: soft shadows, pastel plaza and city, animated crane.
- Node.js server replaces the Python server; the Cloudflare Worker and static-CDN bundles were removed
  (the game needs a stateful real-time node).
- Tests: unit, integration and Playwright end-to-end; CI with Docker smoke test.

## 1.0.0

- Initial stacking game with client-side simulation and replay verification on the server.
