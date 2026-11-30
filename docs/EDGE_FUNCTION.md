# Edge-function build

Besides the Node.js edge node (one long-running process, a WebSocket per player), the game ships as a
**single JavaScript file for edge-function platforms** — runtimes that execute a service-worker script
(`addEventListener("fetch", …)`) at the location nearest to each visitor and keep nothing running between
requests.

```
dist-edge/pastel-skyline-edge.js   ≈ 4.9 MB (≈ 1.8 MB gzipped)
  ├─ game client (three.js renderer, HTML, CSS)       ≈ 0.6 MB
  ├─ Rapier physics engine, WebAssembly embedded       ≈ 4.3 MB
  └─ stateless game server (rules, statics, tokens)
```

## How a game runs without a server process

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as Edge function (nearest location)
  participant O as Origin (names + records)
  B->>F: GET /  (client served from the bundle)
  B->>F: POST /api/edge/start
  F->>O: GET /api/me (signed)  — no guest play
  F-->>B: world + first crane + signed game token
  Note over B: crane swing is computed locally (pure function of the edge tick)
  B->>F: POST /api/edge/drop {token, tick seen}
  Note over F: verify token, resume Rapier world bit-for-bit,<br/>release at the tick the player saw (≤ 500 ms rewind),<br/>simulate until the next crane hangs
  F-->>B: motion (snapshots + events) + next token
  F--)O: drop report (signed, after the response)
  B->>F: … last drop
  F->>O: finished run (signed) → recorded, rank
  F-->>B: final motion + rank + leaderboard
```

* **The game state travels with the player.** After every drop the function returns a token with the
  complete game: rules state as JSON plus a binary snapshot of the Rapier world (velocities, contacts,
  sleep states). It is gzip-compressed and HMAC-signed; a 12-floor tower is about 5 KB. Resuming from a
  token is bit-for-bit identical to never stopping (tested).
* **One request per drop.** The function simulates the whole drop — flight, impact, settling, statics,
  any collapse — typically 70–120 physics steps, and returns it as 30 frames per second of motion stamped
  with edge ticks. The browser plays it back on the same timeline as the WebSocket build.
* **Time is the edge's.** Each token anchors the game's tick to the function's wall clock, so a release is
  applied at the tick the player saw, at most 500 ms in the past — the same lag compensation as the
  WebSocket build. The fall from the crane lasts longer than that window.
* **Records stay on the origin** (the Node.js server of this repo): the function forwards name claims,
  `/api/me` and the leaderboards to it, and submits each finished run itself, signed with a shared
  secret. The browser never holds a result it could submit.
* **Replays are refused.** A token cannot be forged or edited, but an old one could be sent again to
  retry a drop. The function reports every drop number to the origin; a run in which any drop number
  appears twice is not recorded.

## Build

```bash
npm ci
ORIGIN_URL=https://<records-server> \
EDGE_SECRET=<same value as the server's EDGE_SHARED_SECRET> \
npm run build:edge          # → dist-edge/pastel-skyline-edge.js
```

| Variable | Meaning |
|---|---|
| `ORIGIN_URL` | Public URL of the Node.js server that keeps names and records |
| `EDGE_SECRET` | ≥ 32 random characters; signs game tokens and the reports to the origin |
| `EDGE_NODE_ID` | Label shown in the game (default `edge-function`) |
| `OUT` | Output path (default `dist-edge/pastel-skyline-edge.js`) |

The bundle contains the secret, so `dist-edge/` is git-ignored; treat the file like a credential and
rotate the secret (both sides) if it leaks.

On the origin server, set the same value as `EDGE_SHARED_SECRET` (see [DEPLOYMENT.md](DEPLOYMENT.md)).
Without it the origin rejects every report from the function (`403`).

## Preview locally, then deploy

```bash
EDGE_SHARED_SECRET=<secret> PORT=8787 npm start        # origin (records)
npm run edge:local -- dist-edge/pastel-skyline-edge.js 8788   # the bundle, in a Web-API-only sandbox
# open http://127.0.0.1:8788
```

`scripts/edge-local.mjs` runs the file with only the globals an edge runtime offers (`fetch`, `Request`,
`Response`, `crypto.subtle`, `CompressionStream`, `WebAssembly`, …) — no `process`, `require` or `Buffer` —
so anything Node-specific would fail here first.

Upload the single file with the provider's CLI, for example:

```bash
provider-cli ec deploy -f dist-edge/pastel-skyline-edge.js pastel-skyline
```

## Runtime requirements

| Needs | Why | If the platform lacks it |
|---|---|---|
| `WebAssembly.instantiate` from bytes | the physics engine is embedded as WebAssembly | the function fails with an "edge function error" on the first game; some platforms only allow WebAssembly uploaded as a separate module |
| ~40 ms CPU per drop request (first request in a fresh instance ≈ 250 ms, engine compile) | the drop is simulated in full | requests are cut off on plans with a ~10 ms CPU limit |
| Script size ≈ 4.9 MB (1.8 MB gzipped) | engine + client in one file | split the client to static hosting (not needed so far) |
| Outbound `fetch` to the origin | names and records | the game cannot start (`503 records server unreachable`) |
| `CompressionStream` (optional) | smaller tokens | tokens are sent uncompressed (≈ 3–4× larger) |

Measured on the development server: 70–120 physics steps per drop, 0.25–0.45 ms per step, 5–13 KB
response per drop.

## Tests

`tests/edge-core.test.js` covers resumption, determinism, token tampering/expiry and the rewind limit;
`tests/edge-worker.test.js` builds the real bundle, runs it in the sandbox against a real origin and plays
complete games through HTTP, including a replay attempt and forged reports.
