import { requireConsumerJsonRequest } from "@/lib/auth/consumer-route";
import { isOrganizationId } from "@/lib/auth/consumer-policy";
import { isJsonObject, noStoreJsonResponse } from "@/lib/auth/http";
import { revokeConsumerSubjectSessions } from "@/lib/auth/service/consumer-members";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireConsumerJsonRequest(request, 4096, { resourceScope: "sessions:revoke" });
  if (auth instanceof Response) return auth;
  const { body } = auth;
  if (!isJsonObject(body) || !isOrganizationId(body.organizationId) || typeof body.subjectId !== "string" ||
    (body.sessionId !== undefined && (typeof body.sessionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.sessionId)))) {
    return noStoreJsonResponse({ error: "Provide organizationId, subjectId and optionally sessionId." }, 400);
  }
  try {
    await revokeConsumerSubjectSessions(
      auth.current.subject.subjectId, auth.client.productId, body.organizationId.toLowerCase(),
      body.subjectId, body.sessionId as string | undefined,
    );
    return noStoreJsonResponse({
      revoked: true, scope: body.sessionId !== undefined ? "session" : "product", completedAt: new Date().toISOString(),
    });
  } catch {
    return noStoreJsonResponse({ error: "Revocation was denied or the record was not found." }, 403);
  }
}
