import { isOrganizationId } from "@/lib/auth/consumer-policy";
import {
  consumerServiceError,
  organizationIdFromRequest,
  requireConsumerClient,
} from "@/lib/auth/consumer-route";
import type { SubjectId } from "@/lib/auth/domain";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { getProductAccessForSubject } from "@/lib/auth/service";
import {
  systemConceptsEffectiveRole,
  systemConceptsProductRoles,
  SYSTEM_CONCEPTS_PRODUCT_ID,
} from "@/lib/auth/system-concepts-roles";

export const runtime = "nodejs";

export const GET = withApiRoutePerformance(
  "GET /api/auth/consumer/product-access",
  async function GET(request: Request) {
    const client = await requireConsumerClient(request);
    if (client instanceof Response) return client;
    if (client.productId !== SYSTEM_CONCEPTS_PRODUCT_ID) {
      return Response.json(
        { error: "Product not found." },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    const params = new URL(request.url).searchParams;
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    const subjectId = params.get("subjectId") ?? "";
    if (!isOrganizationId(subjectId)) {
      return Response.json(
        { error: "Provide a valid subjectId." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    try {
      const access = await getProductAccessForSubject(
        subjectId as SubjectId,
        organizationId,
        client.productId,
      );
      const roles = systemConceptsProductRoles(
        access.product.accessRoles,
        client.productId,
      );
      const role = systemConceptsEffectiveRole(
        access.membership,
        client.productId,
        roles,
      );
      return Response.json(
        {
          active: access.membership?.status === "active",
          role: role?.role ?? null,
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      return consumerServiceError(
        error,
        "Product access is temporarily unavailable.",
      );
    }
  },
);
