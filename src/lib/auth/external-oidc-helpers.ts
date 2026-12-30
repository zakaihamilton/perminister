import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { safeConsumerAuthorizationReturnTo } from "./consumer-sso";
import type { SubjectId } from "./domain";
import { publicRedirectResponse } from "./http";
import { postLoginDestination } from "./login-redirect";
import { createSession, setSessionCookie } from "./service";

const STATE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type BaseExternalOidcLoginState = {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  next: string | null;
  invitationToken: string;
  startedAt?: number;
};

export type ExternalOidcIdentity = {
  sub: string;
  email: string;
  email_verified: true;
  given_name?: string;
  family_name?: string;
  authenticatedAt?: string;
};

export class ExternalFreshAuthenticationRequiredError extends Error {}

export function createExternalOidcLoginState(input: {
  redirectUri: string;
  next: string | null;
  invitationToken: string;
  providerKey?: string;
}): BaseExternalOidcLoginState & { providerKey?: string } {
  return {
    ...input,
    state: randomBytes(32).toString("base64url"),
    nonce: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(32).toString("base64url"),
    startedAt: Math.floor(Date.now() / 1000),
  };
}

export async function writeExternalOidcLoginStateCookie(
  name: string,
  state: BaseExternalOidcLoginState,
): Promise<boolean> {
  const value = Buffer.from(JSON.stringify(state)).toString("base64url");
  if (value.length > 4_000) return false;
  (await cookies()).set(name, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 10 * 60,
  });
  return true;
}

export function requestsFreshLogin(next: string | null): boolean {
  return Boolean(next && new URL(next, "https://perminister.invalid").searchParams.get("prompt") === "login");
}

export function freshLoginErrorRedirect(request: Request, next: string | null): Response {
  const query = new URLSearchParams({ error: "fresh_login" });
  const safeNext = safeConsumerAuthorizationReturnTo(next ?? "");
  if (safeNext) query.set("next", safeNext);
  return publicRedirectResponse(request, `/login?${query}`);
}

export function configuredPublicOrigin(request: Request): string | null {
  const configured = process.env.PERMINISTER_PUBLIC_ORIGIN?.trim();
  let origin: URL;
  try {
    origin = new URL(configured || request.url);
  } catch {
    return null;
  }
  if (
    (origin.protocol !== "https:" && origin.protocol !== "http:") ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (process.env.NODE_ENV === "production" && origin.protocol !== "https:")
  ) {
    return null;
  }
  return origin.origin;
}

export function readSingleQueryParam(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? (values[0] ?? null) : null;
}

export function readExternalOidcLoginRequest(request: Request, providerConfigured: boolean): {
  origin: string;
  next: string | null;
  invitationToken: string;
} | null {
  const params = new URL(request.url).searchParams;
  const nextInput = readSingleQueryParam(params, "next");
  const invitationInput = readSingleQueryParam(params, "invitationToken");
  const origin = configuredPublicOrigin(request);
  const next = safeConsumerAuthorizationReturnTo(nextInput ?? "");
  const invitationToken = invitationInput?.trim() ?? "";
  if (
    !providerConfigured ||
    !origin ||
    params.getAll("next").length > 1 ||
    params.getAll("invitationToken").length > 1 ||
    invitationToken.length > 512
  ) {
    return null;
  }
  return {
    origin,
    next,
    invitationToken,
  };
}

export function createExternalOidcAuthorizationUrl(input: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeVerifier: string;
  prompt?: string;
  maxAge?: number;
  requireAuthTime?: boolean;
}): string {
  const codeChallenge = createHash("sha256").update(input.codeVerifier).digest("base64url");
  const authorizationUrl = new URL(input.authorizationEndpoint);
  authorizationUrl.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: input.state,
    nonce: input.nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(input.maxAge !== undefined ? { max_age: String(input.maxAge) } : {}),
    ...(input.requireAuthTime ? { claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }) } : {}),
  }).toString();
  return authorizationUrl.toString();
}

export function parseExternalOidcLoginState(
  value: string | undefined,
  expectedCallbackPath: string,
): (BaseExternalOidcLoginState & { raw: Record<string, unknown> }) | null {
  if (!value || value.length > 4_000) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return null;
    const state = decoded as Record<string, unknown>;
    if (
      typeof state.state !== "string" ||
      !STATE_TOKEN_PATTERN.test(state.state) ||
      typeof state.nonce !== "string" ||
      !STATE_TOKEN_PATTERN.test(state.nonce) ||
      typeof state.codeVerifier !== "string" ||
      !STATE_TOKEN_PATTERN.test(state.codeVerifier) ||
      typeof state.redirectUri !== "string" ||
      typeof state.invitationToken !== "string" ||
      state.invitationToken.length > 512 ||
      (state.next !== null && typeof state.next !== "string")
    ) {
      return null;
    }
    const redirectUri = new URL(state.redirectUri);
    if (
      redirectUri.pathname !== expectedCallbackPath ||
      redirectUri.search ||
      redirectUri.hash ||
      redirectUri.username ||
      redirectUri.password ||
      (process.env.NODE_ENV === "production" && redirectUri.protocol !== "https:") ||
      (redirectUri.protocol !== "https:" && redirectUri.protocol !== "http:")
    ) {
      return null;
    }
    return {
      state: state.state,
      nonce: state.nonce,
      codeVerifier: state.codeVerifier,
      redirectUri: redirectUri.toString(),
      next:
        typeof state.next === "string" ? safeConsumerAuthorizationReturnTo(state.next) : null,
      invitationToken: state.invitationToken,
      ...(typeof state.startedAt === "number" && Number.isSafeInteger(state.startedAt)
        ? { startedAt: state.startedAt } : {}),
      raw: state,
    };
  } catch {
    return null;
  }
}

export function extractVerifiedOidcIdentity(
  payload: Record<string, unknown>,
  expectedNonce: string,
  expectedClientId: string,
  missingEmailMessage: string,
  freshness?: { startedAt: number | null },
): ExternalOidcIdentity {
  if (
    payload.nonce !== expectedNonce ||
    (payload.azp !== undefined && payload.azp !== expectedClientId) ||
    typeof payload.sub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(payload.sub) ||
    typeof payload.email !== "string" ||
    payload.email_verified !== true
  ) {
    throw new Error(missingEmailMessage);
  }
  const now = Math.floor(Date.now() / 1000);
  const authTime = typeof payload.auth_time === "number" && Number.isSafeInteger(payload.auth_time) &&
    payload.auth_time > 0 && payload.auth_time <= now + 5 ? payload.auth_time : null;
  if (freshness && (freshness.startedAt === null || freshness.startedAt > now + 5 ||
    freshness.startedAt < now - 600 || authTime === null || authTime < freshness.startedAt - 5 ||
    authTime < now - 60)) {
    throw new ExternalFreshAuthenticationRequiredError("A fresh sign-in is required.");
  }
  return {
    sub: payload.sub,
    email: payload.email,
    email_verified: true,
    ...(authTime !== null ? { authenticatedAt: new Date(authTime * 1000).toISOString() } : {}),
    ...(typeof payload.given_name === "string" ? { given_name: payload.given_name } : {}),
    ...(typeof payload.family_name === "string" ? { family_name: payload.family_name } : {}),
  };
}

export async function completeExternalOidcSignIn(input: {
  request: Request;
  loginState: BaseExternalOidcLoginState;
  signIn: () => Promise<{ subjectId: SubjectId }>;
  authenticatedAt?: string;
}): Promise<Response> {
  const subject = await input.signIn();
  const session = await createSession(subject.subjectId, input.authenticatedAt ?? null);
  await setSessionCookie(session.token);
  return publicRedirectResponse(
    input.request,
    postLoginDestination(input.loginState.next, input.loginState.invitationToken),
  );
}
