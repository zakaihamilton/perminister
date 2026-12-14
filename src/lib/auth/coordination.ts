import "server-only";

import { createHash, createHmac } from "node:crypto";
import { isIP } from "node:net";
import { lastValidForwardedIp } from "@/lib/client-ip";
import { assertOpaqueId } from "./domain";
import { storageBackendFromEnv } from "./storage/object-client";
import { postgresObjectClientFromEnv } from "./storage/postgres-client";

const LOOKUP_WINDOW_MS = 60 * 1000;
const LOOKUP_LIMIT = 10;
const RECOVERY_WINDOW_MS = 60 * 60 * 1000;
const RECOVERY_EMAIL_LIMIT = 3;
const RECOVERY_REQUESTER_LIMIT = 30;
const MAX_RECOVERY_BUCKETS = 10_000;

const localLocks = new Map<string, Promise<void>>();
const localLookupWindows = new Map<string, { startedAt: number; count: number }>();
const localRecoveryWindows = new Map<string, { timestamps: number[] }>();

async function withLocalLock<Result>(
  key: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  const previous = localLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  localLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (localLocks.get(key) === current) localLocks.delete(key);
  }
}

/** Serializes organization operations in this process only. */
export function withOrganizationMutationLock<Result>(
  organizationId: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  assertOpaqueId(organizationId);
  return withLocalLock(`perminister:organization-lock:${organizationId}`, operation);
}

/** Limits product lookups per organization, member, and app process. */
export async function consumeProductLookupRateLimit(
  organizationId: string,
  subjectId: string,
): Promise<boolean> {
  assertOpaqueId(organizationId);
  assertOpaqueId(subjectId);
  if (storageBackendFromEnv() === "postgres") {
    return postgresObjectClientFromEnv().consumeRateLimit(
      "product-lookup",
      persistentRateLimitDigest("product-lookup", `${organizationId}:${subjectId}`),
      LOOKUP_LIMIT,
      LOOKUP_WINDOW_MS,
    );
  }
  const now = Date.now();
  const window = Math.floor(now / LOOKUP_WINDOW_MS);
  const key = `perminister:product-lookup:${organizationId}:${subjectId}:${window}`;
  const current = localLookupWindows.get(key);
  if (!current || now - current.startedAt >= LOOKUP_WINDOW_MS) {
    localLookupWindows.set(key, { startedAt: now, count: 1 });
  } else if (current.count >= LOOKUP_LIMIT) {
    return false;
  } else {
    current.count += 1;
  }

  if (localLookupWindows.size > 500) {
    for (const [windowKey, value] of localLookupWindows) {
      if (now - value.startedAt >= LOOKUP_WINDOW_MS) localLookupWindows.delete(windowKey);
    }
  }
  return true;
}

const SELF_HOSTED_PROXY_IP_HEADERS = new Set([
  "cf-connecting-ip",
  "x-real-ip",
  "true-client-ip",
  "x-forwarded-for",
]);

function firstValidIpFromHeader(requestHeaders: Headers, name: string): string | null {
  const raw = requestHeaders.get(name);
  if (!raw) return null;
  if (name === "x-forwarded-for") return lastValidForwardedIp(raw);
  const address = raw.split(",")[0]?.trim();
  return address && isIP(address) ? address : null;
}

function trustsWriteProxyClientIp(): boolean {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE === "self-hosted") return false;
  if (process.env.VERCEL === "1") return false;
  return (
    process.env.PERMINISTER_WRITER_MODE === "true" ||
    process.env.NODE_ENV === "production" ||
    process.env.NODE_ENV === "test"
  );
}

/**
 * Returns a best-effort caller key from the proxy headers commonly set by app hosts.
 * The email limit below still applies when a deployment does not provide a client IP.
 */
export function passwordRecoveryRequesterKey(requestHeaders: Headers): string | null {
  if (process.env.PERMINISTER_DEPLOYMENT_PROFILE === "self-hosted") {
    const configuredHeader = process.env.PERMINISTER_TRUSTED_PROXY_HEADER?.trim().toLowerCase();
    if (configuredHeader && SELF_HOSTED_PROXY_IP_HEADERS.has(configuredHeader)) {
      const address = firstValidIpFromHeader(requestHeaders, configuredHeader);
      if (address) return `ip:${address}`;
    }
    const forwardedAddress = lastValidForwardedIp(requestHeaders.get("x-forwarded-for"));
    return forwardedAddress ? `ip:${forwardedAddress}` : null;
  }

  const candidateHeaders = trustsWriteProxyClientIp()
    ? ["x-perminister-client-ip", "x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip"]
    : ["x-vercel-forwarded-for", "cf-connecting-ip", "x-real-ip"];

  for (const name of candidateHeaders) {
    const address = firstValidIpFromHeader(requestHeaders, name);
    if (address) return `ip:${address}`;
  }

  const forwardedAddress = lastValidForwardedIp(requestHeaders.get("x-forwarded-for"));
  if (forwardedAddress) return `ip:${forwardedAddress}`;
  return null;
}

function recoveryBucketKey(namespace: string, value: string): string {
  const digest = createHash("sha256").update(value).digest("hex");
  return `perminister:password-recovery:${namespace}:${digest}`;
}

/**
 * Limits recovery requests by address and, when available, by caller. This is process-local;
 * deployments using the Spaces store must run a single writer process.
 */
export async function consumePasswordRecoveryRateLimit(
  email: string,
  requesterKey?: string | null,
  requesterLimit = RECOVERY_REQUESTER_LIMIT,
): Promise<boolean> {
  if (storageBackendFromEnv() === "postgres") {
    const charges = [
      {
        namespace: "recovery-email",
        digest: persistentRateLimitDigest("recovery-email", email.trim().toLowerCase()),
        limit: RECOVERY_EMAIL_LIMIT,
        windowMs: RECOVERY_WINDOW_MS,
      },
      ...(requesterKey?.trim()
        ? [
            {
              namespace: "recovery-requester",
              digest: persistentRateLimitDigest("recovery-requester", requesterKey.trim()),
              limit: requesterLimit,
              windowMs: RECOVERY_WINDOW_MS,
            },
          ]
        : []),
    ];
    return postgresObjectClientFromEnv().consumeRateLimits(charges);
  }
  const now = Date.now();
  const keys = [recoveryBucketKey("email", email.trim().toLowerCase())];
  if (requesterKey?.trim()) keys.push(recoveryBucketKey("requester", requesterKey.trim()));

  const activeAttempts = keys.map((key) =>
    (localRecoveryWindows.get(key)?.timestamps ?? []).filter(
      (timestamp) => now - timestamp < RECOVERY_WINDOW_MS,
    ),
  );
  if (
    activeAttempts.some(
      (timestamps, index) =>
        timestamps.length >= (index === 0 ? RECOVERY_EMAIL_LIMIT : requesterLimit),
    )
  ) {
    return false;
  }

  const missingKeys = keys.filter((key) => !localRecoveryWindows.has(key));
  if (localRecoveryWindows.size + missingKeys.length > MAX_RECOVERY_BUCKETS) {
    for (const [key, bucket] of localRecoveryWindows) {
      if (bucket.timestamps.every((timestamp) => now - timestamp >= RECOVERY_WINDOW_MS)) {
        localRecoveryWindows.delete(key);
      }
    }
    for (const [key, bucket] of localRecoveryWindows) {
      if (localRecoveryWindows.size + missingKeys.length <= MAX_RECOVERY_BUCKETS) break;
      if (key.includes(":email:") && bucket.timestamps.length < RECOVERY_EMAIL_LIMIT) {
        localRecoveryWindows.delete(key);
      }
    }
    if (
      localRecoveryWindows.size + keys.filter((key) => !localRecoveryWindows.has(key)).length >
      MAX_RECOVERY_BUCKETS
    ) {
      return false;
    }
  }

  keys.forEach((key, index) => {
    localRecoveryWindows.delete(key);
    localRecoveryWindows.set(key, { timestamps: [...activeAttempts[index], now] });
  });
  return true;
}

function persistentRateLimitDigest(namespace: string, value: string): string {
  const secret = process.env.PERMINISTER_IDENTITY_INDEX_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("PERMINISTER_IDENTITY_INDEX_SECRET must contain at least 32 characters");
  }
  return createHmac("sha256", secret).update(`${namespace}\0${value}`).digest("hex");
}
