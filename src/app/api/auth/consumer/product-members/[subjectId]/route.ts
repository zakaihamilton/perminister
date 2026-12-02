import { withApiRoutePerformance } from "@/lib/auth/performance";
import {
  removeSystemConceptsProductAccess,
  updateSystemConceptsProductRole,
} from "@/lib/auth/consumer-product-role-route";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ subjectId: string }> };

export const PATCH = withApiRoutePerformance(
  "PATCH /api/auth/consumer/product-members/[subjectId]",
  async function PATCH(request: Request, context: RouteContext) {
    const { subjectId } = await context.params;
    return updateSystemConceptsProductRole(
      request,
      { kind: "member", id: subjectId },
      "Product member role could not be updated.",
    );
  },
);

export const DELETE = withApiRoutePerformance(
  "DELETE /api/auth/consumer/product-members/[subjectId]",
  async function DELETE(request: Request, context: RouteContext) {
    const { subjectId } = await context.params;
    return removeSystemConceptsProductAccess(
      request,
      { kind: "member", id: subjectId },
      "Product member could not be removed.",
    );
  },
);
