import "server-only";

import { createHash } from "node:crypto";
import type { ConsumerSelfServiceProjectPolicy } from "./consumer-policy";
import type { SubjectId } from "./domain";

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
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      return false;
    }
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const value = (await response.json()) as { signupsOpen?: unknown };
    return value.signupsOpen === true;
  } catch {
    return false;
  }
}
