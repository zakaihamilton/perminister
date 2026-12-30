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
import { assertOpaqueId } from "../domain";
import { normalizeOAuthUri } from "../oauth-uris";
import { authMutationQueue } from "../mutation-queue";
import { store } from "../service/persistence";

export interface ClientSecurityPolicy {
  requireMfa: boolean;
  selectAccountOnSignIn?: boolean;
  sensitiveActions: string[];
  freshSeconds: number;
  onboarding: "manual" | "integration";
  invitationApiEnabled?: boolean;
  invitationCallbackUri?: string;
  invitationVerificationUri?: string;
}

export const DEFAULT_SECURITY_POLICY: ClientSecurityPolicy = {
  requireMfa: false,
  selectAccountOnSignIn: false,
  sensitiveActions: [],
  freshSeconds: 300,
  onboarding: "manual",
};

export function parseSecurityPolicy(value: unknown): ClientSecurityPolicy {
  if (!value || typeof value !== "object") throw new Error("Invalid security policy.");
  const policy = value as Record<string, unknown>;
  if (
    typeof policy.requireMfa !== "boolean" ||
    (policy.selectAccountOnSignIn !== undefined && typeof policy.selectAccountOnSignIn !== "boolean") ||
    !Array.isArray(policy.sensitiveActions) ||
    policy.sensitiveActions.length > 50 ||
    !policy.sensitiveActions.every(
      (action) => typeof action === "string" && /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(action),
    ) ||
    !Number.isSafeInteger(policy.freshSeconds) ||
    Number(policy.freshSeconds) < 60 ||
    Number(policy.freshSeconds) > 3600 ||
    (policy.onboarding !== "manual" && policy.onboarding !== "integration")
    || (policy.invitationApiEnabled !== undefined && typeof policy.invitationApiEnabled !== "boolean")
    || (policy.invitationCallbackUri !== undefined && typeof policy.invitationCallbackUri !== "string")
    || (policy.invitationVerificationUri !== undefined && typeof policy.invitationVerificationUri !== "string")
  ) throw new Error("Invalid security policy.");
  let invitationCallbackUri: string | undefined;
  let invitationVerificationUri: string | undefined;
  if (typeof policy.invitationCallbackUri === "string" && policy.invitationCallbackUri) {
    invitationCallbackUri = normalizeOAuthUri(policy.invitationCallbackUri, "invitation callback URI");
    const url = new URL(invitationCallbackUri);
    if (url.search || (process.env.NODE_ENV === "production" && url.protocol !== "https:") || !policy.invitationApiEnabled) {
      throw new Error("Enable invitations and use a callback URI without a query.");
    }
  }
  if (typeof policy.invitationVerificationUri === "string" && policy.invitationVerificationUri) {
    invitationVerificationUri = normalizeOAuthUri(policy.invitationVerificationUri, "invitation verification URI");
    const url = new URL(invitationVerificationUri);
    if (url.search || (process.env.NODE_ENV === "production" && url.protocol !== "https:") || !policy.invitationApiEnabled) {
      throw new Error("Enable invitations and use a verification URI without a query.");
    }
  }
  return {
    requireMfa: policy.requireMfa,
    ...(policy.selectAccountOnSignIn !== undefined ? { selectAccountOnSignIn: policy.selectAccountOnSignIn } : {}),
    sensitiveActions: [...new Set(policy.sensitiveActions as string[])],
    freshSeconds: Number(policy.freshSeconds),
    onboarding: policy.onboarding,
    ...(policy.invitationApiEnabled !== undefined ? { invitationApiEnabled: policy.invitationApiEnabled as boolean } : {}),
    ...(invitationCallbackUri ? { invitationCallbackUri } : {}),
    ...(invitationVerificationUri ? { invitationVerificationUri } : {}),
  };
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

type Factor = {
  encryptedFactor: string;
  recoveryHashes: string[];
  lastStep: number;
  failures: number;
  blockedUntil: number;
};
type Enrollment = {
  subjectId: string;
  encryptedFactor: string;
  expiresAt: number;
  failures: number;
};
type PolicyEntry = {
  productId: string;
  organizationId: string;
  policy: ClientSecurityPolicy;
  audit: Array<{ actorSubjectId: string; changedAt: string; previous: ClientSecurityPolicy | null; next: ClientSecurityPolicy }>;
};

function statePath(group: string, id: string): string {
  assertOpaqueId(id);
  return "mfa/" + group + "/" + id + ".json";
}

function proofPath(sessionId: string, clientId: string): string {
  assertOpaqueId(sessionId);
  assertOpaqueId(clientId);
  return "mfa/proofs/" + sessionId + "-" + clientId + ".json";
}

export async function consumeSecurityPasswordAttempt(subjectId: string, purpose: string): Promise<boolean> {
  assertOpaqueId(subjectId);
  if (!/^[a-z-]{1,40}$/.test(purpose)) throw new Error("Invalid attempt purpose.");
  return authMutationQueue.run(async () => {
    const path = "mfa/attempts/" + purpose + "-" + subjectId + ".json";
    const now = Date.now();
    const previous = await store().readSecurityState<{ count: number; until: number }>(path);
    const current = previous && previous.until > now ? previous : { count: 0, until: now + 15 * 60_000 };
    if (current.count >= 10) return false;
    await store().writeSecurityState(path, { ...current, count: current.count + 1 });
    return true;
  });
}

function policyPath(clientId: string): string {
  assertOpaqueId(clientId);
  return "policies/" + clientId + ".json";
}

export async function getClientSecurityPolicy(clientId: string, required = false): Promise<ClientSecurityPolicy> {
  const entry = await store().readSecurityState<PolicyEntry>(policyPath(clientId));
  if (entry) return parseSecurityPolicy(entry.policy);
  if (required) throw new Error("The client security policy is unavailable.");
  const client = await store().readRecord("consumer-client", clientId);
  if (client?.record.securityPolicyManaged || client?.record.securityPolicyPending) {
    throw new Error("The client security policy is unavailable.");
  }
  return { ...DEFAULT_SECURITY_POLICY, sensitiveActions: [] };
}

// A missing managed policy can be repaired by an authorized manager after MFA.
export async function getClientSecurityPolicyForManagement(clientId: string): Promise<ClientSecurityPolicy> {
  const entry = await store().readSecurityState<PolicyEntry>(policyPath(clientId));
  return entry ? parseSecurityPolicy(entry.policy) : {
    ...DEFAULT_SECURITY_POLICY, requireMfa: true, sensitiveActions: [],
  };
}

// Called while holding the auth mutation queue.
export async function saveClientSecurityPolicy(
  clientId: string, productId: string, organizationId: string, value: unknown, actorId: string,
): Promise<void> {
  const policy = parseSecurityPolicy(value);
  encryptionKey();
  const path = policyPath(clientId);
  const previous = await store().readSecurityState<PolicyEntry>(path);
  const audit = [...(previous?.audit ?? []), {
    actorSubjectId: actorId, changedAt: new Date().toISOString(), previous: previous?.policy ?? null, next: policy,
  }];
  await store().writeSecurityState(path, { productId, organizationId, policy, audit } satisfies PolicyEntry);
}

// Called while holding the auth mutation queue.
export async function updatePolicyPublisher(clientId: string, organizationId: string): Promise<void> {
  const path = policyPath(clientId);
  const previous = await store().readSecurityState<PolicyEntry>(path);
  if (previous) await store().writeSecurityState(path, { ...previous, organizationId });
}

export async function getMfaProof(sessionId: string, clientId: string): Promise<string | null> {
  const proof = await store().readSecurityState<{ verifiedAt: string }>(proofPath(sessionId, clientId));
  return proof?.verifiedAt ?? null;
}

export function isFreshMfa(proof: string | null | undefined, seconds: number): boolean {
  const age = proof ? Date.now() - Date.parse(proof) : NaN;
  return Number.isFinite(age) && age >= 0 && age <= seconds * 1000;
}

export async function beginMfaEnrollment(sessionId: string, subjectId: string): Promise<string> {
  return authMutationQueue.run(async () => {
    const factor = statePath("factors", subjectId);
    if (await store().readSecurityState(factor)) throw new Error("An authenticator is already enrolled.");
    const secret = randomBytes(20);
    const enrollment: Enrollment = {
      subjectId, encryptedFactor: encryptSecret(secret, subjectId), expiresAt: Date.now() + 10 * 60_000, failures: 0,
    };
    await store().writeSecurityState(statePath("enrollments", sessionId), enrollment);
    return base32(secret);
  });
}

export async function hasMfaFactor(subjectId: string): Promise<boolean> {
  return Boolean(await store().readSecurityState(statePath("factors", subjectId)));
}

export async function verifyMfa(
  sessionId: string, subjectId: string, clientId: string, code: string, enroll: boolean,
): Promise<{ recoveryCodes?: string[] } | null> {
  // Object storage requires the existing single writer. The queue also coordinates
  // across processes when the primary backend is PostgreSQL.
  return authMutationQueue.run(async () => {
    const factorPath = statePath("factors", subjectId);
    const enrollmentPath = statePath("enrollments", sessionId);
    const targetProof = proofPath(sessionId, clientId);
    const factor = await store().readSecurityState<Factor>(factorPath);
    let recoveryCodes: string[] | undefined;
    if (enroll) {
      if (factor) throw new Error("An authenticator is already enrolled.");
      const pending = await store().readSecurityState<Enrollment>(enrollmentPath);
      if (!pending || pending.subjectId !== subjectId || pending.expiresAt <= Date.now() || pending.failures >= 5) {
        throw new Error("Enrollment expired.");
      }
      const step = matchingStep(decryptSecret(pending.encryptedFactor, subjectId), code, -1);
      if (step === null) {
        await store().writeSecurityState(enrollmentPath, { ...pending, failures: pending.failures + 1 });
        return null;
      }
      recoveryCodes = Array.from({ length: 10 }, () => randomBytes(16).toString("hex"));
      await store().writeSecurityState(factorPath, {
        encryptedFactor: pending.encryptedFactor, recoveryHashes: recoveryCodes.map(recoveryHash),
        lastStep: step, failures: 0, blockedUntil: 0,
      } satisfies Factor);
      await store().deleteSecurityState(enrollmentPath);
    } else {
      if (!factor || factor.blockedUntil > Date.now()) return null;
      const step = matchingStep(decryptSecret(factor.encryptedFactor, subjectId), code, factor.lastStep);
      const digest = /^[a-f0-9]{32}$/.test(code) ? recoveryHash(code) : "";
      const recovery = Boolean(digest && factor.recoveryHashes.includes(digest));
      if (step === null && !recovery) {
        const failures = factor.failures + 1;
        await store().writeSecurityState(factorPath, {
          ...factor, failures, blockedUntil: failures >= 5 ? Date.now() + 15 * 60_000 : factor.blockedUntil,
        });
        return null;
      }
      await store().writeSecurityState(factorPath, {
        ...factor, lastStep: step ?? factor.lastStep,
        recoveryHashes: factor.recoveryHashes.filter((hash) => hash !== digest), failures: 0, blockedUntil: 0,
      });
    }
    // Persist code consumption before issuing proof. A failed proof write consumes
    // the code and fails closed.
    await store().writeSecurityState(targetProof, { verifiedAt: new Date().toISOString() });
    return recoveryCodes ? { recoveryCodes } : {};
  });
}
