# Architecture

```
 browser (three.js)                         edge node (Node.js)
 ───────────────────                        ─────────────────────────────────────────────
 input ── release{tick} ───── WebSocket ──▶ Client ──▶ GameSession (one Rapier world per game)
                                                         │  60 Hz fixed-step loop
 interpolation buffer ◀── snapshots 30/s ───────────────┤  rules, scoring, statics
 events at their edge tick ◀── events ──────────────────┘
 HUD telemetry ◀── stats 1/s ◀── NodeStats (node-wide metrics)
                                 Records (SQLite: players, runs)
```

## Edge node (`server/`)

| Module | Responsibility |
|---|---|
| `index.js` | HTTP (static client, JSON API), WebSocket upgrade, fixed-rate tick loop, latency injection |
| `session.js` | One game: Rapier world, crane, release, settle detection, scoring, freezing, collapse |
| `statics.js` | Stability margin of the stack (centre of mass vs. support area at every interface) |
| `records.js` | Player names, cookie tokens (hashed), runs, all-time boards |
| `stats.js` | One-second rolling node metrics |

The tick loop steps every active session once per tick (`1/60 s`), drift-corrected against a monotonic
clock and capped at five catch-up ticks. After each step the session's events are flushed to its client,
and every second tick a snapshot of all moving bodies is sent.

`shared/` holds the constants and the pure kinematics used by both sides (crane pendulum, ballistic
integration, landing prediction, floor specifications, scoring), so the browser can draw the crane and a
released block exactly as the edge simulates them.

## Timeline and interpolation (`web/src/net.js`)

The browser draws the edge world at a **render tick** slightly behind the newest snapshot:

```
renderTick = localTick + offset − buffer
```

- `offset` tracks the edge tick at snapshot arrival (moves forward fast, back slowly, re-aligns on jumps).
- `buffer` is two snapshot intervals plus measured arrival jitter.
- Body poses are interpolated between the two snapshots around the render tick (position lerp,
  normalised quaternion lerp). Bodies that are fixed are not streamed; their pose arrives in events.
- Events (new crane, placement, miss, collapse, ...) carry their edge tick and are applied when the
  render timeline reaches it, so sounds and score pop-ups match the picture.

## Releasing a block

1. The player presses release while seeing the crane at render tick *t*. The client sends
   `{t: "release", tick: t}`.
2. With **lag compensation** on, the client immediately starts drawing the flight from *t* (prediction),
   and the edge applies the release at *t* — bounded to at most 30 ticks (500 ms) in the past and never
   before the crane appeared. The block has been in free fall since *t*, so the edge advances it to
   "now" with the same discrete integrator the physics engine uses (semi-implicit Euler, 4 sub-steps
   per tick, gravity + wind). The shortest fall to the tower top is longer than the maximum rewind, so
   the block cannot have touched anything during the rewound interval.
3. With lag compensation **off**, the release happens at the tick the input arrives. The swing keeps
   going on screen for one round trip plus the buffer: the latency becomes visible as a late release.
4. Until the first snapshot containing the new body reaches the render tick, the client draws it with
   the shared ballistic integrator; afterwards it uses the edge snapshots. Because both use the same
   integrator, the hand-over is seamless (verified by a test against Rapier).

## Network distance

`cfg {net}` selects a profile: `edge` (no extra delay), `regional` (+40 ms each way), `distant`
(+120 ms each way). The edge delays both its inbound handling and its outbound messages for that client,
so the round trip the player measures includes the simulated distance.

## Protocol

Client → edge (JSON text frames, max 1 KiB, rate-limited):

| Message | Meaning |
|---|---|
| `start {mode, assist, net, lagComp}` | new game (`classic` or `daily`) |
| `release {tick}` | release the hanging floor as seen at `tick` |
| `cfg {net, lagComp}` | change network profile / lag compensation |
| `ping {c}` / `pong {s}` | round-trip measurement in both directions |

Edge → client:

| Message | Meaning |
|---|---|
| `welcome` | node, region, player name, tick rate, profiles |
| `init` | full world for a new game (bodies, crane, seed, target) |
| `s {k, b, p?}` | snapshot at tick `k`: `[id, x, y, z, qx, qy, qz, qw]` of moving bodies; `p` = assist prediction |
| `ev {k, e, ...}` | event at tick `k`: `crane`, `release`, `placed`, `miss`, `stability`, `freeze`, `unfreeze`, `statics_fail`, `collapse`, `remove`, `over` |
| `ranked` | saved result: rank, best, all-time board |
| `stats` | node metrics and the player's measured round trip, once per second |
| `bye {reason}` | the edge is about to close the connection (e.g. inactivity) |

HTTP API: `GET /api/health`, `GET /api/stats`, `GET /api/leaderboard?mode=`, `GET /api/me`,
`POST /api/player {name}`, `POST /api/me/forget`.

## Players and records

A player claims a unique public name (3–16 characters; case, separators and look-alike digits are folded
when comparing). The edge returns a random 256-bit token in an `HttpOnly; SameSite=Strict` cookie and
stores only its SHA-256. The WebSocket upgrade requires a valid cookie, so there is no guest play. There
are no passwords and no recovery: losing the cookie means claiming a new name. Name claims are
rate-limited per network address and refused cross-site.

Runs are stored only when the edge finishes them (assist runs and empty runs are not ranked); the boards
show each player's best run per mode, all-time.

## Limits and hardening

- Per-node session limit and per-address connection limit; WebSocket `Origin` must match the host.
- Message size and rate limits; idle connections are told why (`bye`) and closed (3 min without a game,
  10 min without input during a game).
- Strict Content-Security-Policy (`'self'` only), `nosniff`, no referrer, only the built client is served.
- The container runs as an unprivileged user on a read-only root filesystem; data lives in `/data`.
