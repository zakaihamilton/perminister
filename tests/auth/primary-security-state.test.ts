import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthObjectClient } from "../../src/lib/auth/storage/object-client";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/service/persistence", () => ({ store: () => mocks.store }));

import { SpacesAuthStore } from "../../src/lib/auth/storage/spaces";
import {
  beginMfaEnrollment, consumeSecurityPasswordAttempt, getClientSecurityPolicy, getMfaProof,
  parseSecurityPolicy, saveClientSecurityPolicy, verifyMfa,
} from "../../src/lib/auth/security/mfa";

const subject = "11111111-1111-4111-8111-111111111111";
const session = "22222222-2222-4222-8222-222222222222";
const client = "33333333-3333-4333-8333-333333333333";
const organization = "44444444-4444-4444-8444-444444444444";

class MemoryObjects implements AuthObjectClient {
  objects = new Map<string, unknown>();
  async checkReadiness() {}
  assertWritable() {}
  async readJson<Value>(key: string): Promise<Value | null> {
    return structuredClone((this.objects.get(key) as Value | undefined) ?? null);
  }
  async writeJson(key: string, value: unknown) {
    this.objects.set(key, structuredClone(value));
  }
  async deleteObjectAtKey(key: string) { this.objects.delete(key); }
  async listKeys(prefix: string) { return [...this.objects.keys()].filter((key) => key.startsWith(prefix)); }
  async listCommonPrefixes() { return []; }
}

function totp(base32: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of base32) {
    value = (value << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe("security state in the primary object store", () => {
  let objects: MemoryObjects;
  beforeEach(() => {
    vi.stubEnv("PERMINISTER_MFA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    objects = new MemoryObjects();
    mocks.store = new SpacesAuthStore({ objectClient: objects, identityIndexSecret: "a".repeat(32) });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("validates opt-in invitation callback settings", () => {
    const policy = { requireMfa: false, sensitiveActions: [], freshSeconds: 300, onboarding: "manual" };
    expect(parseSecurityPolicy(policy)).not.toHaveProperty("invitationApiEnabled");
    expect(parseSecurityPolicy({ ...policy, invitationApiEnabled: true,
      invitationVerificationUri: "https://app.example.test/verify" })).toHaveProperty("invitationVerificationUri", "https://app.example.test/verify");
    expect(() => parseSecurityPolicy({ ...policy, invitationVerificationUri: "https://app.example.test/verify" })).toThrow();
    expect(() => parseSecurityPolicy({ ...policy, invitationApiEnabled: true,
      invitationCallbackUri: "https://app.example.test/complete?next=other" })).toThrow();
    expect(() => parseSecurityPolicy({ ...policy, invitationApiEnabled: true,
      invitationVerificationUri: "https://app.example.test/verify#fragment" })).toThrow();
  });

  it("stores policy and its audit together and refuses a missing managed policy", async () => {
    await expect(getClientSecurityPolicy(client, true)).rejects.toThrow("unavailable");
    const policy = { requireMfa: true, sensitiveActions: ["project.write"], freshSeconds: 300, onboarding: "integration" };
    await saveClientSecurityPolicy(client, "atlas", organization, policy, subject);
    expect(await getClientSecurityPolicy(client, true)).toEqual(policy);
    await saveClientSecurityPolicy(client, "atlas", organization, { ...policy, freshSeconds: 600 }, subject);
    const entry = objects.objects.get("security/app/policies/" + client + ".json") as { audit: unknown[] };
    expect(entry.audit).toHaveLength(2);
  });

  it("fails closed when a managed client's policy is missing", async () => {
    objects.objects.set("consumer-clients/" + client + ".json", {
      kind: "consumer-client", schemaVersion: 1, consumerClientId: client, securityPolicyManaged: true,
    });
    await expect(getClientSecurityPolicy(client)).rejects.toThrow("unavailable");
  });

  it("persists optional account selection and accepts older policies", async () => {
    const policy = { requireMfa: false, sensitiveActions: [], freshSeconds: 300, onboarding: "manual" };
    await saveClientSecurityPolicy(client, "atlas", organization, policy, subject);
    expect(await getClientSecurityPolicy(client, true)).toEqual(policy);
    await saveClientSecurityPolicy(client, "atlas", organization, { ...policy, selectAccountOnSignIn: true }, subject);
    expect((await getClientSecurityPolicy(client, true)).selectAccountOnSignIn).toBe(true);
    await expect(saveClientSecurityPolicy(client, "atlas", organization, { ...policy, selectAccountOnSignIn: "true" }, subject))
      .rejects.toThrow("Invalid security policy");
  });

  it("consumes recovery codes once even for concurrent requests", async () => {
    const secret = await beginMfaEnrollment(session, subject);
    const result = await verifyMfa(session, subject, client, totp(secret), true);
    const code = result?.recoveryCodes?.[0];
    expect(code).toBeDefined();
    const results = await Promise.all([
      verifyMfa(session, subject, client, code!, false),
      verifyMfa(session, subject, client, code!, false),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await getMfaProof(session, client)).toBeTruthy();
    expect(JSON.stringify([...objects.objects.values()])).not.toContain(secret);
    expect(JSON.stringify([...objects.objects.values()])).not.toContain(code);
  });

  it("rejects reuse of an enrollment time step and limits password attempts", async () => {
    const secret = await beginMfaEnrollment(session, subject);
    const code = totp(secret);
    await verifyMfa(session, subject, client, code, true);
    expect(await verifyMfa(session, subject, client, code, false)).toBeNull();
    const attempts = await Promise.all(Array.from({ length: 11 }, () =>
      consumeSecurityPasswordAttempt(subject, "mfa-enroll")));
    expect(attempts.filter(Boolean)).toHaveLength(10);
  });

  it("consumes a code even if writing its proof fails", async () => {
    const secret = await beginMfaEnrollment(session, subject);
    const result = await verifyMfa(session, subject, client, totp(secret), true);
    const code = result!.recoveryCodes![0];
    const write = objects.writeJson.bind(objects);
    objects.writeJson = async (key, value) => {
      if (key.includes("/proofs/")) throw new Error("Unavailable");
      await write(key, value);
    };
    await expect(verifyMfa(session, subject, client, code, false)).rejects.toThrow("Unavailable");
    expect(await verifyMfa(session, subject, client, code, false)).toBeNull();
  });

  it("rejects unsafe state paths and plaintext credential fields", async () => {
    const store = mocks.store as SpacesAuthStore;
    expect(() => store.readSecurityState("../subjects/test.json")).toThrow();
    expect(() => store.writeSecurityState("mfa/factors/" + subject + ".json", { secret: "plaintext" })).toThrow();
  });
});
