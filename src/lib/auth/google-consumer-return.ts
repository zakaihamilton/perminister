import "server-only";

import { getConsumerOAuthAuthorizationClient } from "./consumer-oauth-client";
import {
  consumerAuthorizationErrorCallback,
  legacyConsumerAuthorizationEnabled,
  parseConsumerAuthorizationRequest,
  safeConsumerAuthorizationReturnTo,
} from "./consumer-sso";
import { assertOpaqueId } from "./domain";
import { NO_STORE_HEADERS, publicRedirectResponse } from "./http";
import { getConfiguredOidcIssuer } from "./oidc";
import { consumerSignupStatus } from "./self-service";

export type GoogleConsumerError =
  | "google_cancelled"
  | "google_link_required"
  | "google_account"
  | "google_signup_paused"
  | "google_request"
  | "google_unavailable";

export async function resolveGoogleConsumerReturn(next: string | null) {
  const safeNext = safeConsumerAuthorizationReturnTo(next ?? "");
  if (!safeNext) return null;
  const params = new URL(safeNext, "https://perminister.invalid").searchParams;
  const clientId = params.get("client_id") ?? "";
  try {
    assertOpaqueId(clientId);
  } catch {
    return null;
  }
  const client = await getConsumerOAuthAuthorizationClient(
    clientId.toLowerCase(),
    params.get("resource"),
  );
  const authorization = parseConsumerAuthorizationRequest(params, client, {
    allowLegacy: legacyConsumerAuthorizationEnabled(),
  });
  if (!client || !authorization) return null;
  return { authorization, client };
}

export async function googleConsumerSignupAllowed(
  context: NonNullable<Awaited<ReturnType<typeof resolveGoogleConsumerReturn>>>,
): Promise<boolean> {
  if (!context.client.profile.selfRegistrationEnabled) return false;
  return (await consumerSignupStatus(context.client.profile.consumerClientId)).open;
}

export function googleConsumerErrorRedirect(
  request: Request,
  context: Awaited<ReturnType<typeof resolveGoogleConsumerReturn>>,
  error: GoogleConsumerError,
): Response {
  if (!context) return publicRedirectResponse(request, `/login?error=${error}`);
  const destination = new URL(
    consumerAuthorizationErrorCallback(
      context.authorization,
      "access_denied",
      getConfiguredOidcIssuer() ?? undefined,
    ),
  );
  destination.searchParams.set("error_description", error);
  return new Response(null, {
    status: 303,
    headers: {
      ...NO_STORE_HEADERS,
      Location: destination.toString(),
      "Referrer-Policy": "no-referrer",
    },
  });
}
