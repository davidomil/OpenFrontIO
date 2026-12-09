# Local profiles and future OIDC

Password sign-in runs entirely in the local API. This fork also persists OIDC
identity associations for a future adapter. It does not configure a provider,
perform discovery, expose an OIDC callback, accept provider tokens or make
provider requests.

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

## Requirements for enabling an adapter later

The future adapter must validate the configured issuer, token signature,
audience, expiration and request nonce before resolving an identity. It must
also validate its authorization flow, including state, before creating a local
session. The exact issuer and subject must come from those validated claims.
OIDC defines their pair as the stable account identifier; email and preferred
username do not provide that guarantee. The authoritative references are
[OpenID Connect Core, ID Token Validation](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)
and [Claim Stability and Uniqueness](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability).

An unknown pair must not be linked automatically. A future account-creation flow
must create a separate local profile with a valid, available local display name.
Linking to an existing profile must require fresh proof of control of both that
profile and the external identity. The store methods do not perform that proof;
they are internal persistence operations, not authentication endpoints.

After verified resolution, an adapter can issue the existing local session for
the resolved profile. Game servers continue to validate the local API's signed
JWT and local session; provider tokens do not become game-server credentials.

The profile model uses a fresh database schema. Disposable development volumes
from the earlier experimental account schema must be recreated. No database
migration or compatibility layer is included.

## Validation

The focused identity tests cover password and profile separation, unchanged
login names after display-name changes, exact issuer/subject comparison,
association collisions, restart persistence, deletion cleanup and unchanged
statistics, history, rating and save IDs after linking and renaming.

Run them with Node 24 and the repository dependencies installed:

```sh
npx vitest run tests/local-api/LocalIdentity.test.ts tests/local-api/LocalBackend.test.ts
```
