# PickDone Self-Host Sync Relay

`sync-relay.mjs` is PickDone's opaque, zero-dependency Node.js sync relay for self-hosted multi-device sync. It relays encrypted/opaque sync envelopes, sequence numbers, durable ACKs, and snapshots without reading or merging task contents.

## Requirements

- Node.js 22+ (or Docker)
- TLS termination (via reverse proxy such as Caddy/Nginx/Traefik, or native `--tls-cert` + `--tls-key`) whenever exposed beyond loopback/trusted LAN

## Quick Start (Node.js)

```bash
RELAY_ENROLLMENT_SECRET="replace-with-long-random-secret" \
node server/sync-relay.mjs --store file --data ./relay-data --port 58480
```

Verify health:

```bash
curl -s http://127.0.0.1:58480/v1/healthz
# {"ok":true,"service":"pickdone-sync-relay","uptimeSec":4}
```

## Quick Start (Docker)

Build from the `server/` directory:

```bash
docker build -t pickdone-sync-relay ./server
```

Run with persistent `/data` volume and an enrollment secret:

```bash
docker run -d \
  --name pickdone-sync-relay \
  --restart unless-stopped \
  -p 58480:58480 \
  -e RELAY_ENROLLMENT_SECRET="replace-with-long-random-secret" \
  -v pickdone-relay-data:/data \
  pickdone-sync-relay
```

The image includes a built-in `HEALTHCHECK` against `GET /v1/healthz` and runs as the non-root `node` user.

## CLI Flags & Environment Variables

| CLI Flag | Env Fallback | Default | Description |
| --- | --- | --- | --- |
| `--port <num>` | `PORT` | `58480` | TCP listening port |
| `--host <addr>` | `HOST` | `0.0.0.0` | Bind interface |
| `--store <mode>` / `--storage <mode>` | — | `auto` | Storage backend: `file`, `memory`, `sqlite`, or `auto` (`file` when `--data` is set) |
| `--data <dir>` | `RELAY_DATA_DIR` | none | Persistent directory for `relay-state.json` (or `relay.db` for sqlite) |
| `--enrollment <secret>` | `RELAY_ENROLLMENT_SECRET` | empty | Shared enrollment secret required on `POST /v1/device/register` |
| `--tls-cert <pem>` | — | none | Path to TLS certificate PEM (must be paired with `--tls-key`) |
| `--tls-key <pem>` | — | none | Path to TLS private key PEM (must be paired with `--tls-cert`) |

## HTTP Endpoints

- `GET /v1/healthz` — Unauthenticated liveness probe returning `200 { ok: true, service: "pickdone-sync-relay", uptimeSec }`. Exposes zero user or account data.
- `POST /v1/device/register` — Registers a device (rate-limited per IP; gated by `--enrollment` / `RELAY_ENROLLMENT_SECRET` when configured) and mints a per-device Bearer secret.
- `POST /v1/sync/push`, `POST /v1/sync/pull`, `POST /v1/sync/ack`, `POST /v1/device/state`, `POST /v1/snapshot/put`, `POST /v1/snapshot/latest` — All fail closed (`401`) unless called with a valid active device `Authorization: Bearer <deviceSecret>`.

## Security Notes

1. **Always set `RELAY_ENROLLMENT_SECRET`** when binding non-loopback interfaces so unknown clients cannot register into an account.
2. **Always use HTTPS/TLS** over untrusted networks so device Bearer secrets are never transmitted in plaintext.
3. **Back up `/data/relay-state.json`** periodically alongside your device backups.

## Smoke Test

```bash
node --test server/test-healthz.mjs
```
