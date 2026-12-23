import "server-only";

import { createHash } from "node:crypto";
import type { ConsumerSelfServiceProjectPolicy } from "./consumer-policy";
import type { SubjectId } from "./domain";

const SIGNUP_STATUS_CACHE_TTL_MS = 5_000;

// Coalesce public registration traffic so each warm process checks the product endpoint at most once per TTL.
const signupStatusCache = new Map<string, { open: boolean; expiresAt: number }>();
const signupStatusRequests = new Map<string, Promise<boolean>>();

export function selfServiceProjectResourceId(
  policy: ConsumerSelfServiceProjectPolicy,
  subjectId: SubjectId,
): string {
  const suffix = createHash("sha256").update(subjectId).digest("hex").slice(0, 24);
  return `${policy.resourceIdPrefix}-${suffix}`;
}

export async function selfServiceProjectSignupsOpen(
  policy: ConsumerSelfServiceProjectPolicy,
): Promise<boolean> {
  const endpoint = process.env[policy.signupsStatusUrlEnvVar]?.trim();
  if (!endpoint) return false;

  let url: URL;
  try {
    url = new URL(endpoint);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      return false;
    }
  } catch {
    return false;
  }

  const cacheKey = url.toString();
  const cached = signupStatusCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.open;
  if (cached) signupStatusCache.delete(cacheKey);

  const inFlight = signupStatusRequests.get(cacheKey);
  if (inFlight) return inFlight;

  const request = (async () => {
    let open = false;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        const value = (await response.json()) as { signupsOpen?: unknown };
        open = value.signupsOpen === true;
      }
    } catch {
      open = false;
    }

    signupStatusCache.set(cacheKey, {
      open,
      expiresAt: Date.now() + SIGNUP_STATUS_CACHE_TTL_MS,
    });
    return open;
  })();
  signupStatusRequests.set(cacheKey, request);

  try {
    return await request;
  } finally {
    if (signupStatusRequests.get(cacheKey) === request) {
      signupStatusRequests.delete(cacheKey);
    }
  }
}
