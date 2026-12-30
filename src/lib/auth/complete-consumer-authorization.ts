import "server-only";

import { redirect } from "next/navigation";
import {
  type ConsumerAuthorizationRequest,
  consumerAuthorizationErrorCallback,
  consumerAuthorizationQuery,
} from "@/lib/auth/consumer-sso";
import type { SubjectId } from "@/lib/auth/domain";
import { getConfiguredOidcIssuer } from "@/lib/auth/oidc";
import { getClientSecurityPolicy, getMfaProof, isFreshMfa } from "@/lib/auth/security/mfa";
import { securityLedgerInitialized } from "@/lib/auth/security/database";
import {
  ConsumerProductAccessDeniedError,
  createConsumerAuthorizationCode,
} from "@/lib/auth/service";

export async function completeConsumerAuthorization(
  subjectId: SubjectId,
  authorization: ConsumerAuthorizationRequest,
  browserSessionId: string,
): Promise<never> {
  const policy = await getClientSecurityPolicy(authorization.consumerClientId);
  if (authorization.mfaRequested && !(await securityLedgerInitialized())) {
    redirect(consumerAuthorizationErrorCallback(
      authorization, "access_denied", getConfiguredOidcIssuer() ?? undefined,
    ));
  }
  const proof = await getMfaProof(browserSessionId, authorization.consumerClientId);
  if ((policy.requireMfa || authorization.mfaRequested) && !isFreshMfa(proof, policy.freshSeconds)) {
    const next = `/oauth/authorize?${consumerAuthorizationQuery(authorization)}`;
    redirect(`/security/verify?next=${encodeURIComponent(next)}`);
  }
  let code: string;
  try {
    code = authorization.publicClient || authorization.resource
      ? await createConsumerAuthorizationCode(
          subjectId,
          authorization.clientId,
          authorization.codeChallenge,
          authorization.nonce,
          authorization.redirectUri,
          authorization.scope,
          authorization.resource,
          authorization.consumerClientId,
          proof,
        )
      : await createConsumerAuthorizationCode(
          subjectId,
          authorization.clientId,
          authorization.codeChallenge,
          authorization.nonce,
          authorization.redirectUri,
          authorization.scope,
          null,
          authorization.consumerClientId,
          proof,
        );
  } catch (error) {
    if (error instanceof ConsumerProductAccessDeniedError) {
      redirect(
        consumerAuthorizationErrorCallback(
          authorization,
          "access_denied",
          getConfiguredOidcIssuer() ?? undefined,
        ),
      );
    }
    const query = new URLSearchParams(consumerAuthorizationQuery(authorization));
    query.set("error", "unavailable");
    redirect(`/oauth/authorize?${query.toString()}`);
  }

  const destination = new URL(authorization.redirectUri);
  destination.searchParams.set("code", code);
  destination.searchParams.set("state", authorization.state);
  const issuer = getConfiguredOidcIssuer();
  if (issuer) destination.searchParams.set("iss", issuer);
  redirect(destination.toString());
}
