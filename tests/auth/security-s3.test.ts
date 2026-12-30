import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { createSecurityS3, SecurityS3Authority } from "../../src/lib/auth/storage/security-s3.mjs";
import { authorityListingPrefix, authorityObjectKey, securityStateKey } from "../../src/lib/auth/storage/security-state-format.mjs";

const env = {
  PERMINISTER_STORAGE_BACKEND: "s3", PERMINISTER_S3_ENDPOINT: "https://storage.example.test",
  PERMINISTER_SECURITY_S3_ACCESS_KEY: "authority-access", PERMINISTER_SECURITY_S3_SECRET_KEY: "authority-secret",
  PERMINISTER_SECURITY_FINGERPRINT_KEY: Buffer.alloc(32, 3).toString("base64"),
  PERMINISTER_SPACES_ACCESS_KEY: "primary-access",
};

describe("recovery S3 adapter", () => {
  it("uses the primary bucket with separate credentials, HTTPS and a valid key", () => {
    const { authority } = createSecurityS3(env, "primary");
    expect(authority).toBeInstanceOf(SecurityS3Authority);
    expect((authority as SecurityS3Authority & { bucket: string }).bucket).toBe("primary");
    expect(() => createSecurityS3({ ...env, PERMINISTER_SECURITY_S3_ACCESS_KEY: "primary-access" }, "primary")).toThrow("separate credentials");
    expect(() => createSecurityS3({ ...env, PERMINISTER_S3_ENDPOINT: "http://storage.example.test" }, "primary")).toThrow();
    expect(() => securityStateKey("invalid")).toThrow();
  });

  it("uses conditional writes and paginates listings", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ ETag: '"one"' })
      .mockResolvedValueOnce({ ETag: '"two"' })
      .mockResolvedValueOnce({ Contents: [{ Key: "a", ETag: '"a"' }], IsTruncated: true, NextContinuationToken: "next" })
      .mockResolvedValueOnce({ Contents: [{ Key: "b" }] });
    const authority = new SecurityS3Authority({ send } as unknown as S3Client, "independent");
    expect(await authority.compareAndSwap("record", { n: 1 }, null)).toBe('"one"');
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
    expect(send.mock.calls[0][0].input.IfNoneMatch).toBe("*");
    await authority.compareAndSwap("record", { n: 2 }, '"one"');
    expect(send.mock.calls[1][0].input.IfMatch).toBe('"one"');
    expect(await authority.listKeys("prefix/")).toEqual(["a", "b"]);
    expect(send.mock.calls[2][0]).toBeInstanceOf(ListObjectsV2Command);
    expect(send.mock.calls[3][0].input.ContinuationToken).toBe("next");
  });

  it("returns listed ETags for safe recovery cache validation", async () => {
    const send = vi.fn().mockResolvedValue({ Contents: [{ Key: "a", ETag: '"a"' }, { Key: "b" }] });
    const authority = new SecurityS3Authority({ send } as unknown as S3Client, "primary");
    expect(await authority.listEntries("prefix/")).toEqual([{ key: "a", etag: '"a"' }, { key: "b", etag: undefined }]);
  });

  it("recognizes missing objects and rejects other read errors", async () => {
    const send = vi.fn().mockRejectedValueOnce({ name: "NoSuchKey" }).mockRejectedValueOnce(new Error("unavailable"));
    const authority = new SecurityS3Authority({ send } as unknown as S3Client, "independent");
    expect(await authority.read("missing")).toBeNull();
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
    await expect(authority.read("unavailable")).rejects.toThrow("unavailable");
  });

  it("narrows authority listings to complete primary directories", () => {
    const key = Buffer.alloc(32, 1);
    const prefix = authorityListingPrefix(key, "orgs/one/products/");
    expect(authorityObjectKey(key, "orgs/one/products/a.json")).toMatch(new RegExp(`^${prefix}`));
    expect(authorityObjectKey(key, "orgs/two/products/a.json").startsWith(prefix)).toBe(false);
    expect(authorityListingPrefix(key, "orgs/one/prod")).toBe(authorityListingPrefix(key, "orgs/one/"));
  });
});
