# OpenFront with Authentik SSO

Use this overlay with the existing local OpenFront image and an existing
Authentik installation. It requires SSO for the whole application: pages,
assets, API requests, and new game/matchmaking WebSocket connections. Local
password registration and login are disabled. Each admitted IdP identity gets
its own persistent local gameplay profile.

The deployment path is:

```text
https://openfront.example.com
  -> existing Cloudflare Tunnel
  -> 127.0.0.1:18080  Caddy SSO gateway
     -> existing Authentik outpost for admission
     -> 127.0.0.1:18082  OpenFront backend
```

The gateway and backend ports bind only to host loopback. The overlay's
`ports: !override` removes the base Compose file's LAN port. Keep both Compose
files in every operation. Do not publish the backend through another tunnel,
LAN listener, or reverse proxy. Loopback isolates remote clients; host
administrators remain inside the trust boundary.

## Requirements

- Linux Docker Engine and Docker Compose **2.24.4 or later**. The overlay
  requires [`!override`](https://docs.docker.com/reference/compose-file/merge/#replace-value)
  to replace the port list instead of merging a bypass port into it.
- The local OpenFront image and the exact Caddy image named in
  [compose.yaml](compose.yaml) must already be loaded. Both services use
  `pull_policy: never`. Prepare images on a connected machine when necessary.
- An existing Authentik server and proxy outpost, reachable directly from the
  Docker host. The `proxy` service uses host networking.
- An existing Cloudflare Tunnel connector that can reach host loopback, with
  a public HTTPS hostname for OpenFront. A connector in an isolated container
  cannot reach host loopback through its own `127.0.0.1`.
- The same deployment directory and Compose project/data volume as the local
  installation if you intend to retain its saved data.

The application container keeps the local deployment's outgoing-connection
block. The host-network gateway contacts the existing outpost. OpenFront
does not contact provider discovery, JWKS, or token-introspection endpoints.

## Configure the existing Authentik installation

Use example names below only as templates. Do not copy another application's
client ID, client secret, or access group.

1. Create an application with slug `openfront` and a dedicated Proxy Provider.
   Select **Forward auth (single application)** (`forward_single`). Set
   **External host** to the exact public origin, such as
   `https://openfront.example.com`.
2. Create an access group, such as `openfront-users`, and add the intended
   players. Bind that group under the application's **Policy / Group / User
   Bindings**. Set **Policy engine mode** to **All**. Keep the required group
   binding enabled and remove independent user/group grants. The application's
   visual grouping field is not an access-control binding.
3. Assign the application to the existing proxy outpost. Set
   `AUTHENTIK_UPSTREAM` to that outpost's direct host-reachable address, such
   as `http://127.0.0.1:9000`. This is the outpost service address, not the
   application's public URL or the gateway address.
4. Configure the provider to issue an unencrypted **HS256** JWT signed with
   its **Client secret**. Leave the asymmetric **Signing Key** and
   **Encryption Key** unset for this integration. Preserve a stable subject
   identifier. Ensure the signed claims include `groups` and
   `preferred_username`.
5. Record the exact issuer and proxy client ID. For per-provider issuer mode,
   an example issuer is `https://auth.example.com/application/o/openfront/`.
   Copy the actual configured value, including its trailing slash. Do not
   substitute the OpenFront origin, an outpost URL, or a client ID from a
   different provider.
6. Leave provider unauthenticated paths/URLs empty. The gateway routes only
   `/outpost.goauthentik.io/*` to the outpost before its application gate.
   Disable **Intercept header authentication** (`intercept_header_auth=false`)
   so an OpenFront local bearer JWT does not trigger rejection as an
   unrecognized machine credential. See Authentik's
   [header authentication settings](https://docs.goauthentik.io/add-secure-apps/providers/proxy/header_authentication/#receiving-authentication).

Authentik's [provider creation workflow](https://docs.goauthentik.io/add-secure-apps/providers/proxy/create-proxy-provider/)
and [application bindings](https://docs.goauthentik.io/add-secure-apps/applications/manage_apps/#use-bindings-to-control-access)
are authoritative for provider assignment and group admission. Its
[signing and encryption settings](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/#signing-and-encryption)
explain the client-secret HS256 mode. The bundled gateway follows the
[Caddy forward-auth integration](https://docs.goauthentik.io/add-secure-apps/providers/proxy/server_caddy/).

## Configure OpenFront and secret files

Run these instructions from a checkout at `/srv/openfront`, or adjust the
absolute paths consistently:

```sh
cd /srv/openfront
cp deploy/sso/settings.example deploy/sso/.env
chmod 0600 deploy/sso/.env
sudo install -d -o 1000 -g 1000 -m 0700 /srv/openfront-secrets/sso
```

Edit `deploy/sso/.env`. Set `PUBLIC_ORIGIN=https://<SSO_HOST>` without a trailing
slash. Set `SSO_CONFIGURATION_DIRECTORY` to the absolute directory containing
this `Caddyfile` and `start-proxy.sh`. Set `SSO_SECRET_DIRECTORY` to the private
directory created above. Set `API_KEY` to a separate random internal API secret.

Create two files in `SSO_SECRET_DIRECTORY` with a secure editor or secret
manager. Do not put their contents in command arguments, shell history, Git,
or the example environment file.

| File            | Contents                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `client-secret` | The exact Authentik proxy provider client secret, at least 32 bytes.                                  |
| `proxy-key`     | An independent random 64-character lowercase hexadecimal value. Use a cryptographic random generator. |

The two values must differ. `API_KEY` is a third, independent secret. Set both
files to owner `1000:1000` and mode `0600`; keep the directory at `0700`. The
gateway runs as UID/GID `1000:1000`, and the image's local API runs as the
`node` user. Both must be able to read the files. The Compose mounts are
read-only and refuse to create a missing host directory.

```sh
sudo chown 1000:1000 /srv/openfront-secrets/sso/client-secret /srv/openfront-secrets/sso/proxy-key
sudo chmod 0600 /srv/openfront-secrets/sso/client-secret /srv/openfront-secrets/sso/proxy-key
```

The overlay sets `PROXY_SSO_ENABLED=true` and these container paths:

| Setting                        | Required value                                              |
| ------------------------------ | ----------------------------------------------------------- |
| `PROXY_SSO_ISSUER`             | Exact HTTPS `iss`, including the configured trailing slash. |
| `PROXY_SSO_AUDIENCE`           | Exact proxy provider client ID, as a single-string `aud`.   |
| `PROXY_SSO_GROUP`              | Exact member of the signed `groups` array.                  |
| `PROXY_SSO_APPLICATION`        | Exact application slug in `X-Authentik-Meta-App`.           |
| `PROXY_SSO_CLIENT_SECRET_FILE` | `/run/secrets/openfront-sso/client-secret`                  |
| `PROXY_SSO_PROXY_KEY_FILE`     | `/run/secrets/openfront-sso/proxy-key`                      |

The API accepts only HS256 assertions with required `iss`, `sub`, `aud`,
`exp`, and `iat` claims. It rejects invalid token times and future `iat` values.
The gateway removes supplied Authentik, internal API, forwarding, and channel
headers before admission. It copies `X-Authentik-Jwt` and
`X-Authentik-Meta-App` from the outpost, then supplies its independent
`X-OpenFront-Proxy-Key`. A username header alone does not authenticate a user.

## Start the combined deployment

The SSO overlay uses the existing `openfront` Compose project and data volume.
If switching an existing installation, schedule a restart: active games live
in memory. Back up the data volume and private configuration first.

```sh
docker compose version
docker compose --env-file deploy/sso/.env -f deploy/local/compose.yaml -f deploy/sso/compose.yaml config --quiet
docker compose --env-file deploy/sso/.env -f deploy/local/compose.yaml -f deploy/sso/compose.yaml up -d --wait --wait-timeout 120
docker compose --env-file deploy/sso/.env -f deploy/local/compose.yaml -f deploy/sso/compose.yaml ps
```

Inspect the effective port bindings before routing traffic. The `game` service
must expose only `127.0.0.1:18082` by default. The Caddy gateway must listen only
on `127.0.0.1:18080`. Changing `SSO_BACKEND_PORT` or `SSO_PROXY_PORT` requires
matching changes in the operator's ingress configuration.

## Route Cloudflare Tunnel to the gate

Update the existing tunnel's OpenFront hostname route to
**`http://127.0.0.1:18080`**, never the backend port. Preserve the application
Host header. For a locally managed tunnel, merge this rule into its existing
ingress list before the catch-all rule:

```yaml
ingress:
  - hostname: openfront.example.com
    service: http://127.0.0.1:18080
    originRequest:
      httpHostHeader: openfront.example.com
  - service: http_status:404
```

For a remotely managed tunnel, use the same public hostname, service URL, and
HTTP Host Header setting in the existing route. Do not add a separate public
route for `/local-api`, `/api`, `/w*`, or the backend. The gateway sets
`Cache-Control: private, no-store` on its responses, including assets, to keep
them behind a fresh admission check. Keep Cloudflare caching disabled for this
application hostname. Do not apply a cache rule that ignores `no-store`.

See Cloudflare's [ingress configuration](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)
and [HTTP Host Header setting](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/#httphostheader).

## Verify before admitting players

Repository fixture checks do not establish that the existing Authentik
provider, public tunnel, or production browser flow works. Verify the actual
deployment after configuration:

- A fresh browser reaches the IdP before it can load OpenFront. Check an
  asset URL, an API URL, and a WebSocket handshake as well as `/`.
- A user outside the bound group cannot reach OpenFront. An allowed user
  returns to the game and gets a profile without a password prompt.
- First sign-in uses a valid, available local display name. A name conflict
  returns `409`; it must not link another profile. Rename locally, sign out,
  sign in again, and confirm that the profile, statistics, and name persist.
- Authorized HTTP requests and game/matchmaking WebSockets work. Forged
  identity headers without outpost admission do not grant access.
- Neither loopback backend port nor an old LAN/tunnel route permits remote
  access around the gate.
- Logout ends the local session and reaches the outpost sign-out page. Test
  fresh requests after logout and after an access-group change. Record the
  observed behavior of already open connections separately.

Use the combined Compose command for status and logs. Keep assertion JWTs,
cookies, and secret-file contents out of diagnostic output.

## Logout and revocation

The client calls `/local-api/auth/logout`, clears its local session, and then
navigates to `/outpost.goauthentik.io/sign_out`. Calling only the local logout
endpoint leaves outpost admission active and can immediately create another
local session on refresh. Authentik documents outpost/provider logout in its
[proxy guide](https://docs.goauthentik.io/add-secure-apps/providers/proxy/#log-out).
This path does not establish global IdP logout.

Each new HTTP request and WebSocket handshake goes through the gateway. An
already upgraded WebSocket does not repeat forward-auth for each message.
OpenFront has no IdP back-channel logout handler or continuous group check
that terminates all active matches or matchmaking sockets. Group removal,
IdP logout, or a changed provider policy must not be described as an immediate
disconnect of every existing connection. Outpost caching and issued assertion
validity also affect how soon a policy change reaches new requests.

Local access JWTs last one hour; refresh sessions last 30 days. A successful
local logout revokes its refresh session, but an IdP policy change does not itself
delete that SQLite session or profile. For an urgent cut-off, an operator must
end the relevant active connections as well as remove future admission. Service
restarts stop active games. Verify the required behavior in the real deployment;
the repository does not supply an administrative global-revocation workflow.

## Explicit local password mode

For a standalone LAN installation, use only the
[local Compose file](../local/README.md). Leave `PROXY_SSO_ENABLED` unset or set
it to `false` in a custom deployment. That is the supported password mode;
there is no password fallback while SSO is enabled. Switching modes does not
merge SSO profiles with existing password accounts. An SSO-created profile has
no password credential. Preserve the identity database when keeping player
progress.
