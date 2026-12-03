import { withApiRoutePerformance } from "@/lib/auth/performance";
import {
  removeSystemConceptsProductAccess,
  updateSystemConceptsProductRole,
} from "@/lib/auth/consumer-product-role-route";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ invitationId: string }> };

export const PATCH = withApiRoutePerformance(
  "PATCH /api/auth/consumer/product-invitations/[invitationId]",
  async function PATCH(request: Request, context: RouteContext) {
    const { invitationId } = await context.params;
    return updateSystemConceptsProductRole(
      request,
      { kind: "invitation", id: invitationId },
      "Product invitation role could not be updated.",
    );
  },
);

export const DELETE = withApiRoutePerformance(
  "DELETE /api/auth/consumer/product-invitations/[invitationId]",
  async function DELETE(request: Request, context: RouteContext) {
    const { invitationId } = await context.params;
    return removeSystemConceptsProductAccess(
      request,
      { kind: "invitation", id: invitationId },
      "Product invitation could not be cancelled.",
    );
  },
);
