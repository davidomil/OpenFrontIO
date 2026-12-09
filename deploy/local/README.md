# Local OpenFront

This fork runs the web client, game server, local account API, and SQLite
storage in one Docker Compose service. Players use
<http://192.168.8.100:18080>. The API and game workers communicate over the
container's loopback interface.

In the default password mode, local accounts retain player statistics, match
history, ratings, replays, and saved games. Players can create LAN lobbies or join
local 1v1 and 2v2 matchmaking. Matchmaking uses only the players on this
installation and separates different game builds.

The fork removes upstream progression and XP rewards, friends and clans,
external account linking, subscriptions and purchases, ads, and telemetry.
It uses no OpenFront account, matchmaking, storage, or asset service.

Gameplay profiles keep stable private and public UUIDs independently from
password credentials. The [local identity model](../../docs/LocalIdentity.md)
also supports the implemented Authentik proxy SSO mode. To require SSO for the
whole application, use the [SSO Compose overlay](../sso/README.md). That mode
replaces the LAN port with loopback-only backend access and disables local
password login and registration. It uses an existing Authentik installation;
the application does not perform provider discovery or handle OIDC callbacks.

This guide describes the standalone LAN/password deployment. Use only the SSO
guide's combined Compose command when deploying behind its SSO gateway.

The container rejects new outgoing IPv4 and IPv6 connections. It also blocks
Docker's DNS forwarding address. Replies to incoming LAN connections remain
allowed. The entrypoint installs these rules before starting the application,
then removes its `NET_ADMIN` capability. Startup fails if either firewall
cannot be installed. Browser policy restricts resources and connections to
the game origin, including its exact WebSocket origin.

## Install from the offline bundle

The host needs Docker Engine and the Docker Compose plugin. These instructions
use `/srv/openfront` as the deployment directory.

Copy `openfront-image.tar.gz`, `compose.yaml`, and this README into that
directory. Keep the image checksum with the bundle. Load the image:

```sh
cd /srv/openfront
docker load -i openfront-image.tar.gz
```

Create `.env` once. Keep the shared secret private. The browser origin must
match the address players open, without a trailing slash:

```sh
python3 - <<'PY'
from pathlib import Path
import secrets

with Path('.env').open('x') as settings:
    settings.write('API_KEY=' + secrets.token_hex(32) + '\n')
    settings.write('PUBLIC_ORIGIN=http://192.168.8.100:18080\n')
Path('.env').chmod(0o600)
PY
docker compose config --quiet
docker compose up -d --wait --wait-timeout 120
```

Compose uses the already loaded `local/openfront:local-only` image and never
pulls it. The standalone LAN application requires no internet service. SSO
mode also requires its configured Authentik outpost and public ingress. A source
rebuild requires the base image and npm/OS packages to be available during
the build. It is a separate preparation step from offline installation.

## Storage and operation

The `openfront_data` Docker volume contains local accounts, sessions, player
statistics, ratings, archived games, and saved games. Active matches remain
in memory and stop when the service restarts.

```sh
docker compose ps
docker compose logs --tail 100 game
curl --fail http://192.168.8.100:18080/api/health
curl --fail http://192.168.8.100:18080/local-api/health
docker compose restart
```

Use `docker compose down` to remove the service while preserving its data.
`docker compose down -v` deletes the persistent data.

For a consistent backup, stop the service, copy the full volume directory,
then start the service. Keep `.env` with the backup in a private location.
The SQLite file can have associated `-wal` and `-shm` files while the API runs.

The default binding is `192.168.8.100:18080`. To change it, set
`BIND_ADDRESS`, `HTTP_PORT`, and `PUBLIC_ORIGIN` together in `.env`.
The image has a 2 GB memory limit and two CPU cores in this Compose file.
Docker restarts the service after a host restart and retains bounded logs.

Browser hardware acceleration is required for rendered gameplay. Clipboard
buttons require a secure browser context; share lobby codes manually on the
HTTP LAN address.

## Build a new offline bundle

From the fork checkout, after code validation:

```sh
python3 deploy/local/package-source.py
docker build --build-arg GIT_COMMIT="$(git rev-parse HEAD)" -t local/openfront:local-only .
docker save local/openfront:local-only | gzip -1 > deploy/local/openfront-image.tar.gz
sha256sum deploy/local/openfront-image.tar.gz
```

The source packager includes the current working tree and initialized Git
submodule sources. It excludes local secrets, development output, dependency
directories, and the generated bundle itself. Generate it again after source
changes so `/source.tar.gz` matches the image. The image retains licensing
notices under `/licenses/` and offers the fork source at `/source.tar.gz`.
The optional upstream `gatekeeper` submodule is not initialized in this
checkout and is disabled in this fork. `SOURCE-REVISION.json` records which
submodule sources were available when the archive was created.

The code uses AGPL-3.0. Assets under `resources/` use CC BY-SA 4.0 with OpenFront
attribution. Assets under `proprietary/` retain their separate license and
remain part of this complete OpenFront package. See `LICENSE`,
`LICENSE-ASSETS`, and the asset license files in the source download.

Run packaging and startup failure checks from the checkout with:

```sh
node --test tests/deployment/check-local-deployment.mjs
```
