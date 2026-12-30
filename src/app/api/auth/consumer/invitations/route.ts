import { isOrganizationId } from "@/lib/auth/consumer-policy";
import { requireConsumerJsonRequest } from "@/lib/auth/consumer-route";
import { isJsonObject, noStoreJsonResponse } from "@/lib/auth/http";
import { isMailDeliveryConfigured, publicOrigin, sendProductInvitationEmail } from "@/lib/auth/mail";
import { createIntegrationInvitation, InvitationRequestConflict } from "@/lib/auth/service/integration-invitations";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const parsed = await requireConsumerJsonRequest(request, 8192, { resourceScope: "invitations:write" });
  if (parsed instanceof Response) return parsed;
  const { body, client, current } = parsed;
  if (!isJsonObject(body) || !isOrganizationId(body.organizationId) || !isOrganizationId(body.requestId) ||
    typeof body.email !== "string" || body.email.length > 320 ||
    (body.role !== undefined && body.role !== "member" && body.role !== "admin") ||
    (body.accessRoleId !== undefined && (typeof body.accessRoleId !== "string" || body.accessRoleId.length > 128)) ||
    (body.state !== undefined && (typeof body.state !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(body.state)))) {
    return noStoreJsonResponse({ error: "Provide organizationId, requestId, email and a valid role and state." }, 400);
  }
  if (!isMailDeliveryConfigured()) return noStoreJsonResponse({ error: "Email delivery is unavailable." }, 503);
  try {
    const origin = publicOrigin().origin;
    const result = await createIntegrationInvitation({
      actorId: current.subject.subjectId, clientId: client.clientId, productId: client.productId,
      organizationId: body.organizationId.toLowerCase(), requestId: body.requestId.toLowerCase(),
      email: body.email, role: body.role === "admin" ? "admin" : "member",
      accessRoleId: body.accessRoleId as string | undefined, state: body.state as string | undefined,
    }, (email, token, name, role) => sendProductInvitationEmail(email, token, name, role, { origin }));
    return noStoreJsonResponse(result);
  } catch (error) {
    if (error instanceof InvitationRequestConflict) return noStoreJsonResponse({ error: "Invitation request requires reconciliation or a new request ID." }, 409);
    return noStoreJsonResponse({ error: "Invitation could not be created or sent." }, 403);
  }
}
