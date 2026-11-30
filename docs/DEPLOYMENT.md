# Deployment

## Docker

```bash
docker compose up --build -d
```

The image builds the browser bundle, installs production dependencies only and runs the edge node as
the unprivileged `node` user on port 8787. Records are stored in the `/data` volume
(`records.sqlite`, SQLite in WAL mode). The compose file runs the container read-only with all
capabilities dropped.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8787` (image: `0.0.0.0`) | listen address |
| `EDGE_NODE_ID` | `edge-node-01` | node name shown to players |
| `EDGE_REGION` | `local` | region label shown to players |
| `DATA_DIR` | unset (image: `/data`) | where `records.sqlite` lives; unset = in memory |
| `TRUST_PROXY` | `0` | `1` = take the client address from `X-Real-IP` and HTTPS from `X-Forwarded-Proto` |
| `COOKIE_SECURE` | `0` | `1` = always mark the player cookie `Secure` |
| `MAX_SESSIONS` | `60` | concurrent games per node |
| `MAX_SESSIONS_PER_IP` | `4` | concurrent connections per client address |
| `REGISTRATIONS_PER_IP_PER_HOUR` | `5` | new names per client address per hour |
| `IDLE_TIMEOUT_SEC` | `180` | close a connection without a game after this long |
| `IDLE_GAME_TIMEOUT_SEC` | `600` | close a connection during a game after this long without input |
| `EDGE_SHARED_SECRET` | – | ≥ 32 characters; accepts runs and name claims relayed by the [edge-function build](EDGE_FUNCTION.md) (unset = disabled) |

## Behind a reverse proxy

Terminate TLS in the proxy, forward WebSocket upgrades on `/ws`, and set the client address:

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;   # map $http_upgrade -> upgrade / ""
    proxy_read_timeout 1h;
}
```

Then run the container with `TRUST_PROXY=1` and `COOKIE_SECURE=1`. The edge checks that the WebSocket
`Origin` matches the `Host` header, so the proxy must pass `Host` through unchanged.

Capacity: one game costs roughly 0.1 ms of CPU per tick (60 ticks/s) and about 3–5 KB/s of stream.

## Moderation

```bash
docker compose exec edge-node node scripts/players.mjs list
docker compose exec edge-node node scripts/players.mjs rename "Old Name" "New Name"
docker compose exec edge-node node scripts/players.mjs remove "Some Name"
```

`remove` deletes the player with all their runs. Names are matched case-insensitively.

## Backups

`records.sqlite` is the only state. Copy it with SQLite's online backup, e.g.
`sqlite3 records.sqlite ".backup records-$(date +%F).sqlite"`, or stop the container and copy the file
together with its `-wal` file.
