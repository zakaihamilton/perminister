import "server-only";

import { redirect } from "next/navigation";
import { completeConsumerAuthorization } from "@/lib/auth/complete-consumer-authorization";
import { getConsumerOAuthAuthorizationClient } from "@/lib/auth/consumer-oauth-client";
import {
  consumerAuthorizationErrorCallback,
  consumerAuthorizationQuery,
  legacyConsumerAuthorizationEnabled,
  parseConsumerAuthorizationRequest,
  safeConsumerAuthorizationReturnTo,
} from "@/lib/auth/consumer-sso";
import { getConfiguredOidcIssuer } from "@/lib/auth/oidc";
import { withRequestPerformanceSpan } from "@/lib/auth/performance";
import { getCurrentSession } from "@/lib/auth/service";

function firstValue(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

function authorizationParamsFromFormData(formData: FormData): URLSearchParams {
  const params = new URLSearchParams({
    client_id: firstValue(formData, "client_id"),
    redirect_uri: firstValue(formData, "redirect_uri"),
    response_type: firstValue(formData, "response_type"),
    state: firstValue(formData, "state"),
    code_challenge: firstValue(formData, "code_challenge"),
    code_challenge_method: firstValue(formData, "code_challenge_method"),
  });
  for (const name of ["nonce", "scope", "resource", "acr_values"] as const) {
    const value = firstValue(formData, name);
    if (value) params.set(name, value);
  }
  const prompt = firstValue(formData, "prompt");
  if (prompt) params.set("prompt", prompt);
  return params;
}

async function consumerAuthorizationFromFormData(formData: FormData) {
  const params = authorizationParamsFromFormData(formData);
  const client = await withRequestPerformanceSpan("auth.oidc.authorization-client-lookup", () =>
    getConsumerOAuthAuthorizationClient(
      params.get("client_id") ?? "",
      params.get("resource"),
    ).catch(() => null),
  );
  const authorization = parseConsumerAuthorizationRequest(params, client, {
    allowLegacy: legacyConsumerAuthorizationEnabled(),
  });
  if (!authorization || !client) redirect("/login?error=sso");
  return authorization;
}

export async function approveConsumerAuthorizationAction(formData: FormData): Promise<void> {
  const authorization = await consumerAuthorizationFromFormData(formData);

  const current = await withRequestPerformanceSpan("auth.oidc.browser-session-validation", () =>
    getCurrentSession(),
  );
  const expectedSubjectId = firstValue(formData, "expected_subject_id");
  if (!current || !expectedSubjectId || current.subject.subjectId !== expectedSubjectId) {
    const retryAuthorization = current
      ? { ...authorization, prompt: "select_account" as const }
      : authorization;
    const returnTo = safeConsumerAuthorizationReturnTo(
      `/oauth/authorize?${consumerAuthorizationQuery(retryAuthorization)}`,
    );
    redirect(returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : "/login?error=sso");
  }

  await completeConsumerAuthorization(current.subject.subjectId, authorization, current.session.sessionId, current.session.authenticatedAt);
}

export async function cancelConsumerAuthorizationAction(formData: FormData): Promise<void> {
  const authorization = await consumerAuthorizationFromFormData(formData);
  redirect(
    consumerAuthorizationErrorCallback(
      authorization,
      "access_denied",
      getConfiguredOidcIssuer() ?? undefined,
    ),
  );
}
