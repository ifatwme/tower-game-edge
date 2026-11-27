# Edge Computing Architecture — Pastel Skyline

## 1. Why Stateless Edge + Client Loop?

Real-time 60 FPS input and rendering cannot tolerate network round trips; even 25 ms of input lag degrades timing games. **Pastel Skyline** enforces a clean separation of responsibilities:

| Layer | Responsibility | Statefulness |
|---|---|---|
| **Browser Client (`web/`)** | 60 Hz simulation (`FIXED_DT`), HiDPI 3D Canvas rendering, procedural Web Audio, keyboard/mouse input | Local in-memory run only |
| **Edge Runtime (`server/` or `deploy/cloudflare/`)** | Cached static asset delivery (`ETag`, `304`, `gzip`), deterministic Daily Challenge seeds, replay verification + HMAC-SHA256 signing | **100% Stateless** (zero sessions, zero DB required) |

Because the edge layer holds no per-player session state, **any** edge node (your local server, a Docker replica, a VPS behind Caddy, or a Cloudflare Worker PoP) handles any request identically.

---

## 2. Self-Hosted Edge Primitives (`server/edge_server.py`)

`server/edge_server.py` uses standard-library `ThreadingHTTPServer` to implement real edge behaviors locally without external services:

- **In-Memory `AssetCache`:** Reads static files from `web/` and `shared/constants.json` once, computes a 24-hex SHA-256 strong `ETag`, and pre-compresses a `gzip` buffer (`compresslevel=6`).
- **Cache Telemetry:** Emits `X-Edge-Cache: MISS` on first read and `X-Edge-Cache: HIT` thereafter, tracked in `GET /api/edge/info`.
- **Conditional Validation:** Honors `If-None-Match` on both static assets and `/api/challenge/daily`, returning `304 Not Modified` with zero body bytes.
- **Content Negotiation:** Inspects `Accept-Encoding: gzip` and emits `Vary: Accept-Encoding`.
- **Observability:** Measures request and verification duration via `Server-Timing: edge;dur=..., verify;dur=...` plus `X-Edge-Node` and `X-Edge-Region` headers, surfaced live inside the game's **Edge Telemetry Pill**.
- **Security Headers:** Enforces strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and percent-decoded (`unquote`) path-traversal blocking.

---

## 3. HTTP API Reference

### `GET /api/health`
Returns liveness status, node ID, region, and `"stateless": true`.

### `GET /api/edge/info`
Returns node ID, region, runtime (`python-self-hosted-edge` or `cloudflare-workers`), uptime, `AssetCache` hit/miss counters, and forwarded client geo headers (`X-Forwarded-For`, `CF-IPCountry` / `X-Edge-Country`).

### `GET /api/challenge/daily[?date=YYYY-MM-DD]`
Statelessly derives `{ date, seed, mode: "daily", district_name, wind_profile, target_floors: 20 }` from SHA-256 of `"pastel-skyline-daily:<date>"`. Returns `400` on invalid date format and caches publicly (`Cache-Control: public, max-age=3600, stale-while-revalidate=86400`) with an `ETag`.

### `POST /api/verify-run`
Accepts up to 64 KB JSON:
```json
{
  "seed": 12345,
  "mode": "city_block",
  "claimed_score": 1450,
  "drops": [{ "x": 0.0, "z": 0.0 }, { "x": 0.12, "z": 0.0 }]
}
```
Replays the entire run from scratch using `server/game_physics.py`:
- Rejects non-finite coordinates, out-of-bounds drops (`|coord| > SLIDE_BOUND + 0.5`), or invalid modes/counts (`> 500` drops).
- Compares `server_score` against `claimed_score`.
- Signs canonical JSON `{ claimed_score, floors_placed, max_combo, perfect_count, server_score, verified }` with HMAC-SHA256 using `EDGE_HMAC_SECRET`.
- Any two edge nodes sharing `EDGE_HMAC_SECRET` emit the exact same 64-char hex signature.

---

## 4. Client-Edge Quantization Parity

To eliminate floating-point drift near boundary thresholds (`±0.16` Perfect Epsilon or `0.35` Min Footprint), `web/js/main.js` quantizes `(dropX, dropZ)` to `Number(val.toFixed(6))` **before** calling client-side `evaluateDrop` and records those exact quantized values into `dropsLog`. Both browser and edge server therefore evaluate identical IEEE-754 inputs.

---

## 5. Cloud Portability (`deploy/cloudflare/worker.js`)

`deploy/cloudflare/worker.js` mirrors the exact same Mulberry32 PRNG, floor spec generator, AABB slicer, daily challenge SHA-256 derivation, and canonical HMAC-SHA256 signing using Web Crypto (`crypto.subtle`) and `request.cf` PoP metadata (`cf.colo`, `cf.country`, `cf.city`).
