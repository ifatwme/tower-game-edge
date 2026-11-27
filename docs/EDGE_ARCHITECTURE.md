# Edge Computing Architecture — Pastel Skyline

## Why Stateless Edge + Client Loop?
Real-time 60 FPS input and rendering cannot tolerate network round trips; even 25 ms feels sluggish on precision drops. Instead, **Pastel Skyline** draws a clean boundary:

1. **Browser (Client):** Runs the deterministic 60 Hz simulation (`web/js/physics.js`), procedural audio (`web/js/audio.js`), and 3D pastel Canvas renderer (`web/js/renderer3d.js`).
2. **Edge Node (`server/edge_server.py` or `deploy/cloudflare/worker.js`):** Owns everything *around* gameplay—fast static asset caching, deterministic daily seeds, and zero-session replay verification.

## How Self-Hosted Edge Primitives Work Here

| Edge Concept | Implementation in `server/edge_server.py` |
|---|---|
| **In-Memory Edge Cache** | `AssetCache` pre-compresses assets (`gzip`) and computes SHA-256 `ETag` headers, exposing `X-Edge-Cache: MISS` → `HIT`. |
| **Conditional Revalidation** | `If-None-Match` returns `304 Not Modified` with zero body bytes. |
| **Server Observability** | `Server-Timing: edge;dur=..., verify;dur=...`, `X-Edge-Node`, and `X-Edge-Region` surface directly in the in-game **Edge Telemetry Pill**. |
| **Stateless Determinism** | `GET /api/challenge/daily` derives each UTC date's seed via SHA-256 without a database. |
| **Stateless Anti-Cheat** | `POST /api/verify-run` replays `{ seed, mode, claimed_score, drops }` using shared `shared/constants.json` rules and signs the verdict with HMAC-SHA256. Any replica with the same `EDGE_HMAC_SECRET` produces identical results. |

## Running Locally vs. Cloud Edge Providers

### 1. Local Self-Hosted Edge Node (Zero Dependencies)
```bash
EDGE_NODE_ID=home-edge-01 EDGE_REGION=lan PORT=8787 python3 -m server.edge_server
```
Or via Docker:
```bash
docker compose up --build
```

### 2. Behind Caddy (Production Self-Hosted VPS)
Use `deploy/caddy/Caddyfile` to terminate automatic HTTPS/HTTP3 and add `zstd`/`gzip` in front of `127.0.0.1:8787`.

### 3. Cloudflare Workers (Global Edge)
Deploy `deploy/cloudflare/worker.js` + `deploy/cloudflare/wrangler.toml` with Wrangler:
```bash
cd deploy/cloudflare
wrangler secret put EDGE_HMAC_SECRET
wrangler deploy
```
Note: copy `shared/constants.json` or keep `web/` intact; `wrangler.toml` points `[assets]` to `../../web`. If deploying `web/js/physics.js` to Cloudflare static assets without `/shared/constants.json`, `physics.js` automatically uses its identical embedded `DEFAULT_CONSTANTS` fallback.
