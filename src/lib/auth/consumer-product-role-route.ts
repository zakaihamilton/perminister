import {
  consumerServiceError,
  organizationIdFromRequest,
  requireConsumerJsonObjectRequest,
  requireConsumerRequestContext,
} from "./consumer-route";
import { NO_STORE_HEADERS } from "./http";
import {
  getProductForOrganization,
  removeProductMember,
  revokeProductInvitation,
  setProductMemberAccessRole,
  updateProductInvitationAccessRole,
} from "./service";
import {
  isSystemConceptsProductRole,
  SYSTEM_CONCEPTS_PRODUCT_ID,
} from "./system-concepts-roles";

type ProductRoleTarget =
  | { kind: "member"; id: string }
  | { kind: "invitation"; id: string };

export function productOrganizationIdFromRequest(
  request: Request,
  productId: string,
): string | Response {
  if (productId !== SYSTEM_CONCEPTS_PRODUCT_ID) {
    return Response.json(
      { error: "Product not found." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }
  return organizationIdFromRequest(request);
}

export function productOrganizationIdFromBody(
  request: Request,
  value: unknown,
): string | Response {
  if (typeof value !== "string") {
    return Response.json(
      { error: "The organizationId must match the request scope." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const organizationId = organizationIdFromRequest(request);
  if (organizationId instanceof Response) return organizationId;
  if (value.toLowerCase() !== organizationId) {
    return Response.json(
      { error: "The organizationId must match the request scope." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  return organizationId;
}

export async function updateSystemConceptsProductRole(
  request: Request,
  target: ProductRoleTarget,
  fallbackError: string,
): Promise<Response> {
  const parsed = await requireConsumerJsonObjectRequest(
    request,
    16 * 1024,
    "Provide a valid product access role.",
  );
  if (parsed instanceof Response) return parsed;
  const { body, ...auth } = parsed;
  if (
    auth.client.productId !== SYSTEM_CONCEPTS_PRODUCT_ID ||
    typeof body.accessRoleId !== "string"
  ) {
    return Response.json(
      { error: "Provide a valid product access role." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const organizationId = productOrganizationIdFromBody(
    request,
    body.organizationId,
  );
  if (organizationId instanceof Response) return organizationId;
  try {
    const product = await getProductForOrganization(
      auth.current.subject.subjectId,
      organizationId,
      auth.client.productId,
    );
    if (
      !isSystemConceptsProductRole(
        product.accessRoles,
        body.accessRoleId,
        auth.client.productId,
      )
    ) {
      return Response.json(
        { error: "Choose a supported System Concepts product role." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    if (target.kind === "invitation") {
      await updateProductInvitationAccessRole(
        auth.current.subject.subjectId,
        organizationId,
        auth.client.productId,
        target.id,
        body.accessRoleId,
      );
      return Response.json({ updated: true }, { headers: NO_STORE_HEADERS });
    }
    const status = await setProductMemberAccessRole(
      auth.current.subject.subjectId,
      organizationId,
      auth.client.productId,
      target.id,
      body.accessRoleId,
    );
    return Response.json(
      { updated: true, status },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return consumerServiceError(error, fallbackError);
  }
}

export async function removeSystemConceptsProductAccess(
  request: Request,
  target: ProductRoleTarget,
  fallbackError: string,
): Promise<Response> {
  const auth = await requireConsumerRequestContext(request);
  if (auth instanceof Response) return auth;
  const organizationId = productOrganizationIdFromRequest(
    request,
    auth.client.productId,
  );
  if (organizationId instanceof Response) return organizationId;
  try {
    if (target.kind === "invitation") {
      await revokeProductInvitation(
        auth.current.subject.subjectId,
        organizationId,
        auth.client.productId,
        target.id,
      );
      return Response.json({ cancelled: true }, { headers: NO_STORE_HEADERS });
    }
    await removeProductMember(
      auth.current.subject.subjectId,
      organizationId,
      auth.client.productId,
      target.id,
    );
    return Response.json({ removed: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return consumerServiceError(error, fallbackError);
  }
}
