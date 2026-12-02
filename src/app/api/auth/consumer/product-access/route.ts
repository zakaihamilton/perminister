import { isOrganizationId } from "@/lib/auth/consumer-policy";
import { consumerServiceError, organizationIdFromRequest, requireConsumerClient } from "@/lib/auth/consumer-route";
import type { SubjectId } from "@/lib/auth/domain";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import { getProductAccessForSubject } from "@/lib/auth/service";
import {
	SYSTEM_CONCEPTS_ROLE_IDS,
	systemConceptsProductRoles,
} from "@/lib/auth/system-concepts-roles";

export const runtime = "nodejs";

function currentRole(
	membership: { organizationId: string; permissionGrants?: Array<any> } | null,
	productId: string,
	roles: ReturnType<typeof systemConceptsProductRoles>,
) {
  if (!membership) return null;
  const rank = new Map(SYSTEM_CONCEPTS_ROLE_IDS.map((role, index) => [role, index]));
  return (membership.permissionGrants ?? [])
		.flatMap((grant) => {
			const role = roles.find((candidate) => candidate.id === grant.accessRole?.id);
			if (
				grant.status !== "active" ||
				grant.scope.kind !== "product" ||
				grant.scope.organizationId !== membership.organizationId ||
				grant.scope.productId !== productId ||
				!role ||
				grant.accessRole?.role !== role.role ||
				!grant.grants.some(
					(entry: any) =>
						entry.scope.kind === "product" &&
						entry.scope.organizationId === membership.organizationId &&
						entry.scope.productId === productId &&
						entry.actions.includes(`${productId}:access:${role.role}`),
				)
			) {
				return [];
			}
			return [role.role];
		})
    .sort(
      (left, right) =>
				rank.get(right as (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number])! -
				rank.get(left as (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number])!,
		)[0] ?? null;
}

export const GET = withApiRoutePerformance(
  "GET /api/auth/consumer/product-access",
  async function GET(request: Request) {
    const client = await requireConsumerClient(request);
    if (client instanceof Response) return client;
    if (client.productId !== "systemconcepts") {
      return Response.json({ error: "Product not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const params = new URL(request.url).searchParams;
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    const subjectId = params.get("subjectId") ?? "";
    if (!isOrganizationId(subjectId)) {
      return Response.json({ error: "Provide a valid subjectId." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    try {
      const access = await getProductAccessForSubject(subjectId as SubjectId, organizationId, client.productId);
		const roles = systemConceptsProductRoles(access.product.accessRoles, client.productId);
      return Response.json(
        {
          active: access.membership?.status === "active",
				role: currentRole(access.membership, client.productId, roles),
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      return consumerServiceError(error, "Product access is temporarily unavailable.");
    }
  },
);
