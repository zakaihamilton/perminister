import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthObjectClient } from "../../src/lib/auth/storage/object-client";
import { ProtectedAuthObjects, type AuthorityObject, type SecurityAuthority } from "../../src/lib/auth/storage/protected-objects";
import { authorityObjectKey, SECURITY_MANIFEST_KEY, securityKeyCheck } from "../../src/lib/auth/storage/security-state-format.mjs";

vi.mock("server-only", () => ({}));

class Primary implements AuthObjectClient {
  values = new Map<string, unknown>();
  failWrite = false;
  async checkReadiness() {}
  assertWritable() {}
  async readJson<T>(key: string): Promise<T | null> { return structuredClone((this.values.get(key) as T) ?? null); }
  async writeJson(key: string, value: unknown) {
    if (this.failWrite) throw new Error("primary unavailable");
    this.values.set(key, structuredClone(value));
  }
  async deleteObjectAtKey(key: string) { this.values.delete(key); }
  async listKeys(prefix: string) { return [...this.values.keys()].filter((key) => key.startsWith(prefix)); }
  async listCommonPrefixes() { return []; }
}

class Authority implements SecurityAuthority {
  values = new Map<string, AuthorityObject>();
  counter = 0;
  failCommit = false;
  async read(key: string) { return structuredClone(this.values.get(key) ?? null); }
  async listKeys(prefix: string) { return [...this.values.keys()].filter((key) => key.startsWith(prefix)); }
  async listEntries(prefix: string) {
    return (await this.listKeys(prefix)).map((key) => ({ key, etag: this.values.get(key)!.etag }));
  }
  async compareAndSwap(key: string, value: unknown, etag: string | null) {
    if ((this.values.get(key)?.etag ?? null) !== etag) throw new Error("conflict");
    if (this.failCommit && (value as { state?: string }).state === "committed") throw new Error("authority unavailable");
    const next = String(++this.counter);
    this.values.set(key, { value: structuredClone(value), etag: next });
    return next;
  }
}

const writerId = "11111111-1111-4111-8111-111111111111";

describe("independent recovery state", () => {
  let primary: Primary;
  let authority: Authority;
  let key: Buffer;
  let guarded: ProtectedAuthObjects;
  beforeEach(async () => {
    primary = new Primary(); authority = new Authority(); key = randomBytes(32);
    await authority.compareAndSwap(SECURITY_MANIFEST_KEY, { version: 1, state: "ready", keyCheck: securityKeyCheck(key), writerId }, null);
    guarded = new ProtectedAuthObjects(primary, authority, key, writerId);
  });

  it("preserves current records and rejects restored revoked sessions and consumed codes", async () => {
    await guarded.writeJson("sessions/a.json", { active: true });
    await guarded.writeJson("mfa/factor.json", { codes: ["one", "two"] });
    const old = structuredClone(primary.values);
    await guarded.writeJson("sessions/a.json", { active: false });
    await guarded.writeJson("mfa/factor.json", { codes: ["two"] });
    await guarded.writeJson("sessions/b.json", { active: true });
    primary.values = old;
    await expect(guarded.readJson("sessions/a.json")).rejects.toThrow("differs");
    await expect(guarded.readJson("mfa/factor.json")).rejects.toThrow("differs");
    await expect(guarded.readJson("sessions/b.json")).rejects.toThrow("differs");
  });

  it("rejects resurrection of deleted objects and untracked restored records", async () => {
    await guarded.writeJson("api-keys/a.json", { active: true });
    await guarded.deleteObjectAtKey("api-keys/a.json");
    primary.values.set("api-keys/a.json", { active: true });
    primary.values.set("sessions/unknown.json", { active: true });
    await expect(guarded.readJson("api-keys/a.json")).rejects.toThrow("differs");
    await expect(guarded.readJson("sessions/unknown.json")).rejects.toThrow("differs");
    await expect(guarded.writeJson("api-keys/a.json", { active: true })).rejects.toThrow("differs");
  });

  it("denies access after an interrupted write or failed commit", async () => {
    await guarded.writeJson("sessions/a.json", { active: true });
    primary.failWrite = true;
    await expect(guarded.writeJson("sessions/a.json", { active: false })).rejects.toThrow();
    await expect(guarded.readJson("sessions/a.json")).rejects.toThrow("differs");
    const pending = await authority.read(authorityObjectKey(key, "sessions/a.json"));
    expect(pending?.value).toMatchObject({ state: "pending" });
    primary.failWrite = false;
    await expect(guarded.writeJson("sessions/a.json", { active: true })).rejects.toThrow("differs");
    authority.failCommit = true;
    await expect(guarded.writeJson("sessions/b.json", { active: true })).rejects.toThrow();
    await expect(guarded.readJson("sessions/b.json")).rejects.toThrow("differs");
  });

  it("fails closed for a missing manifest, wrong key or concurrent authority update", async () => {
    const wrongKey = new ProtectedAuthObjects(primary, authority, randomBytes(32));
    await expect(wrongKey.readJson("sessions/a.json")).rejects.toThrow("not ready");
    authority.values.delete(SECURITY_MANIFEST_KEY);
    await expect(guarded.checkReadiness()).rejects.toThrow("not ready");
    await expect(guarded.writeJson("sessions/a.json", {})).rejects.toThrow("not ready");
    await authority.compareAndSwap("test", {}, null);
    await expect(authority.compareAndSwap("test", {}, null)).rejects.toThrow("conflict");
  });

  it("keeps current sessions usable and leaves informational activity outside the authority", async () => {
    await guarded.writeJson("sessions/a.json", { expiresAt: "unchanged", active: true });
    await guarded.writeJson("activity/events/a.json", { event: true });
    expect(await guarded.readJson("sessions/a.json")).toEqual({ expiresAt: "unchanged", active: true });
    expect(await guarded.readJson("activity/events/a.json")).toEqual({ event: true });
    expect(await authority.read(authorityObjectKey(key, "activity/events/a.json"))).toBeNull();
  });

  it("rejects incomplete and resurrected listings after a restore", async () => {
    await guarded.writeJson("policies/a.json", { requireMfa: true });
    await guarded.writeJson("policies/nested/b.json", { requireMfa: true });
    expect(await guarded.listCommonPrefixes("policies/")).toEqual(["policies/nested/"]);
    primary.values.delete("policies/a.json");
    await expect(guarded.listKeys("policies/")).rejects.toThrow("differs");
    await guarded.deleteObjectAtKey("policies/nested/b.json");
    primary.values.set("policies/a.json", { requireMfa: true });
    primary.values.set("policies/nested/b.json", { requireMfa: true });
    await expect(guarded.listCommonPrefixes("policies/")).rejects.toThrow("differs");
  });

  it("reuses listing records only while their listed ETags remain unchanged", async () => {
    await guarded.writeJson("policies/a.json", { requireMfa: true });
    await guarded.writeJson("policies/b.json", { requireMfa: false });
    await guarded.writeJson("policies/deleted.json", { requireMfa: true });
    await guarded.deleteObjectAtKey("policies/deleted.json");
    const reads = vi.spyOn(authority, "read");
    expect(await guarded.listKeys("policies/")).toEqual(["policies/a.json", "policies/b.json"]);
    reads.mockClear();
    expect(await guarded.listKeys("policies/")).toEqual(["policies/a.json", "policies/b.json"]);
    expect(reads.mock.calls.map(([path]) => path)).toEqual([SECURITY_MANIFEST_KEY]);
    await guarded.writeJson("policies/a.json", { requireMfa: false });
    reads.mockClear();
    await guarded.listKeys("policies/");
    expect(reads.mock.calls.map(([path]) => path)).toEqual([
      SECURITY_MANIFEST_KEY, authorityObjectKey(key, "policies/a.json"),
    ]);
    primary.values.delete("policies/a.json");
    await expect(guarded.listKeys("policies/")).rejects.toThrow("differs");
  });

  it("rejects pending values in cached listings and on direct reads", async () => {
    await guarded.writeJson("policies/a.json", { requireMfa: true });
    await guarded.listKeys("policies/");
    primary.failWrite = true;
    await expect(guarded.writeJson("policies/a.json", { requireMfa: false })).rejects.toThrow();
    await expect(guarded.listKeys("policies/")).rejects.toThrow("differs");
    await expect(guarded.readJson("policies/a.json")).rejects.toThrow("differs");
  });

  it("fences stale writers while allowing readers to validate current records", async () => {
    await guarded.writeJson("sessions/a.json", { active: true });
    const manifest = (await authority.read(SECURITY_MANIFEST_KEY))!;
    await authority.compareAndSwap(SECURITY_MANIFEST_KEY, {
      ...(manifest.value as object), writerId: "22222222-2222-4222-8222-222222222222",
    }, manifest.etag);
    await expect(guarded.writeJson("sessions/a.json", { active: false })).rejects.toThrow("current recovery security writer");
    const reader = new ProtectedAuthObjects(primary, authority, key);
    expect(await reader.readJson("sessions/a.json")).toEqual({ active: true });
    await expect(reader.deleteObjectAtKey("sessions/a.json")).rejects.toThrow("current recovery security writer");
  });

  it("reserves the recovery folder and hides it from primary listings", async () => {
    primary.values.set("perminister-recovery/v1/manifest.json", { state: "ready" });
    await guarded.writeJson("sessions/a.json", { active: true });
    expect(await guarded.listKeys("")).toEqual(["sessions/a.json"]);
    await expect(guarded.readJson("perminister-recovery/v1/manifest.json")).rejects.toThrow("reserved");
    await expect(guarded.writeJson("perminister-recovery/v1/manifest.json", {})).rejects.toThrow("reserved");
    await expect(guarded.deleteObjectAtKey("perminister-recovery/v1/manifest.json")).rejects.toThrow("reserved");
  });
});
