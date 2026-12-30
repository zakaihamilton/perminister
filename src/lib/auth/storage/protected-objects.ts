import "server-only";

import { randomUUID } from "node:crypto";
import { mapWithConcurrency } from "../concurrency";
import type { AuthObjectClient } from "./object-client";
import {
  authorityObjectKey,
  authorityListingPrefix,
  equalFingerprint,
  isProtectedObject,
  isSecurityFolderObject,
  SECURITY_MANIFEST_KEY,
  securityFingerprint,
  securityKeyCheck,
  validSecurityWriterId,
} from "./security-state-format.mjs";

export interface AuthorityObject {
  value: unknown;
  etag: string;
}

/** Writes must implement atomic If-Match / If-None-Match semantics. */
export interface SecurityAuthority {
  read(key: string): Promise<AuthorityObject | null>;
  listKeys(prefix: string): Promise<string[]>;
  listEntries?(prefix: string): Promise<{ key: string; etag?: string }[]>;
  compareAndSwap(key: string, value: unknown, etag: string | null): Promise<string>;
}

type Manifest = { version: 1; state: "ready"; keyCheck: string; writerId: string };
type Entry = {
  version: 1;
  objectKey: string;
  revision: number;
  state: "committed" | "pending";
  digest: string | null;
  operationId?: string;
};

function entryFrom(object: AuthorityObject | null, key: string): Entry | null {
  if (!object) return null;
  const value = object.value as Partial<Entry> | null;
  if (!value || value.version !== 1 || value.objectKey !== key || !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 1 || (value.state !== "committed" && value.state !== "pending") ||
    (value.digest !== null && (typeof value.digest !== "string" || !/^[a-f0-9]{64}$/.test(value.digest)))) {
    throw new Error("Recovery security state is invalid.");
  }
  return value as Entry;
}

/**
 * Checks the independent authority before returning primary data. A write first
 * publishes a pending denial, then changes the primary object, then commits.
 * Any interrupted or ambiguous write stays denied until an operator reconciles it.
 */
export class ProtectedAuthObjects implements AuthObjectClient {
  private readonly listingCache = new Map<string, AuthorityObject>();

  constructor(
    private readonly primary: AuthObjectClient,
    private readonly authority: SecurityAuthority,
    private readonly fingerprintKey: Buffer,
    private readonly writerId?: string,
  ) {}

  private async checkManifest(): Promise<Manifest> {
    const object = await this.authority.read(SECURITY_MANIFEST_KEY);
    const manifest = object?.value as Partial<Manifest> | null | undefined;
    if (!manifest || manifest.version !== 1 || manifest.state !== "ready" ||
      typeof manifest.keyCheck !== "string" || !equalFingerprint(manifest.keyCheck, securityKeyCheck(this.fingerprintKey)) ||
      !validSecurityWriterId(manifest.writerId)) {
      throw new Error("Recovery security authority is not ready.");
    }
    return manifest as Manifest;
  }

  private digest(key: string, value: unknown): string | null {
    return value === null ? null : securityFingerprint(this.fingerprintKey, key, value);
  }

  private async assertCurrentWriter(): Promise<void> {
    const manifest = await this.checkManifest();
    if (!this.writerId || this.writerId !== manifest.writerId) {
      throw new Error("This runtime is not the current recovery security writer.");
    }
  }

  private assertCurrent(entry: Entry | null, digest: string | null): void {
    if (!entry ? digest !== null : entry.state !== "committed" || entry.digest !== digest) {
      throw new Error("Primary security state differs from the recovery authority.");
    }
  }

  async checkReadiness(): Promise<void> {
    await Promise.all([this.primary.checkReadiness(), this.checkManifest()]);
  }

  assertWritable(): void { this.primary.assertWritable(); }

  private assertPrimaryKey(key: string): void {
    if (isSecurityFolderObject(key)) throw new Error("The recovery folder is reserved.");
  }

  async readJson<Value>(key: string): Promise<Value | null> {
    this.assertPrimaryKey(key);
    if (!isProtectedObject(key)) return this.primary.readJson<Value>(key);
    await this.checkManifest();
    const value = await this.primary.readJson<Value>(key);
    const object = await this.authority.read(authorityObjectKey(this.fingerprintKey, key));
    this.assertCurrent(entryFrom(object, key), this.digest(key, value));
    return value;
  }

  private async change(key: string, value: unknown | null): Promise<void> {
    this.primary.assertWritable();
    await this.assertCurrentWriter();
    const authorityKey = authorityObjectKey(this.fingerprintKey, key);
    const [current, object] = await Promise.all([
      this.primary.readJson(key), this.authority.read(authorityKey),
    ]);
    const entry = entryFrom(object, key);
    const previousDigest = this.digest(key, current);
    this.assertCurrent(entry, previousDigest);
    const digest = this.digest(key, value);
    if (digest === previousDigest) return;
    const pending: Entry = {
      version: 1, objectKey: key, revision: (entry?.revision ?? 0) + 1,
      state: "pending", digest, operationId: randomUUID(),
    };
    const pendingEtag = await this.authority.compareAndSwap(authorityKey, pending, object?.etag ?? null);
    await this.assertCurrentWriter();
    if (value === null) await this.primary.deleteObjectAtKey(key);
    else await this.primary.writeJson(key, value);
    await this.assertCurrentWriter();
    await this.authority.compareAndSwap(authorityKey, { ...pending, state: "committed" }, pendingEtag);
  }

  async writeJson(key: string, value: unknown): Promise<void> {
    this.assertPrimaryKey(key);
    if (!isProtectedObject(key)) return this.primary.writeJson(key, value);
    if (value === null || value === undefined) throw new Error("Use delete for an absent object.");
    await this.change(key, value);
  }

  async deleteObjectAtKey(key: string): Promise<void> {
    this.assertPrimaryKey(key);
    if (!isProtectedObject(key)) return this.primary.deleteObjectAtKey(key);
    await this.change(key, null);
  }

  async listKeys(prefix: string): Promise<string[]> {
    this.assertPrimaryKey(prefix);
    if (prefix.startsWith("activity/")) return this.primary.listKeys(prefix);
    await this.checkManifest();
    const keys = (await this.primary.listKeys(prefix)).filter((key) => !isSecurityFolderObject(key));
    const present = new Set(keys.filter(isProtectedObject));
    const tracked = new Set<string>();
    const authorityPrefix = authorityListingPrefix(this.fingerprintKey, prefix);
    const authorityEntries = this.authority.listEntries
      ? await this.authority.listEntries(authorityPrefix)
      : (await this.authority.listKeys(authorityPrefix)).map((key) => ({ key, etag: undefined }));
    const records = await mapWithConcurrency(authorityEntries, async ({ key: authorityKey, etag }, index) => {
      const cached = this.listingCache.get(authorityKey);
      if (etag && cached?.etag === etag) return { authorityKey, object: cached };
      const object = await this.authority.read(authorityKey);
      // Only reuse a value when a fresh listing confirms the exact same ETag.
      if (index < 4096 && etag && object?.etag === etag) {
        this.listingCache.delete(authorityKey);
        if (this.listingCache.size >= 4096) this.listingCache.delete(this.listingCache.keys().next().value!);
        this.listingCache.set(authorityKey, object);
      }
      return { authorityKey, object };
    });
    for (const { authorityKey, object } of records) {
      const candidate = object?.value as Partial<Entry> | null | undefined;
      if (!candidate || typeof candidate.objectKey !== "string" ||
        authorityObjectKey(this.fingerprintKey, candidate.objectKey) !== authorityKey) {
        throw new Error("Recovery security state is invalid.");
      }
      if (!candidate.objectKey.startsWith(prefix) || !isProtectedObject(candidate.objectKey)) continue;
      const entry = entryFrom(object, candidate.objectKey)!;
      if (entry.state !== "committed" || (entry.digest !== null) !== present.has(entry.objectKey)) {
        throw new Error("Primary security state differs from the recovery authority.");
      }
      tracked.add(entry.objectKey);
    }
    for (const key of present) {
      if (!tracked.has(key)) throw new Error("Primary security state differs from the recovery authority.");
    }
    return keys;
  }

  async listCommonPrefixes(prefix: string, delimiter = "/"): Promise<string[]> {
    if (!delimiter) return [];
    const prefixes = new Set<string>();
    for (const key of await this.listKeys(prefix)) {
      const index = key.indexOf(delimiter, prefix.length);
      if (index !== -1) prefixes.add(key.slice(0, index + delimiter.length));
    }
    return [...prefixes].sort();
  }
}
