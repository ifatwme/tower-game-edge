# Final Build & Cloud Deployment Guide

This guide explains how to build the final distribution packages into `dist/`, verify cryptographic checksums, and upload/deploy **Pastel Skyline** to your chosen cloud provider or self-hosted server.

---

## 1. Generate the Final Build (`dist/`)

Run from the repository root:

```bash
make build
# or directly:
python3 scripts/build.py
```

Verify all archive checksums:

```bash
cd dist && sha256sum -c SHA256SUMS.txt
```

`scripts/build.py` outputs three upload-ready packages plus `dist/build-manifest.json` and `dist/SHA256SUMS.txt`:

| Target | Archive | Contents | Best Cloud Targets |
|---|---|---|---|
| **Self-Hosted Edge** | `dist/pastel-skyline-self-hosted.tar.gz` | `server/`, `web/`, `shared/`, `Dockerfile`, `docker-compose.yml`, `deploy/caddy/Caddyfile`, `.env.example` | Your own Linux server, VPS, Docker, Fly.io, Railway, Render |
| **Cloudflare Workers** | `dist/pastel-skyline-cloudflare-worker.zip` | `worker.js`, `wrangler.toml`, `public/` (includes `web/` + `shared/constants.json`) | Cloudflare Workers (global edge PoPs) |
| **Static CDN** | `dist/pastel-skyline-static-cdn.zip` | `web/`, `shared/constants.json`, `_headers` | Cloudflare Pages, Netlify, Vercel Static, S3 + CloudFront, GitHub Pages |

> **Note:** In Static CDN mode (without `/api/*` backend), gameplay runs offline/client-side seamlessly while Edge Telemetry gracefully shows `Offline / Local Canvas`. Use Self-Hosted Edge or Cloudflare Workers for live `/api/challenge/daily` and `/api/verify-run` HMAC verification.

---

## 2. Deploy Target A: Self-Hosted Server (Linux + Caddy HTTPS)

1. Upload `dist/pastel-skyline-self-hosted.tar.gz` to your server and extract:
   ```bash
   tar -xzf pastel-skyline-self-hosted.tar.gz
   cd pastel-skyline-self-hosted
   ```
2. Configure environment variables (see `.env.example`):
   ```bash
   export HOST=127.0.0.1
   export PORT=8787
   export EDGE_NODE_ID=my-vps-01
   export EDGE_REGION=eu-central
   export EDGE_HMAC_SECRET="$(openssl rand -hex 32)"
   python3 -m server.edge_server
   ```
3. Place `deploy/caddy/Caddyfile` (updating `tower.example.com` to your domain) in Caddy to enable automatic TLS, HTTP/3, and `zstd`/`gzip` edge compression.

---

## 3. Deploy Target B: Docker / Container Clouds (Fly.io, Railway, Render)

From the extracted `pastel-skyline-self-hosted/` directory (or repository root):

```bash
EDGE_HMAC_SECRET="$(openssl rand -hex 32)" docker compose up -d --build
```

The included `Dockerfile` uses `python:3.12-slim`, runs as a non-root `edge` user, mounts read-only compatible state, and exposes an automatic `HEALTHCHECK` against `GET /api/health` on port `8787`.

---

## 4. Deploy Target C: Cloudflare Workers (Global Edge)

1. Unzip `dist/pastel-skyline-cloudflare-worker.zip` (or upload via Wrangler):
   ```bash
   unzip dist/pastel-skyline-cloudflare-worker.zip -d cf-release
   cd cf-release/pastel-skyline-cloudflare-worker
   ```
2. Set your production HMAC secret and deploy:
   ```bash
   npx wrangler secret put EDGE_HMAC_SECRET
   npx wrangler deploy
   ```
   `wrangler.toml` already binds `directory = "./public"` to `ASSETS`, serving both `web/` files and `/shared/constants.json` alongside `/api/*` routes on Cloudflare's global edge network.

---

## 5. Deploy Target D: Static CDN Upload

Unzip `dist/pastel-skyline-static-cdn.zip` and upload the contents of `pastel-skyline-static-cdn/` directly via your CDN's web uploader or CLI (e.g., `wrangler pages deploy`, Netlify Drop, or `aws s3 sync`). The included `_headers` file configures `Cache-Control` and strict CSP headers automatically on supported platforms.
