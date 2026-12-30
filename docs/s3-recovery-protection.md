# S3 recovery protection

This optional deployment feature stores security fingerprints under `perminister-recovery/` in the
existing S3-compatible bucket. It does not require PostgreSQL. It covers all primary authentication
objects except the informational `activity/` tree. It is off by default. Product MFA and invitation
policies remain separately opt-in.

The authority stores keyed fingerprints, object paths, revisions and deletion markers. It does not
store passwords, session tokens, MFA secrets or recovery codes as copies. On reads, Perminister
compares the primary object with the current authority. A mismatch, missing tracked object, pending
write or unavailable authority denies the operation. A write first records a pending change, writes
the primary object and then commits the authority record. Listings check for missing, resurrected
and pending objects. A bounded process cache reuses authority records only when a fresh S3 listing
reports the same ETag. Direct reads still verify the primary contents against the authority.
Unchanged records can continue working after a restore. Changed records may be blocked even when the
change was harmless. An object fingerprint cannot reconstruct its contents.

## Prerequisites

- Reserve `perminister-recovery/` for recovery state. Use separate credentials restricted to that
  folder, and deny primary credentials access to its objects. Exclude the folder from primary backups,
  restores and lifecycle deletion. Restrict recovery access to the writer and authorized operators.
  Read-only application runtimes need only read and list access. The provider must support atomic conditional `PutObject` with
  `If-None-Match: *` and `If-Match` ETags, strong consistent reads and listings, and ETags on writes.
- DigitalOcean documents limited access keys at bucket scope and disallows combining them with
  bucket policies. Confirm your credential setup can enforce prefix isolation before proceeding.
  See [Spaces access keys](https://docs.digitalocean.com/products/spaces/how-to/manage-access/)
  and [bucket policies](https://docs.digitalocean.com/products/spaces/how-to/configure-bucket-policies/).
- For AWS S3, example identity policies are provided in
  [primary](deployment/s3-primary-iam-policy.json) and
  [recovery](deployment/s3-recovery-iam-policy.json). Replace `PERMINISTER_BUCKET` and attach each
  policy to its own dedicated identity without additional grants. Both identities can list object
  names so S3 can distinguish missing objects from denied reads. The policies restrict object access
  to the appropriate side of the folder boundary. Keep policy administration with a separate operator.
  These examples are not verified for DigitalOcean Spaces.
- Keep the fingerprint key in the secret manager, with a protected recovery copy outside primary
  backups. Use a randomly generated 32-byte base64 key. All runtimes must use the same key and
  authority. Never log or commit it. Changing the key requires a controlled migration.
- Keep the existing single-writer topology. Stop old writers before starting a new writer and route
  every mutation through the protected writer. Give each writer process a unique ID and transfer
  ownership before starting its replacement. The manifest fences stale protected writers. Per-object
  conditional writes do not coordinate multi-object transactions or replace the single-writer
  requirement. Never run an unprotected writer against the same primary store.
- Protect the folder against deletion and rollback with prefix-scoped policies, versioning and
  independent backups where supported. A whole-bucket restore can roll back the authority too.
  A compromised or rolled-back authority is outside this protection's guarantees. If the provider
  cannot enforce folder-level isolation and restore exclusions, leave protection disabled.

## Configuration

Set the following through the deployment secret manager. Values are intentionally omitted.

| Variable | Purpose |
| --- | --- |
| `PERMINISTER_RECOVERY_PROTECTION` | Set to `true` after initialization. Defaults to `false`. |
| `PERMINISTER_SECURITY_S3_ACCESS_KEY` | Separate access key restricted to the recovery folder. |
| `PERMINISTER_SECURITY_S3_SECRET_KEY` | Secret for the recovery access key. |
| `PERMINISTER_SECURITY_FINGERPRINT_KEY` | Base64-encoded 32-byte HMAC key. |
| `PERMINISTER_SECURITY_WRITER_ID` | Unique lowercase UUID for the active writer. Omit on read-only runtimes. |

The recovery client uses the primary bucket's endpoint, region and addressing configuration.
The maintenance script also needs the normal primary S3 or Spaces environment variables. The
primary backend must be `s3` or `spaces` and its bucket must contain only Perminister JSON objects.
Use virtual-hosted addressing for providers that require it. Set `PERMINISTER_STORAGE_READ_ONLY=true`
on self-hosted reader runtimes.
No production configuration is changed by installing this code.

## Initialize

1. Verify prefix permissions, restore exclusions and lifecycle rules in an isolated environment. Run
   `node scripts/security-recovery-state.mjs --probe`. It writes a random probe object and verifies
   that conflicting conditional creates and updates are rejected. It also checks that primary
   credentials cannot read, write or delete the recovery probe and that recovery credentials cannot
   write outside the folder. Probes use random disposable keys and may need operator cleanup.
   A passing probe is necessary, and provider consistency guarantees must also be confirmed.
2. Stop traffic and all writers. Set a unique writer UUID and confirm the current primary data is the
   trusted baseline. Take a protected backup. Initializing from an old or untrusted backup would make
   its contents authoritative.
3. Run `node scripts/security-recovery-state.mjs --initialize --confirm-primary-frozen` using the
   configured environment. If interrupted, keep writers stopped and run with
   `--resume-initialization --confirm-primary-frozen`. Never delete an existing authority to reseed it.
4. Run `node scripts/security-recovery-state.mjs --verify`. Deploy the protected code and matching
   configuration to every runtime, enable `PERMINISTER_RECOVERY_PROTECTION=true`, and reopen traffic
   only after verification succeeds. Exercise sign-in, revocation, MFA and recovery codes in staging.

Before replacing a writer, stop the old process and all writes. Set a new
`PERMINISTER_SECURITY_WRITER_ID` and set `PERMINISTER_SECURITY_PREVIOUS_WRITER_ID` to the current
ID in the private operator environment. Run
`node scripts/security-recovery-state.mjs --transfer-writer --confirm-primary-frozen`, then start
only the new writer. Never reuse an ID. A transfer during an in-flight write can leave a pending
denial requiring reconciliation.

## Restore or interrupted writes

Stop traffic and all writers before any restore or reconciliation. Restore only primary objects,
excluding `perminister-recovery/`. Keep the recovery folder at its latest trusted state. Run `--verify` and inspect mismatches
through restricted operator tooling. The script reports counts without printing object contents.
Restore mismatched primary objects from a trusted newer backup or object version that matches the
authority. A missing or mismatched object remains denied until reconciled. If the latest contents
cannot be recovered, keep affected access blocked and follow an incident procedure to re-establish
identity, credentials and permissions from trusted sources. Do not overwrite the authority with
fingerprints of restored data. A global reset alone cannot establish current permissions or keys.

For an interrupted pending write, use `--reconcile-pending --confirm-primary-frozen` only after
setting `PERMINISTER_RECOVERY_OBJECT_KEY` to the affected primary object path in the private operator
environment. The script commits only when the primary matches the pending target. Otherwise keep
access blocked and recover the matching primary version. Run `--verify` again before reopening.
Never use the legacy reset-after-restore endpoint as a substitute for reconciling the authority.

## Costs and limitations

The existing storage provider may charge for additional objects, retained versions, requests and
data transfer. Each protected read adds authority requests, and each change adds two conditional
writes. Listings fetch uncached or changed authority records. Cold processes and listings larger than
the cache can still generate many requests. Test latency and request costs
with representative data before enabling this in production. There is no additional database or
application host. Provider support and actual costs depend on the account and have not been verified
by the local tests.
