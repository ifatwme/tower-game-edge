# Testing

```bash
npm test        # node:test, ~10 s
npm run e2e     # Playwright, headless Chromium with SwiftShader WebGL
```

## Unit and integration (`tests/`)

| Suite | Covers |
|---|---|
| `kinematics.test.js` | PRNG determinism; difficulty grows with height; floor colours; crane velocity = derivative of position; pendulum period `2π√(L/g)`; **client ballistic integrator equals the Rapier engine** (0.1 mm); landing prediction; scoring |
| `statics.test.js` | stability margin; lean in x and z; mass-weighted centre of mass; floors without contact |
| `session.test.js` | deterministic world hash for a seed and inputs; a careful player builds 20 floors; a constant lean collapses through statics; misses cost blocks and become rubble (also when resting on rubble at tower height); three misses end the run; lag-compensation rewind applied, bounded, clamped, and ignored when off; one release per floor; snapshot contents and assist prediction; assist halves scores; daily mode target |
| `records.test.js` | name rules (length, characters, reserved and blocked words, non-Latin letters); uniqueness across case and look-alikes; token hashing; best run per player; per-mode boards; unranked runs; forget / rename / remove |
| `server.test.js` | static serving with ETag/304/gzip and CSP, sources not served; health and stats; no WebSocket without a name; cookie flags; cross-site claims refused; a full game over WebSocket (snapshots, release at the client tick, placement, ping, stats); simulated network distance; daily seed shared; registration rate limit |
| `edge-core.test.js` | edge-function core: bit-for-bit resumption from tokens, determinism, tampered/expired tokens, rewind limit, token size |
| `edge-worker.test.js` | builds the real single-file bundle, runs it in a Web-API-only sandbox against a real origin, plays complete games over HTTP, replay and forgery attempts |

`tests/helpers/bot.js` plays sessions headlessly: it searches the next swing for the release tick whose
predicted landing is closest to an aim point, and can aim off-centre to build leaning towers.

## End to end (`e2e/`)

Playwright starts the edge node and drives the real client in Chromium:

- a name is required before playing (and short names are rejected);
- careful releases place floors, the score rises, telemetry (round trip, edge step) is shown, no page
  errors;
- a run that ends in a collapse is saved under the player's name and appears on the all-time board.

## CI

`.github/workflows/ci.yml` has three jobs: unit/integration tests and the bundle build on Node 22; the
end-to-end suite inside the official Playwright container (browsers and system libraries pinned to the
`@playwright/test` version, nothing installed on the runner); and a Docker image build with a container
smoke test.
