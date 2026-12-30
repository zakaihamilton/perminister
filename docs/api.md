# Application integration API

Perminister provides shared human identity and access checks for consumer applications. Each
application keeps its own branded experience, session cookie, domain data, and resource enforcement.
The paths below are relative to the Perminister base URL provided by the platform operator.

## Client credentials

Product owners and admins create app clients from the product’s **App clients** page in its
publishing organization. Each client is bound to that product and has its own session lifetime,
optional app origin, and registration policy. Public registration allows any verified Perminister
account to sign in to that app. Invite-only registration requires active product membership in an
approved organization. The owning organization's active owner and configured Perminister system
administrators can sign in to every app client regardless of its registration policy. For a public
product, the publisher manages this configuration once and all organizations using the product
share it. Product managers in those
organizations can view client details, while only the publisher can create, rotate, or revoke
clients. A product can have multiple clients for separate app deployments or environments.
Perminister returns each client ID and secret once; copy them into the corresponding application
backend’s environment. Rotating a secret immediately invalidates the previous one, and revoking a
client stops its credentials from working. Set the product origin to enable Sign in with
Perminister. HTTPS origins are required, with HTTP allowed for `localhost` and `127.0.0.1`
development origins. The legacy callback is that origin plus `/auth/perminister/callback`. For
OAuth clients, configure exact redirect URIs directly; when none are configured, Perminister uses
the legacy callback derived from the app origin. The application backend sends these headers when
calling consumer endpoints:

```http
X-Perminister-Client-Id: <CLIENT_ID>
X-Perminister-Client-Secret: <CLIENT_SECRET>
```

Keep the client secret on the backend. Never include it in browser code, URLs, source control, or
logs. Consumer endpoints require these headers; `POST /api/authorize` requires them when the bearer
credential is an app session token. User-owned and service-principal API keys do not require client
headers for authorization.

## Product catalog and sharing

Products are private to their organization when created. An organization owner or admin can make a
product public from its details page. Owners and admins in other approved organizations can then add
it from their **Products** page without recreating its product ID or configuration. Product details,
access role templates, and app client configuration come from the publishing organization and stay
in sync; each organization keeps its own members, access grants, integrations, and API keys. A
different product with the same ID blocks an install until that conflict is resolved. Making a
shared product private removes its installations from other organizations and revokes their
organization-specific access, pending invitations, integrations, and API keys. The publisher’s app
clients remain with the product in the publisher organization.

An owner or admin can archive a product or a shared installation from its details page. Archived
products disappear from active product lists and public discovery, and cannot be changed or newly
installed. Existing app clients, sign-ins, and access remain active. Owners and admins can restore an
archived product later. Product invitations that are still pending cannot be accepted while their
product is archived.

Deletion is available only after archiving. Deleting a publisher product revokes its organization
memberships, pending invitations, integrations, API keys, app clients, and app sessions, and removes
its shared installations from adopter organizations. Deleting a shared installation affects only
that organization. Neither operation deletes shared account identities or data stored by the
connected applications.

JSON request bodies must use `Content-Type: application/json`. Most are limited to 8 KiB; consumer
member and account management requests allow 16 KiB. Malformed
JSON and most invalid fields return `400`; email-only verification and recovery requests keep a
generic `202` response. Oversized bodies return `413`, and other content types return `415`.

## Consumer authentication

Consumer authentication endpoints are called by the application backend:

| Method   | Route                                   | Purpose                                                                  |
| -------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `POST`   | `/api/auth/consumer/register`           | Create a central account and request email verification                  |
| `POST`   | `/api/auth/consumer/login`              | Deprecated direct-password flow; disabled by default                     |
| `POST`   | `/api/auth/consumer/token`              | Compatibility exchange for authorization codes issued before migration   |
| `GET`    | `/api/auth/consumer/session`            | Validate a session and return current account and organization access    |
| `DELETE` | `/api/auth/consumer/session`            | Revoke the current app session                                           |
| `POST`   | `/api/auth/consumer/email-verification` | Request or complete email verification                                   |
| `POST`   | `/api/auth/consumer/password-recovery`  | Request or complete password recovery                                    |
| `PATCH`  | `/api/auth/consumer/password`           | Change a password for the current session                                |
| `POST`   | `/api/auth/consumer/password/setup`     | Complete required first-login password setup for password-proxy clients  |

### Sign in with Perminister

The product backend starts an OpenID Connect authorization-code flow at `/oauth/authorize` with
`response_type=code`, `scope=openid profile email perminister_api`, a random `state`, a random
`nonce`, and an S256 PKCE challenge. The callback URI must exactly match a registered redirect URI,
unless the server has explicitly enabled the preview-host wildcard described below. Perminister asks
the signed-in person to confirm, then redirects
back with a short-lived code and the original state. The backend checks state and exchanges the code
at `POST /oauth/token` with HTTP Basic client authentication, the callback URI, and its original PKCE
verifier. It validates the RS256 ID token's issuer, audience, expiry, and nonce, then stores the
opaque app-bound access token in the product's own Secure, HttpOnly, SameSite cookie. Codes expire
after five minutes, are bound to the client, exact callback URI, PKCE challenge, and nonce, and can
be exchanged once. No refresh token is issued.

After signing out of the product, the product can request account selection on the next
authorization by adding `prompt=select_account` to `/oauth/authorize`. Perminister then shows the
sign-in form even if a central session exists. The user can continue with the current account,
enter another account, or use an
available identity provider. The provider controls its own account selection experience. For a
resource consent screen, users can also choose **Use a different account**. A normal authorization
without this parameter can reuse the central session. Product logout should revoke the product
session and clear its cookie before starting a new authorization flow with this parameter.
Alternatively, a client manager can enable **Show account selection on sign-in** in the app
client's security settings. This shows the chooser on each authorization for that client and does
not require the product to send `prompt=select_account`.

Before issuing an authorization code, Perminister applies the client’s registration policy. Public
clients allow any verified account to sign in. Invite-only clients require an active product-scoped
membership in at least one approved organization for the consumer client's product. The active
owner of the client’s organization and configured Perminister system administrators can sign in to
all of its applications. Other organization catalog-manager memberships do not grant app access. If
the account has no qualifying access, Perminister redirects to the exact registered callback with
`error=access_denied` and the original `state`; it does not issue a code or app session. Consumer
callbacks should handle this error and show the user how to request access. If product membership is
removed later, consumer session validation returns `401` with `{"authenticated":false}`. If access is
removed after code issuance but before exchange, `/oauth/token` returns `invalid_grant`.

## Generic OAuth resource clients

Application clients can also define generic resource audiences and OAuth scopes. Configure one or
more exact **Resource URIs** and **Allowed OAuth scopes** in the client settings. Each scope is an
action name used by `POST /api/authorize`; the two lists must both be configured, and a resource URI
can belong to only one active client. Redirect URIs can be configured directly. Perminister uses the
legacy app-origin callback only when the client has no explicit redirect URI list.

Remote OAuth clients can register as public PKCE clients at `POST /oauth/register` using RFC 7591
metadata. The request accepts `redirect_uris`, an optional `client_name`, optional `scope`, and the
authorization-code grant with the `none` token authentication method. Perminister returns a public
`client_id` and no client secret. Redirect URIs are exact allowlist entries by default. Any requested
scope is later limited by the resource profile and the user's current Perminister grants.

### Opt-in preview callback hosts

For controlled preview deployments, register a redirect URI with one leftmost DNS label wildcard,
such as `https://*.preview.example.com/auth/perminister/callback`. The `*.` pattern opts that
registration into wildcard matching and matches one label such as
`https://pr-42.preview.example.com/auth/perminister/callback`; it does not match the apex,
nested subdomains, lookalike suffixes, another path, or another scheme. Wildcard redirect URIs must
use HTTPS in production. Keep this setting off when exact callback registrations are sufficient.

Authorization request validation uses the same wildcard matcher before approval, cancellation, or an
access-denied redirect. Token exchange checks that matcher too. The authorization code still records
the concrete callback URI used for that request, so
the token exchange must send that exact URI along with the original PKCE verifier. A different host
that also matches the registered wildcard cannot redeem the code.

The OAuth authorization-server metadata is published at
`/.well-known/oauth-authorization-server`; OpenID Provider metadata remains at
`/.well-known/openid-configuration`. Both advertise S256 PKCE and issuer identification. The
authorization request must include the exact `resource` URI and requested `scope`; the same
`resource` value must be sent to `POST /oauth/token`. Perminister returns the configured issuer as
`iss` on successful and denied authorization callbacks. A signed-in user explicitly approves
resource-scoped requests before Perminister issues a code.

The protected resource server publishes its own RFC 9728 metadata document at
`/.well-known/oauth-protected-resource`. It names its canonical resource URI, Perminister's issuer
in `authorization_servers`, and its available scopes. Perminister remains the authorization server
and does not host or hard-code resource-server metadata.

The returned access token is opaque and revocable. A resource server validates it through
`POST /oauth/introspect`, authenticated with its confidential Perminister app-client credentials:

```http
POST /oauth/introspect
Authorization: Basic <BASE64_CLIENT_ID_AND_SECRET>
Content-Type: application/x-www-form-urlencoded

token=<ACCESS_TOKEN>&resource=https%3A%2F%2Fmcp.example.com
```

An active response contains `sub`, `aud`, `scope`, `client_id`, `iss`, `iat`, and `exp`. An invalid,
expired, revoked, or mismatched token returns `{"active":false}`. Keep the app-client secret on the
resource server. Before each protected operation, also call `POST /api/authorize` with the exact
resource URI and action. This enforces both the token's granted scopes and the user's current
organization, product, project, or workspace grants. Perminister does not fetch resource data. No
refresh token is issued; a client can start a new authorization flow after the access token expires.

Registration accepts `email` and `password`; the password must be 15–256 characters. Optional
`firstName` and `lastName` fields may each contain up to 80 characters. The names are available in
authenticated account responses (`null` when unset) and can also be updated from the Perminister
profile page. New app clients default to invite-only. An owner or admin can enable public
registration in client settings; otherwise `/register` returns `403`. When enabled, the endpoint
returns `202` with `{"accepted":true}` for both new and existing email addresses. Public registration
makes the app available to any verified Perminister account, including accounts created with Google
sign-in. It does not create product memberships or resource permission grants. Invite-only apps
require an active product membership in an approved organization; invitations and organization
managers can grant that membership. System administrators and the owning organization's active
owner can sign in regardless of this setting. App sign-in does not itself grant resource actions;
those still use the app's current permission grants.
Invalid registration fields return `400`; a temporary registration service failure returns `503`.

Product password login is disabled by default and returns `410`. Set
`PERMINISTER_ENABLE_LEGACY_CONSUMER_PASSWORD_LOGIN=true` only during a staged upgrade, then turn it
off after every product uses OIDC. Product apps send users to Perminister's `/login`; they do not
collect or forward Perminister passwords. The legacy login response below is retained only as a
reference for existing clients during migration.

A successful login returns a session token, stable subject ID, and the organization contexts
associated with the account for this product. `account.email` and `account.username` are nullable;
`loginIdentifier` is the identifier sent by the caller. Each organization includes `resourceRoles`
for its workspace or project grants and a `platformAdmin` flag. The `permissions` field lists
current action grants; membership alone does not authorize an action:

```json
{
  "authenticated": true,
  "sessionToken": "<SESSION_TOKEN>",
  "account": {
    "subjectId": "<SUBJECT_ID>",
    "email": "person@example.com",
    "username": null,
    "loginIdentifier": "person@example.com",
    "firstName": "Alex",
    "lastName": "Morgan"
  },
  "session": { "expiresAt": "<TIMESTAMP>" },
  "organizations": [
    {
      "organizationId": "<ORGANIZATION_ID>",
      "organizationName": "Example",
      "organizationRole": "member",
      "productId": "<PRODUCT_ID>",
      "permissions": [],
      "resourceRoles": [],
      "platformAdmin": false
    }
  ]
}
```

Invalid credentials return `401` with `{"error":"invalid_credentials"}`. A new self-service
account with an unverified email returns `403` with `{"error":"email_verification_required"}`;
imported and administrator-provisioned accounts do not require email verification. The hosted
browser sign-in route limits recognized caller IPs to 60 attempts per 15 minutes. Consumer API
sign-in is limited to 6,000 requests per app client and caller IP per 15 minutes, or per client when
the caller address is unavailable. Both limits use the shared Spaces store. Failed credentials
receive a short progressive delay, capped at one second, instead of locking the account. Product
backends should also apply their own rate limits.
Authentication service failures return `503`.

Each app client stores its configured session lifetime (5 minutes through 30 days; new clients
default to 30 days). Choose a shorter lifetime if the application needs one; existing clients keep
their saved lifetime. Existing clients set above 30 days now receive sessions capped at 30 days;
sessions already issued under longer settings also stop working 30 days after creation. Keep the
returned token in the app's Secure, HttpOnly, SameSite cookie.

Use `GET /api/auth/consumer/session` with the client headers and session bearer token to validate the
session. A successful response contains `authenticated: true`, the same `account` and organization
context data as login, and a `session` object with `createdAt` and `expiresAt`; it does not return the
token again. The organization list is context, not an authorization decision; use
`POST /api/authorize` for protected operations. For identity-only checks, pass
`include_organizations=false`; the response keeps the same account and session fields and returns an
empty `organizations` array without loading organization memberships or grants. When an app needs
organization choices and access for the currently selected organization, pass
`organization_id=<ORGANIZATION_ID>`; Perminister returns lightweight choices for the other
organizations and full access details only for the selected one. Missing, invalid, expired, or
revoked sessions return `401` with `{"authenticated":false}`. A service error returns `503`.

Use `DELETE /api/auth/consumer/session` with the client headers and current session bearer token to
revoke it. A completed request returns `{"signedOut":true}`. The response is also returned when the
bearer token is absent or no longer valid; include the token to revoke an active session. A session
service failure returns `503`.

`POST /api/auth/consumer/email-verification` accepts either `{"email":"person@example.com"}` to
request a link or `{"token":"<VERIFICATION_TOKEN>"}` to complete verification. Email requests
return `202` with `{"accepted":true}` regardless of whether the address has an account. A valid token
returns `200` with `{"verified":true}`; an invalid or expired token returns `400`. A token-processing
service error returns `503`.

`POST /api/auth/consumer/password-recovery` accepts either an email to request a link or a token and
new password to complete recovery:

```json
{ "token": "<RECOVERY_TOKEN>", "password": "<new-password>" }
```

Email requests return `202` with `{"accepted":true}` regardless of whether the address has an
account. A valid token returns `200` with `{"passwordChanged":true}`; a new password must be 15–256
characters, and an invalid or expired token returns `400`. A token-processing service error returns
`503`. Recovery lookups and email delivery run after the response.

`PATCH /api/auth/consumer/password` requires the client headers, a current session bearer token, and
`{"currentPassword":"<current-password>","newPassword":"<new-password>"}`. A successful response
is `{"passwordChanged":true,"allSessionsRevoked":true}`. An incorrect current password returns
`403`; invalid input returns `400`, and a service error returns `503`. Password changes invalidate
existing app sessions.

`POST /api/auth/consumer/password/setup` is available only to consumer clients listed in
`PERMINISTER_PASSWORD_PROXY_CLIENT_IDS` and does not require a session. It accepts
`{"email":"person@example.com","currentPassword":"<temporary-password>","newPassword":"<new-password>"}`. The new password must be 8–256 characters. A successful response includes `passwordChanged:true`, a fresh `sessionToken`, and its expiry. Incorrect temporary credentials return `403`; a password setup that is no longer pending returns `409`. Accounts with pending password setup cannot obtain consumer sessions through password sign-in or authorization-code sign-in.

Recovery requests are throttled per process: three requests per email per rolling hour and 300 per
API client per rolling hour. First-party requests also have a 30-per-caller hourly limit when the
deployment supplies a recognized client IP through proxy headers; the email limit still applies
without one. These limits are best-effort process-local controls. Product backends should also
protect public authentication flows, including sign-in, registration, verification, and recovery,
with rate limits and appropriate bot protection.

Store the session token in the application's own Secure, HttpOnly, SameSite cookie. Keep it out of
browser JavaScript. The application owns any branded verification or recovery completion pages; the
Perminister platform operator configures email delivery and link routing.

## Consumer member management

Member management requests use the client ID and secret headers plus the acting user's current
consumer session bearer token. The session must belong to that client and its configured product.
Perminister checks that the actor is active and has an active member-management grant on the requested
resource for every operation. The actor's email does not need to be verified when this grant exists.

Members can be managed in workspace or project scopes. `viewer` grants the scope's read action;
project scopes also support `editor` (read and write) and `admin` (read, write, and member
management). Workspace `admin` grants read and member management. Actions use the product ID as a
prefix, such as `<PRODUCT_ID>:workspace:read` or `<PRODUCT_ID>:members:manage`. A product
administrator has a product-scope grant that includes account management.

| Method   | Route                                                                                | Purpose                                                  |
| -------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `GET`    | `/api/auth/consumer/members?organizationId=<ID>&scopeKind=workspace&resourceId=<ID>` | List members in a workspace scope                        |
| `GET`    | `/api/auth/consumer/members?organizationId=<ID>&scopeKind=project&resourceId=<ID>`   | List members in a project scope                          |
| `POST`   | `/api/auth/consumer/members`                                                         | Provision an account if needed and grant a resource role |
| `PATCH`  | `/api/auth/consumer/members/{subjectId}`                                             | Change the scoped role/status or reset its password      |
| `DELETE` | `/api/auth/consumer/members/{subjectId}`                                             | Disable membership in the supplied scope                 |

For `POST`, send `organizationId`, `scopeKind`, `resourceId`, `role`, and an `email` or
`username`. Include `password` to provision a new account; the password must be 15–256 characters.
Configured password-proxy clients (`PERMINISTER_PASSWORD_PROXY_CLIENT_IDS`) can also send
`requirePasswordChange:true`; new accounts then remain blocked from consumer sessions until they
complete password setup. Member results expose this as `setupPending`.
An existing central account keeps its current password even if a password is included; the response's
`accountCreated` is `false` and the request only adds or updates the scoped membership. This lets an
app attach an existing shared identity without resetting its credentials. Administrator-provisioned
accounts are exempt from email verification. A platform administrator must assign a new
product-scoped username.

`PATCH` and `DELETE` also require `organizationId`, `scopeKind`, and `resourceId`. `PATCH` accepts
any non-empty combination of `role`, `status` (`active` or `disabled`), and `password`. Password
resets invalidate all of the subject's sessions by advancing its authentication version. Scoped
application administrators can reset passwords only when the identity is not linked to another
product. For a shared identity, the account owner must use Perminister's password recovery or change
flow. A workspace must retain at least one active administrator. These routes return `401` for
invalid client credentials or sessions, `403` for insufficient permissions or self-change
restrictions, `404` for a missing resource/member, `409` for identity conflicts, and `400` for
invalid fields.

## Product roster and product catalog roles

Products that manage their own roster can use product-scoped endpoints. These calls use the client
ID and secret plus the acting user's current consumer session. The actor must be an active product
Owner or Admin; organization managers and application-level roles do not grant product-management
access. `GET /api/auth/consumer/product-members` returns active members, pending invitations, their
Perminister product-management role, and the product's available catalog roles. The role on a
member or invitation is the product-published catalog role, separate from the product-management
role.

| Method   | Route                                                                       | Purpose                                                    |
| -------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET`    | `/api/auth/consumer/product-members?organizationId=<ID>`                    | List product members and pending invitations               |
| `POST`   | `/api/auth/consumer/product-members`                                        | Add a verified account or invite an email address          |
| `GET`    | `/api/auth/consumer/product-members/access?organizationId=<ID>`             | Check whether the signed-in subject is product Owner/Admin |
| `PATCH`  | `/api/auth/consumer/product-members/{subjectId}`                            | Change a member's published product catalog role           |
| `DELETE` | `/api/auth/consumer/product-members/{subjectId}?organizationId=<ID>`        | Remove product membership and revoke its grants            |
| `PATCH`  | `/api/auth/consumer/product-invitations/{invitationId}`                     | Change a pending invitation's catalog role                 |
| `DELETE` | `/api/auth/consumer/product-invitations/{invitationId}?organizationId=<ID>` | Cancel a pending product invitation                        |

For System Concepts, `POST` accepts `organizationId`, `email`, and `accessRoleId`. It adds an
active, verified account immediately without sending email, or creates and emails a product
invitation when no active verified account is available. This consumer route always sets new
invitees' Perminister product-management role to `member`; assigning the System Concepts catalog
role does not change that level. Role changes are limited to non-deprecated, product-scoped catalog
roles. Removing a product member disables membership and revokes product keys but leaves the
consumer's account and data records intact.

`GET /api/auth/consumer/product-access?organizationId=<ID>&subjectId=<ID>` uses only the consumer
client ID and secret, without a user bearer token. It returns the subject's current active
membership and effective product catalog role for the client product. A consuming app can use this
endpoint to validate non-browser/API-token access; it should fail closed when Perminister cannot
confirm current access.

## Workspace lifecycle

A product can bootstrap or remove workspace access without first having a workspace-level member
manager. These operations require a consumer session for the product whose subject is an organization
owner or admin. The workspace ID is a UUID generated by the product. Bootstrap grants the caller the
`admin` role on that workspace and is safe to retry. Revocation disables every grant for the supplied
workspace ID and is also safe to retry; it does not delete the product's workspace or associated data.

| Method   | Route                                         | Purpose                                      |
| -------- | --------------------------------------------- | -------------------------------------------- |
| `POST`   | `/api/auth/consumer/workspaces`               | Grant the caller admin access to a workspace |
| `DELETE` | `/api/auth/consumer/workspaces/{workspaceId}` | Revoke all grants for a workspace            |

Send `organizationId` and, for `POST`, `workspaceId` in a JSON body. Send `organizationId` in the
`DELETE` JSON body. Both identifiers must be UUIDs. The product creates and deletes its local
workspace records separately from these Perminister operations.

## Project lifecycle

A product can bootstrap or remove project access without first having a project-level member
manager. These operations require a consumer session for the product whose subject is an
organization owner or admin. Project IDs are product-defined opaque identifiers (for example, a
UUID or slug). Bootstrap grants the caller the `admin` role on that project and is safe to retry.
Revocation disables every grant for the supplied project ID and is also safe to retry; it does not
delete the product's project or associated data.

| Method   | Route                                     | Purpose                                    |
| -------- | ----------------------------------------- | ------------------------------------------ |
| `POST`   | `/api/auth/consumer/projects`             | Grant the caller admin access to a project |
| `DELETE` | `/api/auth/consumer/projects/{projectId}` | Revoke all grants for a project            |

Send `organizationId` and, for `POST`, `projectId` in a JSON body. Send `organizationId` in the
`DELETE` JSON body. The organization ID must be a UUID; project IDs may contain letters, numbers,
periods, underscores, colons, or hyphens. The product creates and deletes its local project records
separately from these Perminister operations.

Product administrators also have product-wide account controls. These endpoints use the same client
and session headers, and the actor needs the product's account-management permission in the supplied
organization:

| Method  | Route                                             | Purpose                                                           |
| ------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| `GET`   | `/api/auth/consumer/accounts?organizationId=<ID>` | List username-based accounts associated with that organization    |
| `POST`  | `/api/auth/consumer/accounts`                     | Create/link a username and provision an account                   |
| `PATCH` | `/api/auth/consumer/accounts/{subjectId}`         | Enable/disable an account, reset its password, or revoke sessions |

The account list and updates are limited to accounts associated with the supplied organization; an
account belonging only to another organization is not returned or manageable. Account creation
accepts `organizationId`, `username`, `password`, optional `email`, and optional `platformAdmin`.
Email may be omitted. If the email already identifies a central account, Perminister links the
product username to that identity and adds it to the requested organization while retaining its
current password; the response has `created: false`. A product administrator can use
`platformAdmin: true` to provision another product administrator.

Account updates accept `organizationId` plus one or more of `status`, `password`,
`revokeSessions: true`, and `platformAdmin` (`true` to grant or `false` to revoke platform-admin
access). The account `status` applies to that product across its organizations, so disabling it
blocks that app account everywhere the product is installed; organization memberships and resource
grants remain organization-specific. Disabling or enabling product access and `revokeSessions`
invalidate sessions for that product. Passwords belong to the shared identity, so resetting one
invalidates sessions in all linked apps. Application administrators cannot reset a password for an
identity linked to another product; the account owner must use Perminister's password recovery or
change flow. An administrator cannot change their own global account here.

## Authorization

Call `POST /api/authorize` from the application backend with a user-owned API key, app session token,
or service-principal key:

```http
POST /api/authorize
Authorization: Bearer <TOKEN>
Content-Type: application/json
```

For an app session token, also send the client ID and secret headers above. The request identifies the
organization, product, resource, and exact action to check:

```json
{
  "organizationId": "<ORGANIZATION_ID>",
  "productId": "<PRODUCT_ID>",
  "resourceKind": "project",
  "resourceId": "project-id",
  "action": "read:profile"
}
```

`resourceKind` is `product`, `project`, or `workspace`. A `resourceId` is required for projects and
workspaces. A successful authorization returns `200` with `{"authorized":true,...}` and a
`subjectId` or `servicePrincipalId`. A missing or malformed bearer header returns `401`; a bearer
token that is present but invalid, denied, or out of scope returns `403` with `{"authorized":false}`.
Invalid JSON or fields return `400`, oversized bodies return `413`, and a non-JSON content type
returns `415`. A temporary service failure returns `503`.

For app session tokens, Perminister checks session or account validity, current app entitlement, and
current grants on each request. When the session came from a resource-scoped OAuth request, also
include its exact `resource` URI; the requested `action` must be present in the token's granted OAuth
scopes and in the current user grants. App entitlement follows the client's registration policy and
includes active product membership, public registration, the owning organization's active owner, or
a configured system administrator. For user-owned API keys, Perminister checks an active product
membership and current grants; keys also require an active, verified account. Product membership
roles alone do not grant actions. For a service-principal key, Perminister checks the key's active
and unexpired state, its configured actions and scope, and whether its service principal is active.
A service-principal key does not depend on the creator's current grants after it is issued. Product
scopes cover resources within that product; project and workspace scopes must match the requested
resource.

Only treat a request as authorized when the response is `200` with `authorized: true`. Deny the
protected operation on every other status, a false decision, or a timeout. The application must
load the requested resource, confirm its organization boundary, and enforce the decision on its own
server. Perminister does not fetch application data.

## Server integrations

Organization Owners and Admins can manage service integrations through the consumer-authenticated
API. Each request requires the client headers and a current app session bearer token. These records
are scoped to the authenticated product and organization:

- `GET /api/auth/consumer/integrations?organizationId=<ORGANIZATION_ID>` returns
  `{"integrations":[...]}`.
- `POST /api/auth/consumer/integrations` accepts `organizationId` and `name`, then returns
  `201` with `{"integration":...}`.
- `PATCH /api/auth/consumer/integrations/{servicePrincipalId}` accepts
  `{"status":"active"}` or `{"status":"disabled"}` and returns `{"updated":true}`.
- `GET /api/auth/consumer/integrations/{servicePrincipalId}/keys` returns
  `{"keys":[...]}` without raw key tokens.
- `POST /api/auth/consumer/integrations/{servicePrincipalId}/keys` creates a key and returns
  `201` with key metadata and its one-time token.
- `DELETE /api/auth/consumer/integrations/{servicePrincipalId}/keys/{apiKeyId}` revokes a key and
  returns `{"revoked":true}`.

An integration record includes its `servicePrincipalId`, organization and product IDs, name, status,
and timestamps. Key-list entries expose `apiKeyId`, `keyClass`, scope, actions, status, creation and
expiration times, revocation time, and the rotated-from key ID; they never include the raw token.
Creating a key returns this public metadata under `key`, along with `token` and a nullable
`rotationWarning`.

Integration names must be 2–80 characters. Key creation accepts `organizationId`, `scopeKind`
(`product`, `project`, or `workspace`), `actions`, optional `resourceId`, optional future
`expiresAt`, and optional `rotateFromApiKeyId`. A resource ID is required for project and workspace
scopes. The product ID is taken from the authenticated client. Use a non-empty list of at most 32
actions and the narrowest scope and actions needed for the background task. Omit `expiresAt` or set
it to `null` for a key without an expiration.

The key creation response contains `key` metadata, the raw `token`, and `rotationWarning`. The raw
token is shown only in this creation response; store it securely then. Supplying
`rotateFromApiKeyId` creates a replacement and attempts to revoke the previous active key. If that
revocation fails, `rotationWarning` explains that the prior key must be revoked separately.

Disabling a service integration revokes all of its active keys. Re-enabling the integration does not
restore those keys; create new keys for it. Invalid bodies return `400`, missing or invalid client
credentials or sessions return `401`, insufficient organization permissions return `403`, missing
resources return `404`, oversized bodies return `413`, unsupported content types return `415`, and
temporary service failures return `503` where applicable.

## OIDC configuration

Perminister publishes OpenID Provider metadata at /.well-known/openid-configuration and signing
keys at /.well-known/jwks.json. The issuer must be set to the canonical public origin in
PERMINISTER_OIDC_ISSUER. Generate a persistent RSA key with
node scripts/generate-oidc-signing-key.mjs; place PERMINISTER_OIDC_PRIVATE_JWK only on the
Railway writer, and publish PERMINISTER_OIDC_PUBLIC_JWKS on both Railway and Vercel.

For rotation, publish the new active public key and prior public keys together in
PERMINISTER_OIDC_PUBLIC_JWKS, then update the private key on Railway. Keep the prior public key
published until all tokens signed with it have expired and the JWKS cache window has passed.
Never commit the generated private key or send it to Vercel.

During the staged client rollout, Visitoring and Nanogres may still send their previous
authorization-code request. Set PERMINISTER_ENABLE_LEGACY_CONSUMER_OAUTH=true to accept that request
shape for those two registered product IDs. Each request still needs an active client, its exact
registered callback, state, and S256 PKCE; only the OIDC scope and nonce are omitted. Keep the flag
temporary and set it to false after both apps have switched to the OIDC callback flow.

PostParticle's older version submits passwords to Perminister directly. Set
PERMINISTER_ENABLE_LEGACY_CONSUMER_PASSWORD_LOGIN=true only while that version remains deployed,
then set it to false after PostParticle has switched to OIDC. The new product login pages send users
to Perminister and never collect or forward Perminister passwords.

### Optional personal project provisioning

An app client can enable public registration and separately opt into **Personal project provisioning**
in its client settings. Existing clients default to provisioning disabled. With both settings enabled,
`POST /api/auth/consumer/self-service-project` accepts the client credentials and a verified consumer
session using the same headers as other consumer endpoints. It returns `organizationId`, `productId`,
and `resourceId`. The resource ID is deterministic for the product and subject. The endpoint grants
administration of that personal project only. Repeated requests return the same project and do not
restore disabled or downgraded grants.

Deployments can optionally gate new registrations and project provisioning through
`PERMINISTER_SELF_SERVICE_POLICIES`. This environment variable contains a JSON object keyed by
lowercase consumer client UUID. Each entry requires an HTTPS `statusUrl` and may include an HTTPS
`waitlistUrl`. HTTP is allowed for localhost and 127.0.0.1 during development.

```json
{
  "11111111-1111-4111-8111-111111111111": {
    "statusUrl": "https://app.example.com/api/self-service/status",
    "waitlistUrl": "https://app.example.com/waitlist"
  }
}
```

The status endpoint must return `{"signupsOpen": true}` to permit new signups. Errors, invalid
responses and timeouts pause new signups and provisioning. Existing personal project administrators
can still retrieve their project while paused. The optional waitlist link is shown on the registration
page while paused. Clients without a policy have no external signup gate. Only deployment operators
should configure these URLs. Requests are made server-side without redirects. Status checks are shared and cached for up to
five seconds per process.
