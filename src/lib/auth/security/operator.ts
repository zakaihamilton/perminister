import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/** Restricted to an explicitly enabled, self-hosted maintenance runtime. */
export function isSecurityRecoveryOperator(request: Request): boolean {
  const expected = process.env.PERMINISTER_SECURITY_RECOVERY_KEY?.trim();
  const supplied = request.headers.get("x-perminister-security-recovery-key") ?? "";
  if (process.env.PERMINISTER_ALLOW_SECURITY_RECONCILIATION !== "true" ||
    (process.env.PERMINISTER_WRITER_MODE !== "true" &&
      process.env.PERMINISTER_DEPLOYMENT_PROFILE !== "self-hosted") ||
    process.env.VERCEL === "1" || !expected || expected.length < 32 || supplied.length > 512) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(supplied));
}
