# Local profiles and proxy SSO

This fork supports two explicit authentication modes. The default local mode
uses username/password accounts in the local API. Proxy SSO mode uses an
existing Authentik installation and its single-application forward-auth
provider. See the [SSO deployment guide](../deploy/sso/README.md) for setup.

`PROXY_SSO_ENABLED=true` selects SSO mode. An unset value or `false` selects
local password mode. Other values fail API startup. SSO mode disables local
password registration and login. It verifies the signed proxy assertion before
creating or refreshing an ordinary local session. OpenFront does not run an
OIDC authorization-code flow, expose an OIDC callback, or perform provider
discovery, JWKS retrieval, or token introspection.

## Ownership and identity

| Table                  | Responsibility                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `accounts`             | Gameplay profile with stable private UUID, public UUID, display name and visibility settings.                     |
| `password_credentials` | Original login name, case-insensitive lookup key and scrypt password hash. One credential belongs to one profile. |
| `oidc_identities`      | Exact, case-sensitive `(issuer, subject)` pair associated with one profile UUID.                                  |

Game participation, statistics, ratings, saves and local sessions refer to profile
IDs. Linking an identity or changing the display name does not replace either
UUID. A display-name change does not change a password login name.
`/users/@me` exposes `user.profile.displayName` for every profile and
`user.local.username` only for profiles with password credentials.

`LocalStore.createProfile(displayName)` creates a profile without password
credentials. `createPasswordAccount(loginName, passwordHash)` creates the profile
and its credential in one transaction. Display names remain locally unique;
matching a display name never grants access to an existing profile.

`accountByOidcIdentity(issuer, subject)` performs an exact lookup.
`linkOidcIdentity(profileId, issuer, subject)` requires an existing, explicitly
selected profile. Linking the same pair to that profile again succeeds. Linking
it to a different profile fails and preserves the original association. Neither
operation searches by email, display name or password login name. Profile
deletion removes its credentials and identity associations through foreign-key
cascades.

## SSO verification and profile creation

The local API requires both a trusted gateway channel and a signed identity:

- `X-OpenFront-Proxy-Key` must match the independent configured channel secret.
- `X-Authentik-Meta-App` must match `PROXY_SSO_APPLICATION` exactly.
- `X-Authentik-Jwt` must use `HS256`, verified with the provider client secret.
- `iss` must match `PROXY_SSO_ISSUER`, including any trailing slash.
- `aud` must be the single string in `PROXY_SSO_AUDIENCE`, the proxy client ID.
- `sub`, `exp`, and `iat` must be present. The token must be valid now, and
  `iat` must not be in the future.
- The signed `groups` array must contain the exact `PROXY_SSO_GROUP` name.

The gateway removes caller-supplied identity and channel headers before it
copies verified outpost headers. A loopback server request with the separate
internal `API_KEY` remains available for game-server operations.

`POST /local-api/auth/refresh` resolves the exact, case-sensitive `(iss, sub)`
pair. First sign-in creates a separate local profile and identity association
in one transaction. It requires a valid, available `preferred_username`: 3–20
ASCII letters, digits, underscores, or hyphens, with single spaces between
groups of characters. Invalid or occupied names return `409`. The API does
not create a suffix or link an existing password account by matching a name
or email address.

Later sign-ins reuse that profile and its UUIDs. Local display-name changes
persist even when the upstream username changes. An unknown identity cannot
claim an existing profile. The store's explicit linking method remains an
internal persistence operation; there is no browser account-linking flow.

The local API issues its own Ed25519 JWT with `provider: "local"`. Provider
assertions do not become game credentials. Local access tokens last one hour;
local refresh sessions last 30 days. A refresh cookie or bearer token must
belong to the profile resolved from the current proxy identity. The UI shows
the SSO profile, preserves local display-name editing, and hides password
forms and account deletion. In SSO mode, the account-deletion endpoint returns
`403` because managed-account deletion is unavailable.

OIDC defines issuer and subject as the stable account identifier. Email and
preferred username do not provide that guarantee. See
[OpenID Connect Core, Claim Stability and Uniqueness](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability).

## Logout and access changes

The client first requests local logout. A successful request revokes its local
refresh session. The client clears its browser session and then navigates to
`/outpost.goauthentik.io/sign_out`. This ends outpost admission according to
Authentik's provider behavior; it does not establish global IdP logout.

The gateway checks new HTTP requests and WebSocket handshakes. The application
does not continuously revalidate IdP group membership or close every open
game/matchmaking connection when an IdP session changes. Existing assertions,
local sessions, and upgraded connections can outlive an access-policy change.
Use the deployment guide's verification procedure and account for these
[logout and revocation limits](../deploy/sso/README.md#logout-and-revocation).

The profile model uses a fresh database schema. Disposable development volumes
from the earlier experimental account schema must be recreated. No database
migration or compatibility layer is included.

## Validation

The focused tests cover profile/credential separation, stable UUIDs, exact
issuer/subject matching, association collisions, name persistence, assertion
rejection, local session/profile binding, and matchmaking admission. These
tests use local fixtures. They do not establish live Authentik, tunnel, or
browser integration.

Run them with Node 24 and the repository dependencies installed:

```sh
npx vitest run tests/local-api/LocalIdentity.test.ts tests/local-api/LocalBackend.test.ts tests/local-api/ProxySso.test.ts tests/local-api/LocalProxySso.test.ts
```
