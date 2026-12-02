import { consumerServiceError, organizationIdFromRequest, requireConsumerJsonObjectRequest, requireConsumerRequestContext } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { getProductForOrganization, revokeProductInvitation, updateProductInvitationAccessRole } from "@/lib/auth/service";
import { isSystemConceptsProductRole } from "@/lib/auth/system-concepts-roles";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ invitationId: string }> };

export const PATCH = withApiRoutePerformance(
  "PATCH /api/auth/consumer/product-invitations/[invitationId]",
  async function PATCH(request: Request, context: RouteContext) {
    const parsed = await requireConsumerJsonObjectRequest(request, 16 * 1024, "Provide a valid product access role.");
    if (parsed instanceof Response) return parsed;
    const { body, ...auth } = parsed;
    if (auth.client.productId !== "systemconcepts" || typeof body.organizationId !== "string" || typeof body.accessRoleId !== "string") {
      return Response.json({ error: "Provide a valid product access role." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    if (body.organizationId.toLowerCase() !== organizationId) {
      return Response.json({ error: "The organizationId must match the request scope." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const { invitationId } = await context.params;
    try {
      const product = await getProductForOrganization(
        auth.current.subject.subjectId,
        organizationId,
        auth.client.productId,
      );
      if (!isSystemConceptsProductRole(product.accessRoles, body.accessRoleId, auth.client.productId)) {
        return Response.json({ error: "Choose a supported System Concepts product role." }, { status: 400, headers: NO_STORE_HEADERS });
      }
      await updateProductInvitationAccessRole(
        auth.current.subject.subjectId,
        organizationId,
        auth.client.productId,
        invitationId,
        body.accessRoleId,
      );
      return Response.json({ updated: true }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, "Product invitation role could not be updated.");
    }
  },
);

export const DELETE = withApiRoutePerformance(
  "DELETE /api/auth/consumer/product-invitations/[invitationId]",
  async function DELETE(request: Request, context: RouteContext) {
    const auth = await requireConsumerRequestContext(request);
    if (auth instanceof Response) return auth;
    if (auth.client.productId !== "systemconcepts") {
      return Response.json({ error: "Product not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    const { invitationId } = await context.params;
    try {
      await revokeProductInvitation(auth.current.subject.subjectId, organizationId, auth.client.productId, invitationId);
      return Response.json({ cancelled: true }, { headers: NO_STORE_HEADERS });
    } catch (error) {
      return consumerServiceError(error, "Product invitation could not be cancelled.");
    }
  },
);
