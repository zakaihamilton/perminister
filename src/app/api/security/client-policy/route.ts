import { isJsonObject, noStoreJsonResponse } from "@/lib/auth/http";
import { readSecurityBrowserRequest } from "@/lib/auth/security/browser-request";
import { consumeSecurityPasswordAttempt, hasMfaFactor, verifyMfa } from "@/lib/auth/security/mfa";
import { verifyPassword } from "@/lib/auth/service/passwords";
import { manageConsumerClientSecurityPolicy, PolicySavedReconciliationError } from "@/lib/auth/service/consumer-clients";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  try {
    const context = await readSecurityBrowserRequest(request, 16_384);
    if (context instanceof Response) return context;
    const { current, body } = context;
    if (!isJsonObject(body) || typeof body.organizationId !== "string" ||
      typeof body.productId !== "string" || typeof body.clientId !== "string") {
      return noStoreJsonResponse({ error: "Invalid request." }, 400);
    }
    const args = [
      current.subject.subjectId, body.organizationId, body.productId, body.clientId,
    ] as const;
    // Check management rights before processing credentials.
    const existing = await manageConsumerClientSecurityPolicy(...args);
    if (body.policy === undefined) return noStoreJsonResponse({ policy: existing });
    if (typeof body.password !== "string" || body.password.length > 256 ||
      !(await consumeSecurityPasswordAttempt(current.subject.subjectId, "security-policy")) ||
      !(await verifyPassword(body.password, current.subject.passwordCredential))) {
      return noStoreJsonResponse({ error: "Verification failed." }, 403);
    }
    if (await hasMfaFactor(current.subject.subjectId)) {
      if (typeof body.code !== "string" ||
        !(await verifyMfa(current.session.sessionId, current.subject.subjectId, body.clientId, body.code, false))) {
        return noStoreJsonResponse({ error: "An authenticator or recovery code is required." }, 403);
      }
    } else if (existing.requireMfa || existing.sensitiveActions.length) {
      return noStoreJsonResponse({ error: "Enroll an authenticator before changing this policy." }, 403);
    }
    const policy = await manageConsumerClientSecurityPolicy(...args, body.policy);
    return noStoreJsonResponse({ policy });
  } catch (error) {
    if (error instanceof PolicySavedReconciliationError) {
      return noStoreJsonResponse({ error: error.message, code: "policy_saved_reconciliation_required" }, 503);
    }
    return noStoreJsonResponse({ error: "Security settings are unavailable or access was denied." }, 503);
  }
}
