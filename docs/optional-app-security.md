# Optional app security and company onboarding

These controls are opt-in for an app client. Existing clients keep their current behavior until a
manager saves a policy. A client's policy is managed under **Products → App clients → Edit →
Security and onboarding**. For shared products, the publisher manages the policy. Product invitation
verification applies to the publisher's installations of that product.

Enable **Show account selection on sign-in** for clients that should confirm the account on each
authorization. Users can continue with their current Perminister account or sign in with another.
Resource clients already see a consent screen with a link to switch accounts. The setting defaults
to off and does not affect other clients. It also works when product logout only revokes the app
session, since the next authorization displays the chooser even if the central SSO session remains.

## Storage and setup

Security settings, MFA factors, recovery-code hashes, and company bindings use the existing
primary storage backend. Optional independent S3 recovery protection is described in
[S3 recovery protection](s3-recovery-protection.md). It uses a reserved folder in the existing bucket
and requires initialization and restore exclusions.

Configure `PERMINISTER_MFA_ENCRYPTION_KEY` as a randomly generated 32-byte base64 key in each
runtime that saves policies or verifies or enrolls authenticators. Keep a protected recovery copy in the secret
manager, separate from application backups. Never log or commit the key. A missing or invalid
key prevents MFA enrollment and verification.

For Spaces or S3, retain the existing single-writer deployment and prevent overlapping writers.
All security mutations must go through that writer. PostgreSQL-backed installations use the
existing primary-store mutation coordination. Deploy the writer and reader together, then enable
policies only for the desired clients. Existing clients retain their default behavior.

## MFA and fresh verification

Enable **Require multifactor verification for app access** to require TOTP at authorization and fresh
verification before accepting product invitations. An invited person can enroll before accepting.
Direct additions and account provisioning cannot bypass this requirement. Shared product owners
must verify before installation assigns ownership. Self-service provisioning requires fresh
verification when it creates a product membership.
Users need a local Perminister password to enroll an authenticator. Enrollment displays a setup key
and one-time recovery codes. Store recovery codes securely. Existing app sessions without an MFA
proof are rejected when MFA is enabled. Browser dashboard access remains governed by its existing
rules.

Enter action names under **Actions requiring fresh verification** and set the lifetime in seconds
(60–3600). Names are case-sensitive and should match the actions requested through
`POST /api/authorize`. A permitted user whose proof is stale receives HTTP 403 with
`{"authorized":false,"code":"step_up_required"}`. Start the authorization-code flow again with
`acr_values=urn:perminister:mfa`, preserving normal state, PKCE, redirect, resource, and scope
validation. The user verifies and the resulting token carries the verification time. Use that new
token for the action. Add `prompt=login` if a new primary sign-in is also required. The app must
still check authorization for every action.

For external sign-in, Perminister requires a verified provider `auth_time` within 60 seconds and
after the sign-in request, allowing five seconds of clock skew. Generic OIDC providers receive
`prompt=login` and `max_age=0`. Google does not support forcing account reauthentication through
this flow. Enable the `auth_time` claim for the Google OAuth application to allow recent Google
sign-ins to satisfy the check. If the claim is missing or stale, use a Perminister password.
ID tokens report the verified primary authentication time when known. Sessions with an unknown
primary authentication time omit `auth_time`.

OIDC ID tokens issued after verification include `acr`, `amr`, and the Unix timestamp
`mfa_verified_at`. Use the timestamp and server-side authorization checks to evaluate freshness.

Service API keys cannot satisfy a configured sensitive action. Product management mutations using
`/api/auth/consumer` require a fresh proof whenever the client has any sensitive actions configured.
Use authorization-code sign-in for MFA-enabled clients; the legacy password endpoint cannot issue
an MFA session. An MFA proof is tied to the browser session and app client. TOTP steps and recovery
codes are consumed once.

## Revocation

An authenticated platform administrator with the product's account-management permission can call
`POST /api/auth/consumer/sessions/revoke` with JSON containing `organizationId`, `subjectId`, and
optionally `sessionId`. Include the existing application credentials and the manager's bearer
session. Resource-bound sessions additionally need the configured `sessions:revoke` scope.
Omitting `sessionId` revokes all sessions for the subject across that product. Supplying it revokes
only that session after checking the subject and product. The response includes the scope and
completion time. The administrator must have the product's account-management permission in the
specified organization. Product sessions can span organizations, so ordinary organization managers
cannot revoke them or change product-wide account status. The account update endpoint also requires
platform administrator access for product-wide `revokeSessions` and status changes.

Check a legacy app session using `GET /api/auth/consumer/session`. For resource-bound OAuth tokens,
use authenticated `POST /oauth/introspect` with form-encoded `token` and optional `resource`.
Active responses include `sid`, `sub`, `aud`, and expiry. Revoked tokens return `active: false`.
These checks read current state. Avoid caching successful results if immediate revocation is needed.
A single-session revocation does not revoke other sessions or the user's account.

## Company registration

Set **Company onboarding** to **Integration registration** for the client.
The integration sends authenticated requests to `/api/auth/consumer/company`. For resource-bound
sessions, configure and request `company:register` for POST and `company:read` for GET.

- POST `{"externalId":"external-company-id","name":"Company name"}` creates a pending organization
  request for the signed-in, verified user and binds the external ID to it.
- POST `{"externalId":"external-company-id","organizationId":"existing-id"}` binds an already approved
  organization with the product installed. The caller must be its owner or administrator.
- GET `?externalId=external-company-id` returns the current status to an authorized member. Status can
  include `pending`, `approved`, `rejected`, or `setup_required`.

External IDs are unique per client and repeated requests return the existing binding to authorized
owners or administrators. Interrupted requests can be retried with the same external ID, name, and
account to complete the original organization and binding. Company requests still require platform
approval and product installation before use. Existing invitations remain the way to add employees;
acceptance updates membership automatically and the integration can check company membership with
GET. Add `company:register` to sensitive actions to require fresh verification for registration.
The client must already allow the user to sign in.

## Optional product invitations

Enable **Enable the product invitation API** for the client. An optional completion callback must
use the exact origin of its registered app origin or OAuth redirect URIs, use HTTPS in production,
and have no query or fragment. Configure the full callback path in the policy. Existing clients
retain their current invitation behavior until this setting is enabled.

First register the company through the company endpoint, wait for approval, and install the product.
The integration
then calls `POST /api/auth/consumer/invitations` with the client credentials, an authorized product
owner or administrator's bearer session, and JSON containing `organizationId`, a fresh UUID
`requestId`, `email`, and optional `role` (`member` or `admin`) and `accessRoleId`. Only owners
can invite administrators. Resource-bound sessions need the `invitations:write` scope. Configured
fresh-verification policies apply to this mutation. Email delivery must be configured.

Retry an identical request with the same `requestId`. A pending, failed, or conflicting request
returns 409 and needs reconciliation or a new request ID. Failed delivery attempts revoke any
created invitation when possible. The response contains an invitation ID, never the email token.

If either callback is configured, supply a random, app-generated `state` of 32–128 base64url characters
bound to the intended user and pending invitation. If an **API invitation verification URI** is set,
the invitee signs in to Perminister and is redirected there with `code` and `state` before any
membership is granted. Validate the app's state. Retain it until the completion callback if one is
configured. The confidential app calls
`POST /api/auth/consumer/invitations/verification` with `{"code":"...","action":"inspect"}`
to obtain the bound subject and email. Verify that identity using the app's own process, then call
the same endpoint with `action` set to `approve`. Only approve after verification. The response
contains a short-lived `returnUrl`. Redirect the same browser there to finish acceptance in
Perminister. The approval code and return ticket can each be used once. The return ticket is bound
to the original signed-in subject. Do not log codes, tickets, or return URLs.

If a completion callback is configured, after normal invitation acceptance, Perminister
redirects to the configured callback with `code` and `state`. Validate and consume the app's state
before exchanging the code server-to-server at
`POST /api/auth/consumer/invitations/complete` with client credentials and `{"code":"..."}`.
The five-minute code is single-use and returns `subjectId`, `organizationId`, `productId`,
`invitationId`, `role`, and `accessRoleIds`. The invitation ID identifies the exact accepted
invitation. The role and active product catalog role IDs are read from the current membership at
redemption. `role` is the product management role (`owner`, `admin`, or `member`), while
`accessRoleIds` contains the separately assigned product catalog roles and may be empty.
Match the identifiers against the app's authenticated user and intended invitation and organization
before granting access. Use the current roles when deciding access.
Use a no-referrer policy on callback pages and remove codes from browser URLs promptly.
The callback does not create an app session. If completion fails, the user can open the app and
sign in normally. Direct invitations from other Perminister management screens remain available.
The product must enforce its own verification before granting app access through those paths.

## Restoring without independent protection and lost authenticators

When S3 recovery protection is disabled, the primary backup can contain old sessions, passwords, permissions, policies, API keys, MFA
factors, and unused recovery codes. There is no independent record of changes made after the
backup. A restore can therefore resurrect revoked access or consumed codes. Perminister cannot
detect a rollback automatically.

Before restoring, stop all normal traffic and writers. Restore into maintenance mode and keep it
there until the following steps are complete.

1. On an isolated writer, temporarily set `PERMINISTER_WRITER_MODE=true` (or use the self-hosted
   profile), `PERMINISTER_ALLOW_SECURITY_RECOVERY=true`, and
   `PERMINISTER_SECURITY_RECOVERY_KEY` to a separate random secret of at least 32 characters.
   The recovery endpoint is unavailable on Vercel. Restrict network access to the operator.
2. Send `POST /api/operations/security-recovery/reset-after-restore` with the secret in the
   `x-perminister-security-recovery-key` header over a private authenticated connection. This
   increments every restored subject's authentication version and removes stored MFA factors,
   recovery codes, pending enrollments, and verification proofs. Users must enroll again.
   If it fails, keep traffic stopped and investigate before retrying.
3. Independently review restored accounts, credentials, permissions, invitations, client policies,
   and company bindings against authoritative records. Revoke or rotate restored API keys and
   credentials that may have been revoked or changed since the backup. Disable accounts whose
   current access or credentials cannot be established. The reset does not perform these reviews
   or rotate API keys and passwords.
4. Remove the temporary recovery settings and key. Resume traffic only after the review and
   required credential rotations are complete.

For a lost authenticator, verify the person's identity through the organization's approved process.
With the same private maintenance configuration, send
`POST /api/operations/security-recovery/reset-mfa` with `{"subjectId":"..."}`. This invalidates
that subject's sessions before removing their factor and pending enrollments. The user must
enroll again. Never expose the recovery endpoint or key publicly.

Keep secrets out of shell history and logs. The primary store and its backups still incur their
usual costs, but this feature does not provision a separate storage service.
