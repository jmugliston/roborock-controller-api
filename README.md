# Roborock Controller API

<div align="center">
    <img
      src="logo.jpeg"
      width="150"
      height="auto"
    />
</div>

<div align="center">

![build](https://github.com/jmugliston/roborock-controller-api/actions/workflows/ci.yml/badge.svg) [![release](https://img.shields.io/github/v/release/jmugliston/roborock-controller-api)](https://github.com/jmugliston/roborock-controller-api/pkgs/container/roborock-controller-api) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

</div>

A small HTTP API for a Roborock vacuum cleaner.

It provides a few basic controls without having to use the Roborock mobile app, so other smart devices (buttons, Home Assistant, shortcuts, etc.) can control the robot with simple HTTP requests. It talks to the vacuum directly over the local network using the miIO protocol (UDP port 54321); no cloud account is needed.

## API

| Method | Path                       | Auth | Description                                                                              |
| ------ | -------------------------- | ---- | ---------------------------------------------------------------------------------------- |
| GET    | `/`                        | –    | Returns `Roborock controller API`                                                        |
| GET    | `/healthcheck`             | –    | Liveness check, returns `{"ok":true}`                                                    |
| POST   | `/go/bin`                  | ✔    | Sends the robot to `BIN_TARGET`                                                          |
| POST   | `/go/dock`                 | ✔    | Stops the robot and sends it back to the dock                                            |
| POST   | `/clean/start`             | ✔    | Starts a full clean (or resumes a paused one)                                            |
| POST   | `/clean/pause`             | ✔    | Pauses the current clean                                                                 |
| POST   | `/clean/spot`              | ✔    | Spot cleans around the robot's current position                                          |
| POST   | `/locate`                  | ✔    | Plays the "I'm here" sound                                                               |
| PUT    | `/fan-speed`               | ✔    | Body `{"speed": "quiet" \| "balanced" \| "turbo" \| "max"}`                              |
| PUT    | `/water-level`             | ✔    | Body `{"level": "off" \| "low" \| "medium" \| "high"}` (mopping models)                  |
| GET    | `/status`                  | ✔    | State, battery, error code, fan speed, water level, current clean                        |
| GET    | `/consumables`             | ✔    | Hours used and % remaining for brushes, filter and sensors                               |
| POST   | `/consumables/:name/reset` | ✔    | Resets a counter after replacing a part: `mainBrush`, `sideBrush`, `filter` or `sensors` |
| GET    | `/summary`                 | ✔    | Lifetime cleaning totals                                                                 |

Action and setting routes reply `{"done":true}` once the vacuum has accepted the command. Read routes reply e.g.

```jsonc
// GET /status
{
  "state": "charging",
  "stateCode": 8,
  "battery": 100,
  "errorCode": 0,
  "fanSpeed": "balanced",
  "waterLevel": "medium",
  "cleanTimeSeconds": 1520,
  "cleanAreaM2": 24.5
}

// GET /consumables (remaining % is based on Roborock's recommended intervals:
// main brush 300h, side brush 200h, filter 150h, sensors 30h)
{
  "mainBrush": { "usedHours": 232.3, "remainingPercent": 23 },
  "sideBrush": { "usedHours": 173.5, "remainingPercent": 13 },
  "filter": { "usedHours": 14.3, "remainingPercent": 90 },
  "sensors": { "usedHours": 14.3, "remainingPercent": 52 }
}

// GET /summary
{ "totalCleanTimeSeconds": 1867798, "totalCleanAreaM2": 30043, "cleanCount": 953 }
```

Errors:

| Status | Meaning                                              |
| ------ | ---------------------------------------------------- |
| 400    | Invalid request body or parameter                    |
| 401    | Missing or invalid API token                         |
| 502    | The vacuum rejected the command                      |
| 504    | The vacuum did not respond (offline, wrong IP/token) |

`/healthcheck` deliberately doesn't contact the vacuum, so a robot that's switched off doesn't make the container unhealthy.

## Configuration

Configuration is read from environment variables (copy `.env.example` to `.env`). The app refuses to start, listing every problem, if any value is invalid.

| Variable               | Default     | Description                                                                    |
| ---------------------- | ----------- | ------------------------------------------------------------------------------ |
| `DEVICE_ADDRESS`       | (required)  | IP address of the vacuum                                                       |
| `DEVICE_TOKEN`         | (required)  | 32 hex character device token                                                  |
| `API_TOKEN`            | (unset)     | Bearer token for authenticated routes, at least 32 characters. Unset = no auth |
| `BIN_TARGET`           | `0,0`       | Bin location as `x,y` map coordinates                                          |
| `BIN_SCHEDULE_ENABLED` | `false`     | Send the robot to the bin on a schedule                                        |
| `BIN_SCHEDULE_CRON`    | `0 7 * * *` | Cron expression for the bin schedule (container time zone, UTC by default)     |
| `PORT`                 | `3000`      | HTTP port                                                                      |
| `LOG_LEVEL`            | `info`      | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                 |

The device token can be obtained using [this tool](https://github.com/Maxmudjon/Get_MiHome_devices_token). Finding the bin coordinates takes some trial and error (the dock is usually around `25500,25500`).

### Authentication

Generate a token and set it as `API_TOKEN`:

```sh
openssl rand -hex 32
```

Clients send it in the `Authorization` header:

```sh
curl -X POST -H "Authorization: Bearer $API_TOKEN" http://localhost:3000/go/dock
curl -H "Authorization: Bearer $API_TOKEN" http://localhost:3000/status
```

Home Assistant example (`configuration.yaml`):

```yaml
rest_command:
  roborock_dock:
    url: http://roborock-controller:3000/go/dock
    method: post
    headers:
      authorization: !secret roborock_api_token # "Bearer <token>"
```

The token is sent in clear text over plain HTTP. Only expose the API on a trusted network, or put it behind a reverse proxy with TLS.

## Run locally

Requires Node.js 24 or later (TypeScript runs natively, there is no build step) and pnpm.

```sh
pnpm install
cp .env.example .env   # then edit it
pnpm dev
```

Other scripts: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`.

## Docker

Images are published for `linux/amd64` and `linux/arm64` (e.g. Raspberry Pi), with SBOM and provenance attestations. Pin to the major version so you only get compatible updates:

```sh
docker run -d --name roborock-controller-api \
  --env-file .env \
  -p 3000:3000 \
  --restart unless-stopped \
  ghcr.io/jmugliston/roborock-controller-api:3
```

Images used to be published to Docker Hub as `atheius/roborock-controller-api`. That image is no longer updated, so switch to the one above.

Or build and run with Docker Compose:

```sh
docker compose up -d --build
```

## Upgrading from v2

v3 is a TypeScript rewrite with a few breaking changes:

- **POST for actions.** `/go/bin` and `/go/dock` now require `POST`; `GET` returns 404.
- **Bearer token instead of basic auth.** `AUTH_ENABLED`, `AUTH_USERNAME` and `AUTH_PASSWORD` are removed. Set `API_TOKEN` (32+ characters) and send `Authorization: Bearer <token>`.
- **Commands are awaited.** Responses are sent once the vacuum accepts the command (about 1–2 seconds), and failures are reported.
- **Error codes.** Device failures return `502`/`504` instead of `500`.
- **Strict configuration.** Invalid values stop the app at startup instead of falling back to defaults. `NODE_ENV` is no longer used.
- **Logs** are JSON (pipe through `pino-pretty` if you want them human-readable).
- **Docker tags** are now `3`, `3.x`, `3.x.y` and `latest` (no `v` prefix). Use `:3` rather than `:latest` to avoid future breaking changes.
- **Node.js 24+** is required when running outside Docker.

New: `GET /status`, cleaning controls, fan speed and water level settings, consumables and summary.
