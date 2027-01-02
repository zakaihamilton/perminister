import { redirect } from "next/navigation";
import { AuthorizationView } from "@/components/authorization-view";
import { AuthorizationProgress } from "@/components/site-page-skeleton";
import { consumerAuthorizationDestination } from "@/lib/auth/complete-consumer-authorization";
import { getConsumerOAuthAuthorizationClient } from "@/lib/auth/consumer-oauth-client";
import {
  consumerAuthorizationQuery,
  legacyConsumerAuthorizationEnabled,
  parseConsumerAuthorizationRequest,
  safeConsumerAuthorizationReturnTo,
} from "@/lib/auth/consumer-sso";
import { withRequestPerformanceSpan } from "@/lib/auth/performance";
import { getClientSecurityPolicy } from "@/lib/auth/security/mfa";
import { getCurrentSession } from "@/lib/auth/service";

function singleValue(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

export default async function ConsumerAuthorizationPage({
  searchParams,
}: {
  searchParams: Promise<{
    client_id?: string | string[];
    redirect_uri?: string | string[];
    response_type?: string | string[];
    state?: string | string[];
    nonce?: string | string[];
    scope?: string | string[];
    resource?: string | string[];
    prompt?: string | string[];
    acr_values?: string | string[];
    code_challenge?: string | string[];
    code_challenge_method?: string | string[];
    error?: string | string[];
  }>;
}) {
  const values = await searchParams;
  const params = new URLSearchParams();
  for (const key of [
    "client_id",
    "redirect_uri",
    "response_type",
    "state",
    "nonce",
    "scope",
    "resource",
    "prompt",
    "acr_values",
    "code_challenge",
    "code_challenge_method",
  ] as const) {
    const value = singleValue(values[key]);
    if (value) params.set(key, value);
  }

  const client = await withRequestPerformanceSpan("auth.oidc.authorization-client-lookup", () =>
    getConsumerOAuthAuthorizationClient(
      params.get("client_id") ?? "",
      params.get("resource"),
    ).catch(() => null),
  );
  const authorization = parseConsumerAuthorizationRequest(params, client, {
    allowLegacy: legacyConsumerAuthorizationEnabled(),
  });
  const current = authorization
    ? await withRequestPerformanceSpan("auth.oidc.browser-session-validation", () =>
        getCurrentSession(),
      )
    : null;
  const error = singleValue(values.error);

  if (authorization && client && error !== "unavailable") {
    if (!current || authorization.prompt === "login" || authorization.prompt === "select_account") {
      const returnTo = safeConsumerAuthorizationReturnTo(
        `/oauth/authorize?${consumerAuthorizationQuery(authorization)}`,
      );
      redirect(returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : "/login?error=sso");
    }

    if (authorization.resource) {
      return (
        <AuthorizationView
          authorization={authorization}
          error=""
          selectedSubjectId={current.subject.subjectId}
          signedInAs={current.subject.primaryEmail ?? "your account"}
        />
      );
    }
    const policy = await getClientSecurityPolicy(authorization.consumerClientId);
    if (policy.selectAccountOnSignIn) {
      return (
        <AuthorizationView authorization={authorization} error="" accountSelection
          selectedSubjectId={current.subject.subjectId}
          signedInAs={current.subject.primaryEmail ?? "your account"} />
      );
    }
    const destination = await consumerAuthorizationDestination(
      current.subject.subjectId, authorization, current.session.sessionId, current.session.authenticatedAt,
    );
    return <AuthorizationProgress destination={destination} />;
  }

  if (authorization && client && error === "unavailable" && !current) {
    const returnTo = safeConsumerAuthorizationReturnTo(
      `/oauth/authorize?${consumerAuthorizationQuery(authorization)}`,
    );
    redirect(returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : "/login?error=sso");
  }

  return <AuthorizationView error={error} />;
}
