import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { securityStateKey } from "./security-state-format.mjs";

/** @param {Readonly<Record<string, string | undefined>>} env @param {string} name */
function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

/** @param {Readonly<Record<string, string | undefined>>} env @param {string} primaryBucket */
export function createSecurityS3(env, primaryBucket) {
  const bucket = primaryBucket;
  const spaces = (env.PERMINISTER_STORAGE_BACKEND?.trim().toLowerCase() || "spaces") === "spaces";
  const accessKeyId = required(env, "PERMINISTER_SECURITY_S3_ACCESS_KEY");
  const primaryAccessKeys = [env.PERMINISTER_SPACES_ACCESS_KEY, env.PERMINISTER_S3_ACCESS_KEY];
  if (primaryAccessKeys.some((key) => key?.trim() === accessKeyId)) {
    throw new Error("Recovery security state requires separate credentials.");
  }
  const region = spaces ? required(env, "PERMINISTER_SPACES_REGION") : env.PERMINISTER_S3_REGION?.trim() || "us-east-1";
  const endpoint = new URL(spaces
    ? `https://${region.toLowerCase()}.digitaloceanspaces.com`
    : required(env, "PERMINISTER_S3_ENDPOINT"));
  const local = env.NODE_ENV !== "production" && endpoint.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if ((endpoint.protocol !== "https:" && !local) || endpoint.username || endpoint.password ||
    endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
    throw new Error("Invalid recovery S3 endpoint.");
  }
  const key = securityStateKey(required(env, "PERMINISTER_SECURITY_FINGERPRINT_KEY"));
  const client = new S3Client({
    endpoint: endpoint.origin,
    region,
    forcePathStyle: spaces ? false : env.PERMINISTER_S3_FORCE_PATH_STYLE !== "false",
    credentials: {
      accessKeyId,
      secretAccessKey: required(env, "PERMINISTER_SECURITY_S3_SECRET_KEY"),
    },
    maxAttempts: 3,
  });
  return { authority: new SecurityS3Authority(client, bucket), key };
}

export class SecurityS3Authority {
  /** @param {S3Client} client @param {string} bucket */
  constructor(client, bucket) { this.client = client; this.bucket = bucket; }

  /** @param {string} key */
  async read(key) {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!result.Body || !result.ETag) throw new Error("Recovery object has no body or ETag.");
      return { value: JSON.parse(await result.Body.transformToString()), etag: result.ETag };
    } catch (error) {
      if (error && typeof error === "object" && "name" in error &&
        (error.name === "NoSuchKey" || (error.name === "NotFound" &&
          "$metadata" in error && error.$metadata?.httpStatusCode === 404))) return null;
      throw error;
    }
  }

  /** @param {string} prefix */
  async listKeys(prefix) {
    return (await this.listEntries(prefix)).map((entry) => entry.key);
  }

  /** @param {string} prefix */
  async listEntries(prefix) {
    const entries = [];
    const seen = new Set();
    let token;
    do {
      const page = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket, Prefix: prefix, ContinuationToken: token,
      }));
      for (const item of page.Contents ?? []) if (item.Key) entries.push({ key: item.Key, etag: item.ETag });
      if (!page.IsTruncated) break;
      token = page.NextContinuationToken;
      if (!token || seen.has(token)) throw new Error("Recovery listing did not advance.");
      seen.add(token);
    } while (true);
    return entries;
  }

  /** @param {string} key @param {unknown} value @param {string | null} etag */
  async compareAndSwap(key, value, etag) {
    const result = await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: JSON.stringify(value), ContentType: "application/json",
      CacheControl: "no-store", ...(etag === null ? { IfNoneMatch: "*" } : { IfMatch: etag }),
    }));
    if (!result.ETag) throw new Error("Recovery write did not return an ETag.");
    return result.ETag;
  }
}
