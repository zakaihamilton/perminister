import {
  isJsonObject, isJsonRequest, isSameOriginBrowserRequest, noStoreJsonResponse, readBoundedJson,
} from "@/lib/auth/http";
import { beginMfaEnrollment, consumeSecurityPasswordAttempt, hasMfaFactor, verifyMfa } from "@/lib/auth/security/mfa";
import { getCurrentSession } from "@/lib/auth/service";
import { getConsumerClientRecord } from "@/lib/auth/service/consumer-clients";
import { verifyPassword } from "@/lib/auth/service/passwords";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginBrowserRequest(request) || !isJsonRequest(request)) {
    return noStoreJsonResponse({ error: "Forbidden." }, 403);
  }
  try {
    const current = await getCurrentSession();
    if (!current) return noStoreJsonResponse({ error: "Sign in required." }, 401);
    const body = await readBoundedJson(request, 4096);
    if (!isJsonObject(body) || typeof body.clientId !== "string") {
      return noStoreJsonResponse({ error: "Invalid request." }, 400);
    }
    const client = await getConsumerClientRecord(body.clientId);
    if (!client || client.status !== "active") {
      return noStoreJsonResponse({ error: "Invalid client." }, 400);
    }
    if (body.operation === "begin") {
      if (typeof body.password !== "string" || body.password.length > 256 ||
        !(await consumeSecurityPasswordAttempt(current.subject.subjectId, "mfa-enroll")) ||
        !(await verifyPassword(body.password, current.subject.passwordCredential)) ||
        await hasMfaFactor(current.subject.subjectId)) {
        return noStoreJsonResponse({ error: "Verification failed." }, 403);
      }
      const secret = await beginMfaEnrollment(current.session.sessionId, current.subject.subjectId);
      return noStoreJsonResponse({ secret });
    }
    if ((body.operation !== "enroll" && body.operation !== "verify") ||
      typeof body.code !== "string" || body.code.length > 32) {
      return noStoreJsonResponse({ error: "Invalid request." }, 400);
    }
    const result = await verifyMfa(
      current.session.sessionId, current.subject.subjectId, client.consumerClientId,
      body.code.trim(), body.operation === "enroll",
    );
    return result
      ? noStoreJsonResponse({ verified: true, ...result })
      : noStoreJsonResponse({ error: "Invalid or expired code." }, 403);
  } catch {
    return noStoreJsonResponse({ error: "Verification is unavailable." }, 503);
  }
}
