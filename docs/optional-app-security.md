# Optional app security and company onboarding

These controls are opt-in for an app client. Existing clients keep their current behavior until a
manager saves a policy. A client's policy is managed under **Products → App clients → Edit →
Security and onboarding**. For shared products, the publisher manages the policy. Product invitation
verification applies to the publisher's installations of that product.

## Provision the independent security store

1. Provision a separate PostgreSQL database with independent access controls, backups, and restore
   procedures. Do not point it at the primary database or restore it to an earlier point when
   restoring the primary store. Apply `db/security-ledger.sql` to this database using the normal
   database migration process.
2. Configure `PERMINISTER_SECURITY_DATABASE_URL` in every application runtime, including the writer
   and read deployments. Once configured and initialized, also set
   `PERMINISTER_SECURITY_DATABASE_REQUIRED=true` everywhere to fail closed if the URL is missing.
   Keep the configuration consistent across deployments.
3. Configure separate, randomly generated 32-byte base64 keys in
   `PERMINISTER_SECURITY_RECORD_KEY` and `PERMINISTER_MFA_ENCRYPTION_KEY`. Store them in the secret
   manager and keep protected recovery copies independently of application backups. The record key
   is needed for reconciliation and future writes, and the MFA key is needed to verify authenticators.
   Do not log or commit either key.
4. Schedule a maintenance window with one writer and no concurrent mutations. An authenticated
   platform administrator can send a same-origin `POST /api/operations/security-ledger/initialize`.
   This creates an encrypted baseline of the current records and marks the ledger initialized.
   Initialization can take time for large stores and fails if the baseline contains duplicate
   identities. Review the existing store and take a backup first. Do not enable client policies
   until initialization succeeds.
5. Resume normal traffic and configure each desired client. Other clients remain on their defaults.

The independent store, backup retention, and secret management may incur additional infrastructure
and operational costs. This implementation does not provision infrastructure or change billing.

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

Set **Company onboarding** to **Allow company registration through the integration** for the client.
The integration sends authenticated requests to `/api/auth/consumer/company`. For resource-bound
sessions, configure and request `company:register` for POST and `company:read` for GET.

- POST `{"externalId":"external-company-id","name":"Company name"}` creates a pending organization
  request for the signed-in, verified user and binds the external ID to it.
- POST `{"externalId":"external-company-id","organizationId":"existing-id"}` binds an already approved
  organization with the product installed. The caller must be its owner or administrator.
- GET `?externalId=external-company-id` returns the current status to an authorized member. Status can
  include `pending`, `approved`, `rejected`, or `setup_required`.

External IDs are unique per client and repeated requests return the existing binding to authorized
owners or administrators. Company requests still require platform approval and product installation
before use. An organization creation failure after the primary write but before binding may leave
a pending request to review manually. Existing invitations remain the way to add employees;
acceptance updates membership automatically and the integration can check company membership with
GET. Add `company:register` to sensitive actions to require fresh verification for registration.
The client must already allow the user to sign in.

## Restoring and lost authenticators

Keep the independent database current while restoring the primary store. Ledger entries contain
encrypted snapshots and fingerprints. A primary write advances the independent record first.
Mismatches fail closed, including when a write failed partway through. Security policies, MFA
factors, used recovery codes, and company bindings live in the independent database.

For reconciliation, stop all normal writers and put the service in maintenance mode. On an isolated
self-hosted writer with access to both stores and the record key, temporarily set
`PERMINISTER_WRITER_MODE=true`, `PERMINISTER_ALLOW_SECURITY_RECONCILIATION=true`, and
`PERMINISTER_SECURITY_RECOVERY_KEY` to a separate random secret of at least 32 characters. Send
`POST /api/operations/security-ledger/reconcile` with that secret in the
`x-perminister-security-recovery-key` header over a private authenticated connection. Keep secrets
out of shell history and logs. The operation blocks normal record access while replaying the latest
snapshots. It authenticates the snapshots, removes obsolete record locations and derived indexes,
then replays and verifies the latest snapshots and identity indexes. Large stores can take significant
time. If it fails, keep maintenance mode on, investigate, and retry. Remove the temporary
recovery configuration before resuming traffic. The normal Vercel deployment cannot run this
operation. The deployment's writer proxy and network controls may require a private maintenance
instance.

For a lost authenticator with no remaining recovery code, an authorized operator can use the same
temporary maintenance configuration to POST `{"subjectId":"..."}` to
`/api/operations/security-ledger/reset-mfa`. Verify the person's identity through the organization's
approved process first. The reset invalidates all of that subject's sessions before deleting the
factor and pending enrollments. The user must enroll again. Never expose the recovery endpoint or
key publicly.

The ledger cannot detect a rollback of both stores together. Protect the independent database
against rollback, maintain separate backups and monitoring, and investigate mismatches before
resuming service. This implementation does not include automatic infrastructure provisioning,
automatic global organization approval, external identity-provider reauthentication for enrollment,
or push revocation notifications.
