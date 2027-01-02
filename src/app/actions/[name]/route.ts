import {
  acceptOrganizationInvitationAction,
  addExistingProductMemberAction,
  addPublicProductAction,
  applyProductAccessRoleCatalogAction,
  archiveOrganizationProductAction,
  type ConsumerClientActionState,
  type CreateApiKeyState,
  createApiKeyAction,
  createGrantAction,
  createOrganizationAction,
  createOrganizationProductAction,
  createOrRotateConsumerClientAction,
  createProductAccessRoleAction,
  deleteAccountAction,
  deleteOrganizationProductAction,
  deletePermissionGrantAction,
  fetchProductAccessRoleCatalogAction,
  inviteOrganizationMemberAction,
  inviteProductMemberAction,
  lookupProductWebsiteAction,
  markAccountEmailVerifiedAction,
  movePrivateProductAction,
  type ProductAccessRoleActionState,
  type ProductLookupState,
  pruneExpiredOAuthClientRegistrationsAction,
  registerAction,
  removeOrganizationMemberAction,
  removeProductAccessRoleAction,
  removeProductMemberAction,
  requestPasswordRecoveryAction,
  requestVerificationAction,
  resendAccountEmailVerificationAction,
  resendOrganizationInvitationAction,
  resetPasswordAction,
  restoreOrganizationProductAction,
  retireLegacyAccessAction,
  reviewOrganizationRequestAction,
  revokeApiKeyAction,
  revokeConsumerClientAction,
  revokeOAuthClientRegistrationAction,
  revokeOrganizationInvitationAction,
  revokeProductInvitationAction,
  revokeSessionAction,
  setOrganizationProductVisibilityAction,
  transferOwnedPublicProductAction,
  transferPublicProductAction,
  updateAccountDetailsAction,
  updateAccountProfileAction,
  updateAccountStatusAction,
  updateConsumerClientAction,
  updateGrantStatusAction,
  updateOrganizationMemberRoleAction,
  updateOrganizationNameAction,
  updateOrganizationProductAction,
  updateProductAccessRoleAction,
  updateProductMemberAccessRoleAction,
  updateProductMemberRoleAction,
  verifyEmailAction,
} from "@/app/actions";
import {
  approveConsumerAuthorizationAction,
  cancelConsumerAuthorizationAction,
} from "@/app/oauth/authorize/action";
import { authorizationNavigationResponse } from "@/lib/auth/authorization-navigation-response";
import {
  isSameOriginBrowserRequest,
  publicRedirectResponse,
  RequestBodyTooLargeError,
  readBoundedRequestBody,
  safeDashboardReturnPath,
} from "@/lib/auth/http";

export const runtime = "nodejs";

type ActionResult =
  | void
  | CreateApiKeyState
  | ConsumerClientActionState
  | ProductAccessRoleActionState
  | ProductLookupState;
type StableAction = (formData: FormData) => Promise<ActionResult>;

const actions: Record<string, StableAction> = {
  acceptOrganizationInvitationAction,
  addExistingProductMemberAction,
  addPublicProductAction,
  applyProductAccessRoleCatalogAction,
  archiveOrganizationProductAction,
  approveConsumerAuthorizationAction,
  cancelConsumerAuthorizationAction,
  createApiKeyAction: (formData) => createApiKeyAction({}, formData),
  createGrantAction,
  createOrganizationAction,
  createOrganizationProductAction,
  createOrRotateConsumerClientAction: (formData) =>
    createOrRotateConsumerClientAction({}, formData),
  updateConsumerClientAction: (formData) => updateConsumerClientAction({}, formData),
  createProductAccessRoleAction,
  deletePermissionGrantAction,
  deleteOrganizationProductAction,
  deleteAccountAction,
  fetchProductAccessRoleCatalogAction,
  inviteOrganizationMemberAction,
  inviteProductMemberAction,
  lookupProductWebsiteAction: (formData) => lookupProductWebsiteAction({}, formData),
  markAccountEmailVerifiedAction,
  resendAccountEmailVerificationAction,
  moveProductAction: movePrivateProductAction,
  pruneExpiredOAuthClientRegistrationsAction,
  registerAction,
  removeOrganizationMemberAction,
  removeProductAccessRoleAction,
  removeProductMemberAction,
  requestPasswordRecoveryAction,
  requestVerificationAction,
  restoreOrganizationProductAction,
  resetPasswordAction,
  retireLegacyAccessAction,
  reviewOrganizationRequestAction,
  revokeApiKeyAction,
  revokeConsumerClientAction,
  revokeOAuthClientRegistrationAction,
  revokeOrganizationInvitationAction,
  revokeProductInvitationAction,
  resendOrganizationInvitationAction,
  revokeSessionAction,
  setOrganizationProductVisibilityAction,
  transferProductAction: (formData) =>
    formData.has("sourceOrganizationId")
      ? transferOwnedPublicProductAction(formData)
      : transferPublicProductAction(formData),
  updateAccountDetailsAction,
  updateAccountProfileAction,
  updateAccountStatusAction,
  updateGrantStatusAction,
  updateOrganizationMemberRoleAction,
  updateOrganizationNameAction,
  updateOrganizationProductAction,
  updateProductAccessRoleAction,
  updateProductMemberAccessRoleAction,
  updateProductMemberRoleAction,
  verifyEmailAction,
};

const noStoreHeaders = { "Cache-Control": "no-store" };
const MAX_ACTION_FORM_BYTES = 64 * 1024;
const refreshParam = "__perminister_action";

function refreshDestination(request: Request): string {
  const returnPath = safeDashboardReturnPath(request);
  if (returnPath) {
    const target = new URL(returnPath, request.url);
    target.searchParams.set(refreshParam, "refresh");
    return `${target.pathname}${target.search}`;
  }

  const fallback = new URL("/dashboard", request.url);
  fallback.searchParams.set(refreshParam, "refresh");

  const referer = request.headers.get("referer");
  if (!referer) return `${fallback.pathname}${fallback.search}`;

  try {
    const referringPage = new URL(referer);
    if (
      referringPage.origin !== new URL(request.url).origin ||
      referringPage.pathname.startsWith("/actions/")
    ) {
      return `${fallback.pathname}${fallback.search}`;
    }
    referringPage.searchParams.set(refreshParam, "refresh");
    return `${referringPage.pathname}${referringPage.search}`;
  } catch {
    return `${fallback.pathname}${fallback.search}`;
  }
}

function redirectLocation(error: unknown): string | null {
  if (!(error instanceof Error) || !("digest" in error)) return null;
  const digest = (error as Error & { digest?: unknown }).digest;
  if (typeof digest !== "string") return null;
  const parts = digest.split(";");
  if (parts[0] !== "NEXT_REDIRECT" || parts.length < 5) return null;
  return parts.slice(2, -2).join(";") || null;
}

export async function POST(request: Request, context: { params: Promise<{ name: string }> }) {
  if (!isSameOriginBrowserRequest(request)) {
    return publicRedirectResponse(request, "/login?error=request");
  }

  const { name } = await context.params;
  const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
  if (!action) {
    return Response.json({ error: "Unknown action." }, { status: 404, headers: noStoreHeaders });
  }

  let formData: FormData;
  try {
    const bytes = await readBoundedRequestBody(request, MAX_ACTION_FORM_BYTES);
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    formData = await new Request(request.url, {
      method: request.method,
      headers,
      body: bytes,
    }).formData();
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json(
        { error: "Form submission is too large." },
        { status: 413, headers: noStoreHeaders },
      );
    }
    return Response.json(
      { error: "Invalid form submission." },
      { status: 400, headers: noStoreHeaders },
    );
  }

  try {
    const result = await action(formData);
    if (result !== undefined) {
      return Response.json(result, { headers: noStoreHeaders });
    }
    return Response.json(
      { error: "The request did not complete. Reload the page and try again." },
      { status: 500, headers: noStoreHeaders },
    );
  } catch (error) {
    const location = redirectLocation(error);
    if (location) {
      if (name === "approveConsumerAuthorizationAction" || name === "cancelConsumerAuthorizationAction") {
        const navigation = authorizationNavigationResponse(location);
        if (navigation) return navigation;
      }
      return publicRedirectResponse(request, location);
    }
    console.error("Stable form action failed", { action: name });
    return Response.json(
      { error: "Perminister could not complete that request. Please try again." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get(refreshParam) !== "refresh") {
    return new Response(null, { status: 405, headers: noStoreHeaders });
  }

  return publicRedirectResponse(request, refreshDestination(request));
}
