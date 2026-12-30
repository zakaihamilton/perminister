import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { securityDatabase, securityLedgerInitialized } from "./database";

export interface ClientSecurityPolicy {
  requireMfa: boolean;
  sensitiveActions: string[];
  freshSeconds: number;
  onboarding: "manual" | "integration";
}

export const DEFAULT_SECURITY_POLICY: ClientSecurityPolicy = {
  requireMfa: false,
  sensitiveActions: [],
  freshSeconds: 300,
  onboarding: "manual",
};

export function parseSecurityPolicy(value: unknown): ClientSecurityPolicy {
  if (!value || typeof value !== "object") throw new Error("Invalid security policy.");
  const policy = value as Record<string, unknown>;
  if (
    typeof policy.requireMfa !== "boolean" ||
    !Array.isArray(policy.sensitiveActions) ||
    policy.sensitiveActions.length > 50 ||
    !policy.sensitiveActions.every(
      (action) => typeof action === "string" && /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(action),
    ) ||
    !Number.isSafeInteger(policy.freshSeconds) ||
    Number(policy.freshSeconds) < 60 ||
    Number(policy.freshSeconds) > 3600 ||
    (policy.onboarding !== "manual" && policy.onboarding !== "integration")
  ) throw new Error("Invalid security policy.");
  return {
    requireMfa: policy.requireMfa,
    sensitiveActions: [...new Set(policy.sensitiveActions as string[])],
    freshSeconds: Number(policy.freshSeconds),
    onboarding: policy.onboarding,
  };
}

function requireDatabase() {
  const database = securityDatabase();
  if (!database) throw new Error("The independent security database is not configured.");
  return database;
}

function encryptionKey(): Buffer {
  const key = Buffer.from(process.env.PERMINISTER_MFA_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("The MFA encryption key must contain 32 bytes.");
  return key;
}

function encryptSecret(secret: Buffer, subjectId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(subjectId));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

function decryptSecret(encoded: string, subjectId: string): Buffer {
  const bytes = Buffer.from(encoded, "base64");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(subjectId));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

function base32(bytes: Buffer): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

function matchingStep(secret: Buffer, code: string, lastStep: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(Date.now() / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= lastStep) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", secret).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const expected = String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return step;
  }
  return null;
}

function recoveryHash(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export async function consumeSecurityPasswordAttempt(subjectId: string, purpose: string): Promise<boolean> {
  if (!(await securityLedgerInitialized())) return false;
  const result = await requireDatabase().query(
    `INSERT INTO perminister_security_attempts (bucket, attempts, window_ends_at)
     VALUES ($1, 1, clock_timestamp() + interval '15 minutes')
     ON CONFLICT (bucket) DO UPDATE SET
       attempts = CASE WHEN perminister_security_attempts.window_ends_at <= clock_timestamp()
         THEN 1 ELSE perminister_security_attempts.attempts + 1 END,
       window_ends_at = CASE WHEN perminister_security_attempts.window_ends_at <= clock_timestamp()
         THEN clock_timestamp() + interval '15 minutes' ELSE perminister_security_attempts.window_ends_at END
     WHERE perminister_security_attempts.window_ends_at <= clock_timestamp()
       OR perminister_security_attempts.attempts < 10
     RETURNING bucket`,
    [`${purpose}:${subjectId}`],
  );
  return Boolean(result.rowCount);
}

export async function getClientSecurityPolicy(clientId: string, required = false): Promise<ClientSecurityPolicy> {
  const database = securityDatabase();
  if (!database) {
    if (required) throw new Error("The independent security database is not configured.");
    return { ...DEFAULT_SECURITY_POLICY, sensitiveActions: [] };
  }
  const result = await database.query<{ policy: unknown }>(
    "SELECT policy FROM perminister_security_policies WHERE client_id = $1",
    [clientId],
  );
  if ((result.rows[0] || required) && !(await securityLedgerInitialized())) {
    throw new Error("The security ledger is not initialized.");
  }
  if (!result.rows[0] && required) throw new Error("The client security policy is unavailable.");
  return result.rows[0] ? parseSecurityPolicy(result.rows[0].policy) : { ...DEFAULT_SECURITY_POLICY, sensitiveActions: [] };
}

export async function saveClientSecurityPolicy(
  clientId: string, productId: string, organizationId: string, value: unknown, actorId: string,
): Promise<void> {
  const policy = parseSecurityPolicy(value);
  if (!(await securityLedgerInitialized())) throw new Error("Initialize the security ledger first.");
  encryptionKey();
  const client = await requireDatabase().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 2))", [clientId]);
    const previous = await client.query<{ policy: unknown }>(
      "SELECT policy FROM perminister_security_policies WHERE client_id = $1", [clientId],
    );
    await client.query(
      `INSERT INTO perminister_security_policies (client_id, product_id, organization_id, policy) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (client_id) DO UPDATE SET product_id = EXCLUDED.product_id,
         organization_id = EXCLUDED.organization_id, policy = EXCLUDED.policy`,
      [clientId, productId, organizationId, JSON.stringify(policy)],
    );
    await client.query(
      `INSERT INTO perminister_security_policy_audit
       (event_id, client_id, actor_subject_id, previous_policy, next_policy)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
      [randomUUID(), clientId, actorId, previous.rows[0] ? JSON.stringify(previous.rows[0].policy) : null, JSON.stringify(policy)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updatePolicyPublisher(clientId: string, organizationId: string): Promise<void> {
  const database = securityDatabase();
  if (!database || !(await securityLedgerInitialized())) return;
  await database.query(
    "UPDATE perminister_security_policies SET organization_id = $2 WHERE client_id = $1",
    [clientId, organizationId],
  );
}

export async function getMfaProof(sessionId: string, clientId: string): Promise<string | null> {
  const database = securityDatabase();
  if (!database) return null;
  const result = await database.query<{ verified_at: Date }>(
    `SELECT verified_at FROM perminister_security_proofs
     WHERE browser_session_id = $1 AND client_id = $2`,
    [sessionId, clientId],
  );
  return result.rows[0]?.verified_at.toISOString() ?? null;
}

export function isFreshMfa(proof: string | null | undefined, seconds: number): boolean {
  const age = proof ? Date.now() - Date.parse(proof) : NaN;
  return Number.isFinite(age) && age >= 0 && age <= seconds * 1000;
}

export async function beginMfaEnrollment(sessionId: string, subjectId: string): Promise<string> {
  const database = requireDatabase();
  if (!(await securityLedgerInitialized())) throw new Error("Initialize the security ledger first.");
  const secret = randomBytes(20);
  const result = await database.query(
    `INSERT INTO perminister_security_enrollments
       (browser_session_id, subject_id, encrypted_secret, expires_at)
     SELECT $1, $2, $3, clock_timestamp() + interval '10 minutes'
     WHERE NOT EXISTS (SELECT 1 FROM perminister_security_factors WHERE subject_id = $2)
     ON CONFLICT (browser_session_id) DO UPDATE SET
       subject_id = EXCLUDED.subject_id, encrypted_secret = EXCLUDED.encrypted_secret,
       expires_at = EXCLUDED.expires_at, failures = 0`,
    [sessionId, subjectId, encryptSecret(secret, subjectId)],
  );
  if (!result.rowCount) throw new Error("An authenticator is already enrolled.");
  return base32(secret);
}

export async function hasMfaFactor(subjectId: string): Promise<boolean> {
  const result = await requireDatabase().query(
    "SELECT 1 FROM perminister_security_factors WHERE subject_id = $1", [subjectId],
  );
  return Boolean(result.rowCount);
}

export async function verifyMfa(
  sessionId: string,
  subjectId: string,
  clientId: string,
  code: string,
  enroll: boolean,
): Promise<{ recoveryCodes?: string[] } | null> {
  if (!(await securityLedgerInitialized())) throw new Error("Initialize the security ledger first.");
  const client = await requireDatabase().connect();
  try {
    await client.query("BEGIN");
    // Serialize enrollment and verification across all application instances.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subjectId]);
    const factor = await client.query<{
      encrypted_secret: string; recovery_hashes: string[]; last_step: string;
      failures: number; blocked_until: Date | null;
    }>("SELECT * FROM perminister_security_factors WHERE subject_id = $1 FOR UPDATE", [subjectId]);
    let recoveryCodes: string[] | undefined;
    if (enroll) {
      if (factor.rows[0]) throw new Error("An authenticator is already enrolled.");
      const pending = await client.query<{ encrypted_secret: string; failures: number }>(
        `SELECT encrypted_secret, failures FROM perminister_security_enrollments
         WHERE browser_session_id = $1 AND subject_id = $2 AND expires_at > clock_timestamp()
         FOR UPDATE`,
        [sessionId, subjectId],
      );
      if (!pending.rows[0] || pending.rows[0].failures >= 5) throw new Error("Enrollment expired.");
      const step = matchingStep(decryptSecret(pending.rows[0].encrypted_secret, subjectId), code, -1);
      if (step === null) {
        await client.query(
          "UPDATE perminister_security_enrollments SET failures = failures + 1 WHERE browser_session_id = $1",
          [sessionId],
        );
        await client.query("COMMIT");
        return null;
      }
      recoveryCodes = Array.from({ length: 10 }, () => randomBytes(16).toString("hex"));
      await client.query(
        `INSERT INTO perminister_security_factors
         (subject_id, encrypted_secret, recovery_hashes, last_step) VALUES ($1, $2, $3, $4)`,
        [subjectId, pending.rows[0].encrypted_secret, recoveryCodes.map(recoveryHash), step],
      );
      await client.query("DELETE FROM perminister_security_enrollments WHERE subject_id = $1", [subjectId]);
    } else {
      const current = factor.rows[0];
      if (!current || (current.blocked_until && current.blocked_until.getTime() > Date.now())) {
        await client.query("ROLLBACK");
        return null;
      }
      const step = matchingStep(
        decryptSecret(current.encrypted_secret, subjectId), code, Number(current.last_step),
      );
      const digest = /^[a-f0-9]{32}$/.test(code) ? recoveryHash(code) : "";
      const recovery = digest && current.recovery_hashes.includes(digest);
      if (step === null && !recovery) {
        await client.query(
          `UPDATE perminister_security_factors SET failures = failures + 1,
           blocked_until = CASE WHEN failures + 1 >= 5 THEN clock_timestamp() + interval '15 minutes'
             ELSE blocked_until END WHERE subject_id = $1`,
          [subjectId],
        );
        await client.query("COMMIT");
        return null;
      }
      await client.query(
        `UPDATE perminister_security_factors SET last_step = $2, recovery_hashes = $3,
         failures = 0, blocked_until = NULL WHERE subject_id = $1`,
        [subjectId, step ?? current.last_step, current.recovery_hashes.filter((hash) => hash !== digest)],
      );
    }
    await client.query(
      `INSERT INTO perminister_security_proofs (browser_session_id, client_id, verified_at)
       VALUES ($1, $2, clock_timestamp()) ON CONFLICT (browser_session_id, client_id)
       DO UPDATE SET verified_at = EXCLUDED.verified_at`,
      [sessionId, clientId],
    );
    await client.query("COMMIT");
    return recoveryCodes ? { recoveryCodes } : {};
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
