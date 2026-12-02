import {
  consumerServiceError,
  organizationIdFromRequest,
  requireConsumerJsonObjectRequest,
  requireConsumerRequestContext,
} from "@/lib/auth/consumer-route";
import { NO_STORE_HEADERS } from "@/lib/auth/http";
import { browserOriginFromHeaders, isMailDeliveryConfigured, sendProductInvitationEmail } from "@/lib/auth/mail";
import { withApiRoutePerformance } from "@/lib/auth/performance";
import {
  assignProductRoleToExistingAccount,
  createProductInvitation,
  getProductForOrganization,
  listProductInvitations,
  listProductMembers,
  revokeProductInvitation,
} from "@/lib/auth/service";
import { SYSTEM_CONCEPTS_ROLE_IDS, systemConceptsProductRoles } from "@/lib/auth/system-concepts-roles";

export const runtime = "nodejs";

function effectiveRole(
	membership: { organizationId: string; permissionGrants?: Array<any> },
	productId: string,
	roles: ReturnType<typeof systemConceptsProductRoles>,
) {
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
				!rank.has(role.role) ||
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
			return [role];
		})
		.sort(
			(left, right) =>
				rank.get(right.role as (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number])! -
				rank.get(left.role as (typeof SYSTEM_CONCEPTS_ROLE_IDS)[number])!,
		)[0] ?? null;
}

export const GET = withApiRoutePerformance(
  "GET /api/auth/consumer/product-members",
  async function GET(request: Request) {
    const context = await requireConsumerRequestContext(request);
    if (context instanceof Response) return context;
    if (context.client.productId !== "systemconcepts") {
      return Response.json({ error: "Product not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    try {
      const [members, invitations, product] = await Promise.all([
        listProductMembers(context.current.subject.subjectId, organizationId, context.client.productId),
        listProductInvitations(context.current.subject.subjectId, organizationId, context.client.productId),
        getProductForOrganization(context.current.subject.subjectId, organizationId, context.client.productId),
      ]);
      const roles = systemConceptsProductRoles(product.accessRoles, context.client.productId);
      return Response.json(
        {
          members: members.map((entry) => {
				const role = effectiveRole(
					entry.membership,
					context.client.productId,
					roles,
				);
            return {
              subjectId: entry.membership.subjectId,
              email: entry.email,
              firstName: entry.firstName,
              lastName: entry.lastName,
              emailVerified: entry.emailVerified,
              status: "active",
              membershipRole: entry.membership.role,
					roleId: role?.id ?? null,
					role: role?.role ?? null,
					roleName: role?.name ?? null,
              legacyAccountId: entry.legacyAccountId ?? null,
              username: entry.username ?? null,
            };
          }),
          invitations: invitations.map((invitation) => {
            const role = product.accessRoles?.find((item) => item.id === invitation.accessRoleId);
            const supported = role && roles.some((item) => item.id === role.id) ? role : null;
            return {
              invitationId: invitation.invitationId,
              email: invitation.email,
              status: "pending",
              membershipRole: invitation.role,
              roleId: supported?.id ?? null,
              role: supported?.role ?? null,
              roleName: supported?.name ?? null,
              expiresAt: invitation.expiresAt,
            };
          }),
          roles: roles.map(({ id, name, role, description }) => ({ id, name, role, description })),
        },
        { headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      return consumerServiceError(error, "Product member service is temporarily unavailable.");
    }
  },
);

export const POST = withApiRoutePerformance(
  "POST /api/auth/consumer/product-members",
  async function POST(request: Request) {
    const parsed = await requireConsumerJsonObjectRequest(request, 16 * 1024, "Provide an email and a System Concepts product role.");
    if (parsed instanceof Response) return parsed;
    const { body, ...context } = parsed;
    if (
      context.client.productId !== "systemconcepts" ||
      typeof body.organizationId !== "string" ||
      typeof body.email !== "string" ||
      body.email.length > 320 ||
      typeof body.accessRoleId !== "string"
    ) {
      return Response.json({ error: "Provide an email and a System Concepts product role." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const organizationId = organizationIdFromRequest(request);
    if (organizationId instanceof Response) return organizationId;
    if (body.organizationId.toLowerCase() !== organizationId) {
      return Response.json({ error: "The organizationId must match the request scope." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    let invitationId: string | null = null;
    try {
      const product = await getProductForOrganization(
        context.current.subject.subjectId,
        organizationId,
        context.client.productId,
      );
      if (!systemConceptsProductRoles(product.accessRoles, context.client.productId).some((role) => role.id === body.accessRoleId)) {
        return Response.json({ error: "Choose a supported System Concepts product role." }, { status: 400, headers: NO_STORE_HEADERS });
      }
      const added = await assignProductRoleToExistingAccount(
        context.current.subject.subjectId,
        organizationId,
        context.client.productId,
        body.email,
        body.accessRoleId,
      );
      if (added) {
        return Response.json({ status: "added" }, { headers: NO_STORE_HEADERS });
      }
      if (!isMailDeliveryConfigured()) {
        return Response.json({ error: "Email delivery is not configured. No invitation was sent." }, { status: 503, headers: NO_STORE_HEADERS });
      }
      const created = await createProductInvitation(
        context.current.subject.subjectId,
        organizationId,
        context.client.productId,
        body.email,
        "member",
        body.accessRoleId,
      );
      invitationId = created.invitation.invitationId;
      await sendProductInvitationEmail(
        created.invitation.email,
        created.token,
        created.productName,
        "member",
        { origin: browserOriginFromHeaders(request.headers) },
      );
      return Response.json(
        { status: "invited", invitationId, email: created.invitation.email },
        { status: 201, headers: NO_STORE_HEADERS },
      );
    } catch (error) {
      if (invitationId) {
        await revokeProductInvitation(
          context.current.subject.subjectId,
          organizationId,
          context.client.productId,
          invitationId,
        ).catch(() => undefined);
      }
      return consumerServiceError(error, "Product member could not be added or invited.");
    }
  },
);
