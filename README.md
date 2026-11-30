# Pastel Skyline

A 3D tower-stacking game in which the physics runs on an **edge node**, live, while you play.

A crane swings each floor over the tower on a real pendulum. Release it and it flies on a ballistic arc,
lands, slides, and may tip the top of the tower. Every placement is checked by a statics analysis: when
the centre of mass above any floor leaves its support, that part of the tower comes down. Gravity, mass,
friction and wind are simulated by the [Rapier](https://rapier.rs) rigid-body engine on the server at
60 ticks per second; the browser only draws what the edge streams to it.

![Pastel Skyline](docs/images/gameplay.png)

## Why an edge node

The game is built to make real-time processing close to the player visible and measurable:

- **Authoritative simulation.** Every game is its own physics world on the edge node, streamed to the
  browser as 30 snapshots per second and interpolated there.
- **Lag compensation.** A release carries the edge tick the player was looking at; the edge applies it
  at that moment (up to 500 ms back), so timing feels right even on a distant connection.
- **Live analysis.** Structural statics on every placement, a stability margin for the HUD and, with
  the assist enabled, a landing prediction computed on every snapshot.
- **Feel the distance.** A switch adds simulated network distance (+80 ms or +240 ms round trip) and lag
  compensation can be turned off, so players can experience what a far-away server does to a timing game.
- **Live telemetry.** Round trip, input-to-edge time, physics step time, stream rate and bandwidth for
  the player; active games, tick load, step percentiles and player latencies for the node.
- **Scores nobody can fake.** Scores come from the edge's own simulation; the client never reports one.

## Play

- **Classic**: build as high as you can. Each floor is harder: a shorter rope swings faster, the trolley
  starts travelling and wind pushes the block. Three dropped blocks or a collapse end the run.
- **Daily skyline**: today's 25 floors, with the same swings and wind for everyone.
- Players claim a public name before playing; every run is saved under it and the all-time boards show
  each player's best run per mode.

Controls: <kbd>Space</kbd>, click or tap to release · <kbd>Q</kbd>/<kbd>E</kbd> or drag to orbit ·
wheel to zoom · <kbd>H</kbd> help · <kbd>M</kbd> sound · <kbd>N</kbd> network distance ·
<kbd>L</kbd> lag compensation. See the [player guide](docs/PLAYER_GUIDE.md).

## Run it

With Docker:

```bash
docker compose up --build
# open http://127.0.0.1:8787
```

With Node.js 22:

```bash
npm ci
npm run dev        # builds the browser bundle and starts the edge node on http://127.0.0.1:8787
```

Configuration is through environment variables; see [deployment](docs/DEPLOYMENT.md).

### As an edge function (single JavaScript file)

The game also builds into **one self-contained file** for edge-function platforms that run a
service-worker script (`addEventListener("fetch", …)`) at the location nearest to each player. The
function serves the client and simulates every drop with the same physics engine; the game state travels
with the player as a signed token, and names and records stay on a Node.js server.

```bash
ORIGIN_URL=https://<records-server> EDGE_SECRET=<shared secret> npm run build:edge
# → dist-edge/pastel-skyline-edge.js, upload it with the provider's CLI
```

See [edge-function build](docs/EDGE_FUNCTION.md).

## Tests

```bash
npm test           # unit + integration: kinematics, statics, physics sessions, records, HTTP/WebSocket, edge function
npm run e2e        # headless Chromium plays the game end to end (needs `npx playwright install chromium`)
```

See [testing](docs/TESTING.md) for what each suite covers.

## Documentation

| Document | Contents |
|---|---|
| [Player guide](docs/PLAYER_GUIDE.md) | Rules, controls, materials, scoring, records |
| [Architecture](docs/ARCHITECTURE.md) | Edge node, timeline and interpolation, lag compensation, protocol |
| [Physics](docs/PHYSICS.md) | Crane pendulum, ballistic flight, rigid bodies, statics, difficulty |
| [Deployment](docs/DEPLOYMENT.md) | Docker, configuration, reverse proxy, data and moderation |
| [Edge-function build](docs/EDGE_FUNCTION.md) | Single-file bundle, stateless game tokens, origin for records |
| [Testing](docs/TESTING.md) | Test suites and CI |
| [Changelog](CHANGELOG.md) | Release notes |

## Stack

Node.js 22 (`node:sqlite` for records), [`ws`](https://github.com/websockets/ws),
[Rapier](https://rapier.rs) (deterministic WebAssembly build) on the edge;
[three.js](https://threejs.org) bundled with esbuild in the browser. No external services.

## License

[MIT](LICENSE)
