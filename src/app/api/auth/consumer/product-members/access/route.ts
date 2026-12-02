import { consumerServiceError, organizationIdFromRequest, requireConsumerRequestContext } from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { getProductAccessForSubject } from "@/lib/auth/service";

export const runtime = "nodejs";

export const GET = withApiRoutePerformance(
  "GET /api/auth/consumer/product-members/access",
  async function GET(request: Request) {
    const context = await requireConsumerRequestContext(request);
    if (context instanceof Response) return context;
    if (context.client.productId !== "systemconcepts") {
      return Response.json({ error: "Product not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    try {
      const access = await getProductAccessForSubject(
        context.current.subject.subjectId,
        organizationId,
        context.client.productId,
      );
      const membershipRole = access.membership?.role ?? null;
      return Response.json(
        {
          canManage: membershipRole === "owner" || membershipRole === "admin",
          membershipRole,
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      return consumerServiceError(error, "Product access is temporarily unavailable.");
    }
  },
);
